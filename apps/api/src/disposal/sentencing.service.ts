import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RECORD_COLUMNS } from '../storage/attachment-columns';
import { awaitingPhrase, retentionPhrase, triggerLines } from './disposal.vocabulary';

/* =============================================================================
 * SENTENCING ONE RECORD.
 *
 * "Sentencing" is the records word for deciding which class of which authority a
 * record falls under, and therefore how long it is kept and what happens to it
 * afterwards. Three routes reach it and they are deliberately different things:
 *
 *   MAPPED    The classification map decided. An officer filed a certificate
 *             against a property; the map says property + Certificate is class
 *             X of FA450; the record is sentenced without anybody choosing
 *             anything. This is how 99% of records are sentenced, and it is the
 *             only route that scales — see sentence-backfill.service.ts.
 *
 *   MANUAL    A records officer decided, on one record, against the map. Kept as
 *             `sentence_source='manual'` with who and when, because "the map did
 *             it" and "a person decided" are not the same evidence at audit, and
 *             a manual sentence must survive the map being corrected afterwards.
 *
 *   MIGRATED  The council supplied it on a cutover manifest, from whatever they
 *             were using before.
 *
 * WHAT THIS SERVICE MAY NOT DO
 * -----------------------------------------------------------------------------
 * It never computes a due date in TypeScript. Not once, not "just for the
 * response". Every due date in this product comes out of
 * `disposal.sentence_due_on()` via `disposal.recompute()` (migrations 0218 and
 * 0220), because the bulk path and the single-record path computing the same
 * formula in two languages is exactly how one of them ends up one year short.
 *
 * A CLASS MAY HAVE MORE THAN ONE TRIGGER, so a sentence holds a date PER
 * trigger (`record_sentence.trigger_dates`, aligned to `class_trigger.seq`) and
 * this service never writes that array by hand either — it says which leg has a
 * date and lets `recompute` assemble and fold the set. While ANY leg is undated
 * the record is `awaiting_trigger`, however old the others are: that is what
 * stops a record about a child being destroyed eighteen years early on the
 * short leg of a two-leg class.
 * ===========================================================================*/

/** The (table, column) pairs that can hold a record, from the one list. A
 *  sentence is a statement about a stored file, so the identity is the same one
 *  the encryption uses as its AAD and the same one 0214 describes. */
const SENTENCEABLE = new Set(RECORD_COLUMNS.map((c) => `${c.table}|${c.column}`));

export type RecordKey = { blobTable: string; blobColumn: string; rowId: string };

/** One leg of a class, as `disposal.class_trigger_json` shapes it. */
type Leg = { seq: number; name: string; phrase?: string; field?: string | null };

/** The sentence, its class and its whole trigger set: the read that recording a
 *  trigger date and previewing one both start from. Written once so the preview
 *  cannot resolve a leg differently from the save that follows it. */
const TRIGGER_CONTEXT_SQL = `
  SELECT s.class_id, c.class_no, a.number,
         disposal.trigger_count(s.class_id) AS trigger_count,
         disposal.class_trigger_json(s.class_id) AS triggers
    FROM disposal.record_sentence s
    LEFT JOIN disposal.class c ON c.id = s.class_id
    LEFT JOIN disposal.authority a ON a.id = c.authority_id
   WHERE s.blob_table=$1 AND s.blob_column=$2 AND s.row_id=$3`;

function assertCalendarDate(date: string | null | undefined) {
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
    throw new BadRequestException('A trigger date must be a calendar date (YYYY-MM-DD).');
  }
}

/**
 * WHICH LEG THIS DATE BELONGS TO, or a refusal that names the alternatives.
 *
 * `seq` may be left out only where the class has exactly one trigger. A class
 * that runs from two dates has two answers, and putting a termination date into
 * the date-of-birth leg would produce a due date eighteen years early with
 * nothing on any screen to show it.
 */
function resolveLeg(cur: any, seq?: number | null): number {
  if (!cur) throw new BadRequestException('That record has not been sentenced, so there is nothing for a trigger date to start.');
  const legs: Leg[] = Array.isArray(cur.triggers) ? cur.triggers : [];
  const count = Number(cur.trigger_count ?? 0);
  let leg = seq == null ? null : Math.trunc(Number(seq));
  if (leg == null || Number.isNaN(leg)) {
    if (count > 1) {
      throw new BadRequestException(
        `${cur.number ?? ''} ${cur.class_no ?? ''} runs from ${count} dates and whichever falls LATER governs `
        + `(${legs.map((t) => `${t.seq}. ${t.name}`).join('; ')}). Say which one this date is, `
        + `because a date recorded against the wrong trigger is a due date years out and nothing on screen would show it.`);
    }
    leg = 1;
  }
  if (!legs.some((t) => Number(t.seq) === leg)) {
    throw new BadRequestException(
      legs.length
        ? `This class has no trigger ${leg}. Its triggers are ${legs.map((t) => `${t.seq}. ${t.name}`).join('; ')}.`
        : `This record's class carries no trigger at all, so there is no date for one to start. `
          + `Its period, if it has one, is in the authority's wording rather than in a number of years.`);
  }
  return leg;
}

/** A date column or an ISO string as YYYY-MM-DD, whichever side it came from.
 *  pg hands a DATE back as a JS Date at local midnight, so `toISOString()` on it
 *  shifts the day west of Greenwich, which would make a due date print one day
 *  early for half the world. */
function iso(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  const d = v instanceof Date ? v : new Date(String(v));
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const today = () => iso(new Date())!;

/** "3 years and 2 months", for the sentence that describes a shortening. Whole
 *  months, because a review decision is a decision about years rather than days
 *  and "1,187 days earlier" is not a number anybody can weigh. */
function dayGap(earlier: string, later: string): string {
  const a = new Date(`${earlier}T00:00:00Z`).getTime();
  const b = new Date(`${later}T00:00:00Z`).getTime();
  const days = Math.max(0, Math.round((b - a) / 86400000));
  if (days < 45) return `${days} day${days === 1 ? '' : 's'}`;
  const months = Math.round(days / 30.44);
  if (months < 18) return `${months} months`;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return rest ? `${years} year${years === 1 ? '' : 's'} and ${rest} month${rest === 1 ? '' : 's'}` : `${years} years`;
}

/**
 * THE SENTENCE A SCREEN SHOWS BEFORE THE BUTTON IS PRESSED.
 *
 * Four outcomes, and the difference between them is the whole reason the preview
 * exists: recording a date may make a record destroyable TODAY, and an officer
 * who is about to do that should be told so in words rather than left to compare
 * two dates in their head.
 */
function triggerConsequence(date: string | null, dueOn: unknown, undated: string[]): string {
  const due = iso(dueOn);
  if (!date) {
    return undated.length
      ? 'Clearing this date puts the record back to waiting, and it stays there: the next recompute will not fill it in again from the register.'
      : 'Clearing this date takes the due date off the record. It stays off until somebody records a date here again.';
  }
  if (!due) {
    return undated.length
      ? `Recording this does not make the record due: it is still waiting on ${undated.join(' and ')}, and while any date is missing nothing about it can be destroyed.`
      : 'Recording this does not give the record a due date. Its class does not fall due on a date on its own.';
  }
  if (due <= today()) {
    return `Recording this makes the record DUE from ${due}, which has already passed. It can be put into a disposal run as soon as you save.`;
  }
  return `Recording this makes the record due on ${due}. Nothing is destroyed now; it becomes proposable on that date.`;
}

@Injectable()
export class SentencingService {
  private readonly log = new Logger('Sentencing');

  constructor(private readonly tenant: TenantService) {}

  private assertKey(k: RecordKey) {
    if (!k?.blobTable || !k?.blobColumn || !k?.rowId) throw new BadRequestException('A record is identified by its table, its column and its row.');
    if (!SENTENCEABLE.has(`${k.blobTable}|${k.blobColumn}`)) {
      throw new BadRequestException(
        `"${k.blobTable}.${k.blobColumn}" is not a column this council stores records in. `
        + `The list is in attachment-columns.ts and is the same one records metadata and encryption use.`);
    }
  }

  // =========================================================================
  //  Reading
  // =========================================================================
  async get(council: string, k: RecordKey) {
    this.assertKey(k);
    const rows = await this.tenant.query<any>(council, `${SENTENCE_SELECT} WHERE s.blob_table=$1 AND s.blob_column=$2 AND s.row_id=$3`,
      [k.blobTable, k.blobColumn, k.rowId]);
    if (!rows[0]) return null;
    return decorate(rows[0]);
  }

  /**
   * THE REVIEW LIST. A class marked `requires_review` never falls due on its own
   * — no arithmetic can decide "until administrative or reference use ceases" —
   * so those records would simply never be looked at again unless something
   * showed them to somebody. This is that something.
   *
   * Ordered oldest-registered first: the ones that have been waiting longest for
   * a human decision are the ones most likely to be decidable.
   */
  async reviewList(council: string, opts: { limit?: number; offset?: number } = {}) {
    const limit = Math.min(Math.max(Number(opts.limit ?? 200) || 200, 1), 2000);
    const offset = Math.max(Number(opts.offset ?? 0) || 0, 0);
    const rows = await this.tenant.query<any>(council,
      `${SENTENCE_SELECT}
        WHERE c.requires_review
          AND s.state NOT IN ('disposed','transferred','approved')
        ORDER BY m.registered_at NULLS LAST, s.row_id
        LIMIT $1 OFFSET $2`, [limit, offset]);
    const total = Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM disposal.record_sentence s JOIN disposal.class c ON c.id=s.class_id
        WHERE c.requires_review AND s.state NOT IN ('disposed','transferred','approved')`))[0].n);
    return { total, rows: rows.map(decorate) };
  }

  /** Records sentenced but still waiting for the event their period runs from.
   *  A normal, long-lived population — see 0215. Shown so it is understood as a
   *  population rather than discovered as a mystery. */
  async awaitingTrigger(council: string, opts: { limit?: number } = {}) {
    const limit = Math.min(Math.max(Number(opts.limit ?? 200) || 200, 1), 2000);
    const rows = await this.tenant.query<any>(council,
      `${SENTENCE_SELECT} WHERE s.state = 'awaiting_trigger' ORDER BY m.registered_at NULLS LAST LIMIT $1`, [limit]);
    return rows.map(decorate);
  }

  // =========================================================================
  //  Writing
  // =========================================================================
  /**
   * Sentence ONE record by hand, or correct a sentence.
   *
   * Refuses under an authority whose classes were never loaded. That cannot
   * normally happen — an authority with no classes has nothing to choose from —
   * but "cannot normally happen" is not a control, and this is the sentence a
   * council would have to defend.
   */
  async sentenceRecord(
    council: string, userId: string | null,
    k: RecordKey,
    dto: { classId: string; triggerDate?: string | null; note?: string | null; source?: 'manual' | 'mapped' | 'migrated' },
  ) {
    this.assertKey(k);
    const classId = String(dto?.classId ?? '').trim();
    if (!classId) throw new BadRequestException('A disposal class is required. A sentence that names no class cannot say what authorised anything.');
    const source = dto?.source === 'mapped' || dto?.source === 'migrated' ? dto.source : 'manual';

    return this.tenant.withUser(council, userId, async (c) => {
      /* `ensure_class_triggers` first, so a class loaded before 0220 (or by
       * anything that still writes only the legacy columns) has its period in
       * the trigger table, which is where the arithmetic looks. It is
       * one-directional and never touches a class that already has triggers. */
      await c.query(`SELECT disposal.ensure_class_triggers($1::uuid)`, [classId]);
      const cls = (await c.query(
        `SELECT c.id, c.class_no, c.trigger_code, c.requires_review, c.is_heading, a.number, a.status, a.class_load_state,
                a.id AS authority_id, c.is_active,
                disposal.trigger_count(c.id) AS trigger_count,
                disposal.class_trigger_json(c.id) AS triggers
           FROM disposal.class c JOIN disposal.authority a ON a.id=c.authority_id WHERE c.id=$1`, [classId])).rows[0];
      if (!cls) throw new BadRequestException('That disposal class no longer exists.');
      if (!cls.is_active) throw new BadRequestException(`${cls.number} class has been switched off and cannot be used for a new sentence.`);
      /* A HEADING IS NOT A DISPOSAL CLASS. 443 of the 1,491 rows in the ten
       * published authorities are functions and activities — the tree an officer
       * navigates — and they authorise nothing. A record sentenced to one would
       * name, as its authority for destruction, a line that carries no period
       * and no trigger. Refused here in words; refused again by the trigger on
       * record_sentence (0220), because the bulk pass and a cutover migration
       * write that table too. */
      if (cls.is_heading) {
        throw new BadRequestException(
          `${cls.number} ${cls.class_no ?? ''} is a heading — a function or an activity — not a disposal class, `
          + `so it says nothing about how long this record is kept. Sentence the record to one of the classes under it.`);
      }
      /* ONE DATE CANNOT ANSWER TWO TRIGGERS. Silently putting it on the first
       * leg would date "Date of Birth" with a termination date and produce a
       * confident due date eighteen years early. */
      const legs: Array<{ seq: number; name: string }> = Array.isArray(cls.triggers) ? cls.triggers : [];
      if (dto?.triggerDate && Number(cls.trigger_count) > 1) {
        throw new BadRequestException(
          `${cls.number} ${cls.class_no ?? ''} runs from ${cls.trigger_count} different dates (${legs.map((t) => t.name).join(', ')}), `
          + `and whichever falls LATER governs. Sentence the record first, then record each date against the trigger it belongs to — `
          + `one date entered against the wrong trigger is a due date years early.`);
      }
      /* `<> 'loaded'`, not `= 'not_loaded'`. 'partial' means the loader REFUSED
       * rows of the class list, and its own summary says so in words: "the
       * authority is marked PARTIALLY LOADED and disposal stays blocked under
       * it". The disposal run's candidate query has always agreed with that
       * (`class_load_state <> 'loaded'`, disposal-run.sql.ts). This check was the
       * one place that let a records officer go on sentencing records onto a
       * class list with holes in it, under an authority nothing would ever let
       * them dispose under — which is not a safe refusal but a growing pile of
       * sentences nobody can act on, made against periods that were never read. */
      if (cls.class_load_state !== 'loaded') {
        throw new BadRequestException(
          cls.class_load_state === 'partial'
            ? `${cls.number}'s class list is only PARTIALLY loaded — rows of it were refused — so nothing may be sentenced under it. `
              + `Correct those rows and load the file again. A class list with holes in it is not one a council can dispose against, `
              + `and this record's sentence could not be acted on afterwards.`
            : `${cls.number}'s class list has not been loaded, so nothing may be sentenced under it. `
              + `Load the classes from the published authority first — this is what stops a council disposing of records against a class list nobody checked.`);
      }
      if (cls.status !== 'in_force') {
        throw new BadRequestException(
          `${cls.number} is ${cls.status} and can no longer authorise a disposal. Sentence the record under the authority that replaced it.`);
      }

      // A sentence is a statement ABOUT A RECORD, and LGERP does not know what an
      // undescribed file is — it has no title, no register and no document date.
      // Describe it first (Administration → Records & Classification); the
      // backfill does that for everything already stored.
      const described = await c.query(
        `SELECT 1 FROM platform.record_metadata WHERE blob_table=$1 AND blob_column=$2 AND row_id=$3`,
        [k.blobTable, k.blobColumn, k.rowId]);
      if (!described.rowCount) {
        throw new BadRequestException(
          'That file has no records description yet, so there is nothing to sentence. '
          + 'Describe it first — Administration → Records & Classification will reconstruct descriptions for everything already stored.');
      }

      await c.query(
        `INSERT INTO disposal.record_sentence
           (blob_table, blob_column, row_id, authority_id, class_id, sentenced_at, sentenced_by,
            sentence_source, trigger_code, trigger_date, state, note, trigger_recorded_seqs)
         VALUES ($1,$2,$3,$4,$5,now(),$6,$7,$8,$9,'sentenced',$10,
                 -- A date the CALLER supplied is a date a person supplied, and
                 -- migration 0253 needs that said out loud: an unmarked date is
                 -- treated as one the product derived and is re-derived from the
                 -- register on the next recompute, which would throw this one
                 -- away. Leg 1, because that is the leg the legacy trigger_date
                 -- column is.
                 CASE WHEN $9::date IS NOT NULL THEN ARRAY[1] ELSE '{}'::int[] END)
         ON CONFLICT (blob_table, blob_column, row_id) DO UPDATE
            SET authority_id=EXCLUDED.authority_id, class_id=EXCLUDED.class_id,
                sentenced_at=now(), sentenced_by=EXCLUDED.sentenced_by,
                sentence_source=EXCLUDED.sentence_source,
                trigger_code=EXCLUDED.trigger_code,
                -- CHANGING THE CLASS DOES NOT UN-HAPPEN THE EVENT — but only
                -- while it is still the same event. Where the new class runs
                -- from the same dates in the same order, a date the caller
                -- supplied wins and one they did not supply leaves what was
                -- known alone. Where the dates differ, both the array and the
                -- legacy column are cleared: a date that meant "the file was
                -- closed" is not a date that means "the property was sold", and
                -- keeping it would compute a wrong due date out of a
                -- right-looking number. The record goes back to awaiting its
                -- trigger, which is the safe direction.
                trigger_dates=CASE WHEN disposal.same_trigger_identities(disposal.record_sentence.class_id, EXCLUDED.class_id)
                                   THEN disposal.record_sentence.trigger_dates ELSE NULL END,
                -- AND NEITHER DOES A CLEARING, once the dates mean something
                -- else. "Leg 1 was deliberately removed" is a statement about
                -- the OLD leg 1; carried onto a class that runs from a different
                -- date it would silently suppress an automatic date nobody had
                -- looked at. Kept where the legs are the same event in the same
                -- order, on exactly the reasoning above.
                trigger_cleared_seqs=CASE WHEN disposal.same_trigger_identities(disposal.record_sentence.class_id, EXCLUDED.class_id)
                                          THEN disposal.record_sentence.trigger_cleared_seqs ELSE '{}'::int[] END,
                -- AND NOR DOES "a person put this date here" (migration 0253),
                -- carried on exactly the same reasoning as the two above: kept
                -- while the legs are the same event in the same order, wiped
                -- with the dates when they are not, and gaining leg 1 whenever
                -- this call supplies a date of its own. Without the last part a
                -- caller's date would be indistinguishable from one the product
                -- derived, and the recompute in the next statement would replace
                -- it with whatever the register says.
                trigger_recorded_seqs=CASE
                  WHEN EXCLUDED.trigger_date IS NOT NULL THEN
                    (SELECT COALESCE(array_agg(DISTINCT x), '{}'::int[])
                       FROM unnest(CASE WHEN disposal.same_trigger_identities(disposal.record_sentence.class_id, EXCLUDED.class_id)
                                        THEN disposal.record_sentence.trigger_recorded_seqs ELSE '{}'::int[] END
                                   || ARRAY[1]) x)
                  WHEN disposal.same_trigger_identities(disposal.record_sentence.class_id, EXCLUDED.class_id)
                    THEN disposal.record_sentence.trigger_recorded_seqs
                  ELSE '{}'::int[] END,
                trigger_date=CASE WHEN disposal.same_trigger_identities(disposal.record_sentence.class_id, EXCLUDED.class_id)
                                  THEN COALESCE(EXCLUDED.trigger_date, disposal.record_sentence.trigger_date)
                                  ELSE EXCLUDED.trigger_date END,
                note=COALESCE(EXCLUDED.note, disposal.record_sentence.note),
                updated_at=now()`,
        [k.blobTable, k.blobColumn, k.rowId, cls.authority_id, cls.id, userId, source,
         cls.trigger_code, dto?.triggerDate || null, dto?.note || null]);

      // The one place due_on comes from. Same transaction as the sentence.
      await c.query(`SELECT disposal.recompute(NULL, $1, $2, $3::uuid)`, [k.blobTable, k.blobColumn, k.rowId]);
      const row = (await c.query(`${SENTENCE_SELECT} WHERE s.blob_table=$1 AND s.blob_column=$2 AND s.row_id=$3`,
        [k.blobTable, k.blobColumn, k.rowId])).rows[0];
      return decorate(row);
    });
  }

  /**
   * A TRIGGER DATE ARRIVES.
   *
   * This is the whole reason `due_on` cannot be computed once and left: the
   * property sells, the file is closed, the employee leaves, a date of birth is
   * finally recorded — years after the record was sentenced — and the due date
   * exists from that moment. It is recorded as a manual act (who, when) because
   * for every trigger with no automatic source, a person asserting "the property
   * sold on this date" is the evidence.
   *
   * ONE DATE PER TRIGGER. `seq` names which leg the date belongs to and may be
   * omitted only where the class has exactly one — a class that runs from two
   * dates has two answers, and putting a termination date into the date-of-birth
   * leg would produce a due date eighteen years early with nothing on any screen
   * to show it. The refusal names the legs so the caller can say which they
   * meant.
   *
   * Passing null CLEARS that leg, which puts the record back to
   * 'awaiting_trigger'. That is the correction path for a date entered against
   * the wrong record, and it moves in the safe direction: a record with an
   * undated leg can never fall due.
   *
   * AND CLEARING IT MAKES IT STAY CLEARED (migration 0244). It did not before:
   * the `disposal.recompute` two lines below re-derives every leg through
   * `disposal.auto_trigger_date`, and 502 of the 1,087 shipped class triggers
   * have an automatic source, so on one of those the date a records officer had
   * just removed came straight back inside the same transaction and the record
   * was destroyable again with nothing on any screen to say so. The same scar as
   * migration 0232's safety rule 1, written out at length in
   * run/disposal-run.sql.ts: a decision made by REMOVING a date does not
   * survive, so the decision is recorded in `trigger_cleared_seqs` instead,
   * where the recompute READS it rather than overwrites it. Recording a date
   * against the leg again takes it back off that list, which is the way back.
   *
   * AND RECORDING ONE MAKES IT STAY RECORDED (migration 0253), which is the
   * mirror of that and was the third time round the same scar. The recompute
   * writes its answer back into `trigger_dates`, so on the next pass a date the
   * PRODUCT derived was read back as though a person had entered it, and it
   * outlived its own source: reopening a finalised service request left the
   * record's due date standing on a completion that had been reversed. The two
   * cases cannot be told apart after the fact, so this method records which it
   * is at the moment it knows. `trigger_recorded_seqs` is that record, and every
   * leg NOT on it is re-derived from its register on every recompute.
   */
  async setTriggerDate(
    council: string, userId: string | null, k: RecordKey,
    date: string | null, note?: string | null, seq?: number | null,
  ) {
    this.assertKey(k);
    assertCalendarDate(date);
    return this.tenant.withUser(council, userId, async (c) => {
      const cur = (await c.query(TRIGGER_CONTEXT_SQL, [k.blobTable, k.blobColumn, k.rowId])).rows[0];
      const leg = resolveLeg(cur, seq);
      const count = Number(cur.trigger_count ?? 0);

      /* WRITTEN INTO THE ARRAY, NEVER INTO `due_on`. `trigger_dates` is sized to
       * the class's triggers first (a shorter array would leave the later legs
       * unreadable), then the one element is replaced. `disposal.recompute`
       * folds the set and is the only thing that writes a due date. */
      await c.query(
        `UPDATE disposal.record_sentence s
            SET trigger_dates = (
                  SELECT array_agg(CASE WHEN g = $4::int THEN $5::date
                                        ELSE (CASE WHEN s.trigger_dates IS NULL
                                                     OR array_length(s.trigger_dates, 1) IS NULL
                                                     OR g > array_length(s.trigger_dates, 1)
                                                   THEN NULL ELSE s.trigger_dates[g] END) END ORDER BY g)
                    FROM generate_series(1, GREATEST($6::int, COALESCE(array_length(s.trigger_dates, 1), 0))) AS g),
                -- The legacy column is kept in step in the same statement.
                -- disposal.trigger_dates_for falls back to it for leg 1 of a
                -- single-trigger class (0220), so leaving it behind would make
                -- CLEARING a date silently do nothing — the old value would be
                -- read straight back and the record would stay due.
                trigger_date = CASE WHEN $4::int = 1 THEN $5::date ELSE s.trigger_date END,
                -- THE DECISION, WHERE A RECOMPUTE READS IT. See the docstring:
                -- clearing puts this leg on the list and recording a date takes
                -- it off, and disposal.trigger_dates_for answers NULL for
                -- anything on it rather than falling through to the automatic
                -- source. Without this line "clear" is a no-op on 502 of the
                -- 1,087 shipped legs.
                trigger_cleared_seqs = CASE WHEN $5::date IS NULL
                  THEN (SELECT COALESCE(array_agg(DISTINCT x), '{}'::int[])
                          FROM unnest(s.trigger_cleared_seqs || ARRAY[$4::int]) x)
                  ELSE (SELECT COALESCE(array_agg(x), '{}'::int[])
                          FROM unnest(s.trigger_cleared_seqs) x WHERE x <> $4::int) END,
                -- AND THE OTHER HALF OF THE SAME DECISION (migration 0253).
                -- This list says which legs a PERSON dated; every other leg is
                -- derived from its automatic source afresh on every recompute,
                -- rather than from the copy the last recompute left behind in
                -- trigger_dates. Without this line the date written above would
                -- be indistinguishable from a derived one, and the next
                -- recompute would throw it away in favour of the register.
                -- It moves exactly opposite to the cleared list beside it.
                trigger_recorded_seqs = CASE WHEN $5::date IS NULL
                  THEN (SELECT COALESCE(array_agg(x), '{}'::int[])
                          FROM unnest(s.trigger_recorded_seqs) x WHERE x <> $4::int)
                  ELSE (SELECT COALESCE(array_agg(DISTINCT x), '{}'::int[])
                          FROM unnest(s.trigger_recorded_seqs || ARRAY[$4::int]) x) END,
                sentence_source='manual', sentenced_by=$7,
                note=COALESCE($8, note), updated_at=now()
          WHERE s.blob_table=$1 AND s.blob_column=$2 AND s.row_id=$3`,
        [k.blobTable, k.blobColumn, k.rowId, leg, date || null,
         Math.max(count, leg), userId, note || null]);

      await c.query(`SELECT disposal.recompute(NULL, $1, $2, $3::uuid)`, [k.blobTable, k.blobColumn, k.rowId]);
      const row = (await c.query(`${SENTENCE_SELECT} WHERE s.blob_table=$1 AND s.blob_column=$2 AND s.row_id=$3`,
        [k.blobTable, k.blobColumn, k.rowId])).rows[0];
      return decorate(row);
    });
  }

  /**
   * WHAT RECORDING THAT DATE WOULD DO, BEFORE ANYBODY COMMITS TO IT.
   *
   * Recording a trigger date is the act that can make a record destroyable, so
   * the screen has to be able to say the resulting due date before the officer
   * presses the button, and it may not work that date out for itself. There is
   * one piece of due-date arithmetic in this product; a second one in TypeScript
   * for a preview is how the preview and the save come to disagree on the one
   * screen where somebody is about to make records destroyable.
   *
   * So this refuses exactly what the save refuses (an unnamed leg on a
   * multi-trigger class, a leg the class does not have) and then asks
   * `disposal.preview_trigger_date`, which runs the same assembly the save runs
   * and writes nothing.
   */
  async previewTriggerDate(council: string, k: RecordKey, date: string | null, seq?: number | null) {
    this.assertKey(k);
    assertCalendarDate(date);
    const cur = (await this.tenant.query<any>(council, TRIGGER_CONTEXT_SQL,
      [k.blobTable, k.blobColumn, k.rowId]))[0];
    const leg = resolveLeg(cur, seq);
    const preview = (await this.tenant.query<any>(council,
      `SELECT disposal.preview_trigger_date($1, $2, $3::uuid, $4::int, $5::date) AS p`,
      [k.blobTable, k.blobColumn, k.rowId, leg, date || null]))[0]?.p ?? null;
    const legs: Leg[] = Array.isArray(cur.triggers) ? cur.triggers : [];
    const undated: string[] = Array.isArray(preview?.undated) ? preview.undated : [];
    return {
      seq: leg,
      legName: legs.find((t) => Number(t.seq) === leg)?.name ?? 'this trigger',
      dueOnNow: preview?.dueOnNow ?? null,
      dueOn: preview?.dueOn ?? null,
      triggers: preview?.triggers ?? [],
      undated,
      awaiting: awaitingPhrase(undated),
      /** The consequence in one sentence, composed where every other sentence in
       *  this module is composed rather than in the browser. */
      consequence: triggerConsequence(date, preview?.dueOn ?? null, undated),
    };
  }

  /**
   * A REVIEW DECISION, the only thing that can make a `requires_review` record
   * disposable, and until migration 0244 nothing in the product could record it.
   *
   * `disposal.sentence_due_on` returns NULL unconditionally for a class marked
   * `requires_review`, which is right: no arithmetic can decide "until
   * administrative or reference use ceases". DISPOSAL.md says what happens
   * instead, "a records officer decides, and recording that decision as a due
   * date is what makes the record disposable", and this is that act. It is a
   * RECORDED decision: the date, the person, the moment and the reason, kept
   * together, because it is the only due date in this module that no arithmetic
   * stands behind and it is the one a council would have to defend.
   *
   * THREE REFUSALS, EACH NAMING WHAT TO DO INSTEAD:
   *
   *   • A class that is NOT a review class. Its due date comes from its trigger,
   *     and a date written over the top of that would be a second opinion about
   *     when it falls due. Record the trigger date instead.
   *   • A class that is never destroyed (`retain_permanently`,
   *     `retain_in_agency`). A due date on one of those puts a record that must
   *     be kept onto a destruction list.
   *   • A date EARLIER than the class's own period would give from the dates
   *     already recorded, without `confirmShorter`. That is the same control,
   *     by the same arithmetic, that governs every other path in this module
   *     that can shorten a retention, and here it is answering a question the
   *     officer has been shown, not a flag somebody could set without seeing one.
   *
   * Passing `dueOn: null` WITHDRAWS the decision, which is always allowed: it
   * can only take a due date away, and the record goes back onto the review list
   * where it was.
   */
  async setReviewDecision(
    council: string, userId: string | null, k: RecordKey,
    dto: { dueOn?: string | null; reason?: string | null; confirmShorter?: boolean },
  ) {
    this.assertKey(k);
    const dueOn = dto?.dueOn ? String(dto.dueOn).slice(0, 10) : null;
    assertCalendarDate(dueOn);
    const reason = String(dto?.reason ?? '').trim();

    return this.tenant.withUser(council, userId, async (c) => {
      const cur = (await c.query(
        `SELECT s.class_id, s.due_on, s.trigger_dates, s.trigger_date, s.trigger_cleared_seqs,
                s.trigger_recorded_seqs,
                c.class_no, c.requires_review, c.disposal_action, c.use_earliest,
                a.number, a.status, a.class_load_state,
                m.document_date, m.registered_at,
                disposal.due_on_multi(
                  s.class_id,
                  /* BOTH DECISIONS, OR THE FLOOR IS NOT THE CLASS'S FLOOR.
                     disposal.trigger_dates_for takes the RECORDED set as its
                     ninth argument (migration 0253), defaulted to "nothing was
                     recorded" for the one caller that has no sentence row in
                     hand. This caller has one. Leaving the argument off derived
                     every leg the product can date for this record afresh, so
                     the floor a review decision is measured against was worked
                     out from dates an officer had already corrected: a decision
                     years shorter than the class provides for went through with
                     nothing to confirm, and one that was not short raised a
                     warning nobody could act on. */
                  disposal.trigger_dates_for(s.class_id, s.trigger_dates, s.trigger_date,
                                             s.blob_table, s.row_id, m.document_date, m.registered_at,
                                             s.trigger_cleared_seqs, s.trigger_recorded_seqs),
                  c.use_earliest) AS class_floor
           FROM disposal.record_sentence s
           LEFT JOIN disposal.class c ON c.id = s.class_id
           LEFT JOIN disposal.authority a ON a.id = c.authority_id
           LEFT JOIN platform.record_metadata m
                  ON m.blob_table = s.blob_table AND m.blob_column = s.blob_column AND m.row_id = s.row_id
          WHERE s.blob_table=$1 AND s.blob_column=$2 AND s.row_id=$3`,
        [k.blobTable, k.blobColumn, k.rowId])).rows[0];
      if (!cur) {
        throw new BadRequestException('That record has not been sentenced, so there is no class for a review decision to be about.');
      }

      if (dueOn) {
        if (!cur.requires_review) {
          throw new BadRequestException(
            `${cur.number ?? ''} ${cur.class_no ?? ''} does not ask for a person's decision: its period runs from a date, `
            + `and writing a due date over the top of that would be a second opinion about when the record falls due. `
            + `Record the date its retention runs from instead.`);
        }
        if (cur.disposal_action === 'retain_permanently' || cur.disposal_action === 'retain_in_agency') {
          throw new BadRequestException(
            `${cur.number ?? ''} ${cur.class_no ?? ''} is not a destruction (the record is retained), so it has no due date to decide. `
            + `A date here would put a record the council must keep onto a destruction list.`);
        }
        if (!reason) {
          throw new BadRequestException(
            'A review decision needs a reason. It is the only due date in this module that no arithmetic stands behind, '
            + 'and it is what the council answers "why was this destroyed?" with years later.');
        }
        /* THE CLASS'S OWN PERIOD IS STILL A FLOOR. Several review classes carry
         * one as well as the words ("destroy 7 years after the file is closed,
         * once reference use has ceased"), and a decision that lands before it
         * is a retention shortened by a person rather than by the authority. It
         * is allowed, that is what the flag is for, but only deliberately, and
         * only after being told in the same words every other shortening in this
         * module is described in. Where the class's period cannot be computed at
         * all (its legs are undated, which is the common case for a review
         * class) there is no floor and nothing to confirm. */
        const floor = cur.class_floor ? String(cur.class_floor).slice(0, 10) : iso(cur.class_floor);
        if (floor && dueOn < floor && dto?.confirmShorter !== true) {
          return {
            applied: false,
            message:
              `${cur.number ?? ''} ${cur.class_no ?? ''} would not fall due until ${floor} on the dates already recorded against it, `
              + `and you are deciding ${dueOn}, which is ${dayGap(dueOn, floor)} earlier. That makes this record destroyable sooner than `
              + `its class provides for, so it is not written unless you say you accept it.`,
          };
        }
      }

      await c.query(
        `UPDATE disposal.record_sentence s
            SET due_on_override          = $4::date,
                -- PINNED TO THE CLASS IT WAS DECIDED ABOUT (migration 0244).
                -- disposal.recompute ignores the override the moment the record
                -- is on a different class, so a resentence, a mapping change or
                -- an outcome rule cancels the decision without knowing this
                -- column exists.
                due_on_override_class_id = CASE WHEN $4::date IS NULL THEN NULL ELSE s.class_id END,
                due_on_override_by       = CASE WHEN $4::date IS NULL THEN NULL ELSE $5::uuid END,
                due_on_override_at       = CASE WHEN $4::date IS NULL THEN NULL ELSE now() END,
                due_on_override_reason   = CASE WHEN $4::date IS NULL THEN NULL ELSE $6::text END,
                updated_at               = now()
          WHERE s.blob_table=$1 AND s.blob_column=$2 AND s.row_id=$3`,
        [k.blobTable, k.blobColumn, k.rowId, dueOn, userId, reason || null]);

      // The one place due_on comes from, in the same transaction as the decision.
      await c.query(`SELECT disposal.recompute(NULL, $1, $2, $3::uuid)`, [k.blobTable, k.blobColumn, k.rowId]);
      const row = (await c.query(`${SENTENCE_SELECT} WHERE s.blob_table=$1 AND s.blob_column=$2 AND s.row_id=$3`,
        [k.blobTable, k.blobColumn, k.rowId])).rows[0];
      const sentence = decorate(row);
      return {
        applied: true,
        message: dueOn
          ? (iso(sentence?.dueOn) && iso(sentence.dueOn)! <= today()
              ? `The decision is recorded. This record is due from ${iso(sentence.dueOn)}, which has passed, so it can be put into a disposal run now.`
              : `The decision is recorded. This record falls due on ${iso(sentence?.dueOn) ?? dueOn}.`)
          : 'The decision is withdrawn. The record goes back onto the review list and nothing about it is due.',
        sentence,
      };
    });
  }

  /**
   * Recompute, over everything or over one class.
   *
   * Exposed because three things outside this service legitimately need it — the
   * maintenance tick (the calendar moved), the class-list loader (retentions
   * were corrected), and the resentence operation — and because giving them a
   * method rather than a statement is what keeps the formula in one place.
   */
  async recompute(council: string, opts: { classId?: string | null; key?: RecordKey | null } = {}): Promise<number> {
    const k = opts.key ?? null;
    const rows = await this.tenant.query<{ n: number }>(council,
      `SELECT disposal.recompute($1::uuid, $2, $3, $4::uuid) AS n`,
      [opts.classId ?? null, k?.blobTable ?? null, k?.blobColumn ?? null, k?.rowId ?? null]);
    return Number(rows[0]?.n ?? 0);
  }
}

/* ---------------------------------------------------------------------------
 * THE SENTENCE AS A PERSON READS IT.
 *
 * Two derived fields, both of which exist because the raw row is unreadable and
 * an unreadable row is one nobody checks:
 *
 *   phrase    what the class says, folded over its whole trigger set —
 *             "Destroy 25 years after Date of Birth, or 7 years after
 *             Termination Date — whichever is later". A screen that showed one
 *             leg of that class would be showing a date eighteen years early.
 *
 *   awaiting  WHICH leg is still undated. "Awaiting a trigger" on a two-leg
 *             class does not tell a records officer what to go and find, and it
 *             hides the fact that the other leg fell due years ago.
 * ------------------------------------------------------------------------- */
function decorate(row: any) {
  if (!row) return row;
  return {
    ...row,
    phrase: retentionPhrase(row),
    legs: triggerLines(row),
    awaiting: awaitingPhrase(row.awaitingTriggers ?? []),
  };
}

/* ---------------------------------------------------------------------------
 * ONE SELECT for a sentence, everywhere.
 *
 * Every read of a sentence needs the same eleven joined columns — the class, its
 * authority, the trigger's plain-English phrase and the record's own title — and
 * a screen that shows a due date without showing what class produced it is a
 * screen nobody can check. Written once so the review list, the awaiting-trigger
 * list and the single-record read cannot disagree about what a sentence looks
 * like.
 * ------------------------------------------------------------------------- */
const SENTENCE_SELECT = `
  SELECT s.blob_table AS "blobTable", s.blob_column AS "blobColumn", s.row_id AS "rowId",
         s.state, s.sentence_source AS "sentenceSource",
         s.trigger_code AS "triggerCode", t.label AS "triggerLabel",
         s.trigger_date AS "triggerDate", s.due_on AS "dueOn",
         /* THE REVIEW DECISION, WHERE ONE WAS RECORDED (0244). Shown beside the
          * due date rather than instead of it, because on a review class the
          * due date IS the decision and a screen that printed the date without
          * saying a person put it there would be showing arithmetic that never
          * happened. reviewDecisionApplies is false where the record has since
          * moved onto another class. The decision is then history, and the
          * recompute has already stopped honouring it. */
         s.due_on_override AS "reviewDecisionDueOn",
         s.due_on_override_at AS "reviewDecisionAt",
         s.due_on_override_reason AS "reviewDecisionReason",
         ru.username AS "reviewDecisionBy",
         (s.due_on_override IS NOT NULL AND s.due_on_override_class_id = s.class_id) AS "reviewDecisionApplies",
         /* The legs a person deliberately cleared. A screen has to be able to
          * say "this is blank because somebody removed it", not just "blank". */
         s.trigger_cleared_seqs AS "clearedTriggers",
         /* THE WHOLE TRIGGER SET, WITH THIS RECORD'S DATES ON IT. triggerDate
          * beside it is the legacy summary and is NULL for a multi-trigger
          * class on purpose (0220) — a screen that read only that column would
          * show a two-leg class as undated, or worse, show one leg of it as the
          * whole class. awaitingTriggers names the legs still missing, which is
          * what a records officer has to go and get. */
         disposal.sentence_trigger_json(s.class_id, s.trigger_dates) AS "triggers",
         disposal.undated_triggers(s.class_id, s.trigger_dates) AS "awaitingTriggers",
         c.use_earliest AS "useEarliest",
         s.sentenced_at AS "sentencedAt", u.username AS "sentencedBy",
         s.resentenced_at AS "resentencedAt", s.note,
         pc.class_no AS "previousClassNo",
         c.id AS "classId", c.class_no AS "classNo", c.description AS "classDescription",
         c.retention_years AS "retentionYears", c.retention_note AS "retentionNote",
         c.requires_review AS "requiresReview", c.disposal_action AS "disposalAction",
         a.number AS "authorityNumber", a.status AS "authorityStatus",
         a.class_load_state AS "classLoadState",
         m.title, m.register_code AS "registerCode", m.external_container AS "externalContainer",
         m.document_date AS "documentDate", m.registered_at AS "registeredAt"
    FROM disposal.record_sentence s
    LEFT JOIN disposal.class      c  ON c.id = s.class_id
    LEFT JOIN disposal.class      pc ON pc.id = s.previous_class_id
    LEFT JOIN disposal.authority  a  ON a.id = c.authority_id
    LEFT JOIN disposal.trigger_kind t ON t.code = s.trigger_code
    LEFT JOIN platform.app_user   u  ON u.id = s.sentenced_by
    LEFT JOIN platform.app_user   ru ON ru.id = s.due_on_override_by
    LEFT JOIN platform.record_metadata m
           ON m.blob_table = s.blob_table AND m.blob_column = s.blob_column AND m.row_id = s.row_id`;

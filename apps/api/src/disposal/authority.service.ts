import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ResentenceService } from './resentence.service';
import { RESENTENCE_EXCLUDED_STATES, SYNC_LOAD_STATE_SQL } from './disposal.sql';
/* THE ONE CANDIDATE QUERY. Imported rather than re-derived: see `livePosition`
 * below for the failure this prevents. These are pure SQL builders and constants
 * with no Nest dependencies, so importing them across the two disposal modules
 * costs nothing and creates no cycle. */
import {
  CATEGORY_LABEL, CATEGORY_REASON, FROZEN_CATEGORIES, candidateSql,
} from './run/disposal-run.sql';
import { DEFAULT_HORIZON } from './run/disposal-due.service';
import {
  CLASS_LOAD_STATES, DISPOSAL_ACTIONS, SENTENCE_STATES, authorityStateSentence, classLoadState,
  classRefusal, retentionPhrase, triggerCaption, triggerLines,
} from './disposal.vocabulary';

/* =============================================================================
 * THE REGISTRY OF AUTHORITIES AND THEIR CLASSES.
 *
 * A retention and disposal authority is a legal instrument. This service is the
 * part of LGERP that holds one, and everything about it is shaped by a single
 * asymmetry:
 *
 *   Being unable to dispose of a record costs a council storage and a nagging
 *   audit finding. Disposing of the wrong record destroys evidence that a court,
 *   a coroner, an ombudsman or a resident may need, and no backup brings it
 *   back.
 *
 * So every default here fails towards "cannot dispose yet", and the state that
 * says so — `class_load_state = 'not_loaded'` — is what ships.
 *
 * WHY CLASSES ARE LOADED, NOT SEEDED, NOT TYPED
 * -----------------------------------------------------------------------------
 * FA450 has hundreds of classes. Typing them in is hours of transcription with
 * no second pair of eyes, and a period that comes out one year short looks
 * exactly like one that did not. The published authority is a spreadsheet;
 * Excel saves it as CSV in two clicks; the CSV goes through the migration
 * loader, which already has column mapping, a dry run, per-row errors, an
 * upsert-shaped re-run and a revert. That is a better transcription process than
 * anything this module could invent, and it leaves a dated batch with a name on
 * it — which is what "under what authority did you destroy this" is answered
 * with.
 *
 * A council may still EDIT one class by hand (a correction, a council-specific
 * authority of their own). That path exists, it is marked `council_edited`, and
 * it recomputes every sentence hanging off that class — because correcting a
 * retention period and leaving four hundred stale due dates behind is the exact
 * failure migration 0216 exists to prevent.
 * ===========================================================================*/

@Injectable()
export class DisposalAuthorityService {
  private readonly log = new Logger('DisposalAuthority');

  constructor(
    private readonly tenant: TenantService,
    /* The one opinion in this product about whether a change shortens a
     * retention. Editing a class moves a corpus onto a different rule exactly as
     * replacing a superseded authority does, so it is refused for the same
     * reasons by the same arithmetic — see `comparePairOn`. */
    private readonly resentencing: ResentenceService,
  ) {}

  // =========================================================================
  //  Authorities
  // =========================================================================
  /**
   * Every authority with its class count and its load state.
   *
   * The sync-down runs FIRST, on every read. See SYNC_LOAD_STATE_SQL: an
   * authority whose classes were reverted out from under it would otherwise
   * still read 'loaded', and 'loaded' is what unblocks disposal.
   */
  async listAuthorities(council: string) {
    await this.tenant.query(council, SYNC_LOAD_STATE_SQL);
    const rows = await this.tenant.query<any>(council,
      `SELECT a.id, a.number, a.title, a.issuer, a.kind,
              a.approved_on AS "approvedOn", a.in_force_from AS "inForceFrom",
              a.superseded_by AS "supersededBy", a.status,
              a.class_load_state AS "classLoadState", a.class_source AS "classSource",
              a.classes_loaded_at AS "classesLoadedAt",
              u.username AS "classesLoadedBy",
              a.is_shipped AS "isShipped", a.note,
              a.schedule_source_file AS "scheduleSourceFile",
              a.active_from AS "activeFrom", a.active_to AS "activeTo",
              (SELECT count(*)::int FROM disposal.class c WHERE c.authority_id = a.id AND c.is_active) AS "classCount",
              -- How many of the authority's classes this council has corrected.
              -- An override of a legal instrument is a thing an auditor asks
              -- about, so the count is on the row rather than being something
              -- somebody has to go and look for class by class.
              (SELECT count(*)::int FROM disposal.class c3
                WHERE c3.authority_id = a.id AND c3.is_active AND c3.council_edited) AS "councilEdited",
              (SELECT count(*)::int FROM disposal.classification cl
                WHERE cl.authority_id = a.id AND cl.is_active) AS "classificationCount",
              -- A filing place naming a class that is not in the register
              -- sentences NOTHING. Counted here so the screen can say so
              -- without a second round trip.
              (SELECT count(*)::int FROM disposal.classification cl2
                WHERE cl2.authority_id = a.id AND cl2.is_active
                  AND cl2.schedule_class_no IS NOT NULL AND cl2.class_id IS NULL) AS "classificationUnresolved",
              (SELECT count(*)::int FROM disposal.record_sentence s
                 JOIN disposal.class c2 ON c2.id = s.class_id
                WHERE c2.authority_id = a.id) AS "sentencedRecords",
              -- The one fact that decides whether this authority can authorise
              -- anything at all. Stated as a boolean rather than left for a
              -- screen to derive from two other columns and get wrong.
              --
              -- "<> loaded", not "= not_loaded": 'partial' means the file had
              -- rows the loader REFUSED, and the loader tells the operator in so
              -- many words that "the authority is marked PARTIALLY LOADED and
              -- disposal stays blocked under it". The disposal run's candidate
              -- query has always agreed (class_load_state <> 'loaded'); this
              -- screen was the one place that called a half-loaded class list
              -- good enough to dispose under.
              (a.class_load_state <> 'loaded' OR a.status IN ('superseded','withdrawn','draft')) AS "blocksDisposal"
         FROM disposal.authority a
         LEFT JOIN platform.app_user u ON u.id = a.classes_loaded_by
        ORDER BY (a.status = 'in_force') DESC, a.number`);

    /* THE STATE IN WORDS, COMPOSED ONCE. A screen handed `class_load_state:
     * 'partial'` has to decide for itself what that means, and the wrong guess
     * — "partly loaded, so mostly fine" — is a council authorising destructions
     * against a class list with holes in it. See disposal.vocabulary.ts. */
    return rows.map((r) => ({
      ...r,
      loadState: classLoadState(r.classLoadState),
      stateSentence: authorityStateSentence(r),
    }));
  }

  async saveAuthority(council: string, userId: string | null, dto: any) {
    const number = String(dto?.number ?? '').trim();
    const title = String(dto?.title ?? '').trim();
    if (!number) throw new BadRequestException('An authority number is required — FA450, GA28, or your own council authority’s reference.');
    if (!title) throw new BadRequestException('An authority title is required. It is what appears on a destruction certificate.');
    const kind = ['functional', 'general', 'council'].includes(dto?.kind) ? dto.kind : 'functional';
    const status = ['draft', 'in_force', 'superseded', 'withdrawn'].includes(dto?.status) ? dto.status : 'in_force';

    return this.tenant.withUser(council, userId, async (c) => {
      if (dto?.id) {
        // `class_load_state` is NOT settable from here, on purpose. It is a
        // statement about whether a class list was actually loaded, and a screen
        // that could set it to 'loaded' would be a screen that unblocks disposal
        // against an empty authority in one click.
        const r = await c.query(
          `UPDATE disposal.authority
              SET number=$2, title=$3, issuer=$4, kind=$5, approved_on=$6, in_force_from=$7,
                  superseded_by=$8, status=$9, note=$10, updated_at=now()
            WHERE id=$1 RETURNING id`,
          [dto.id, number, title, String(dto?.issuer ?? '').trim() || 'NSW State Archives and Records', kind,
           dto?.approvedOn || null, dto?.inForceFrom || null, dto?.supersededBy || null, status, dto?.note || null]);
        if (!r.rowCount) throw new BadRequestException('That authority no longer exists.');
        return { id: r.rows[0].id };
      }
      const dup = await c.query(`SELECT id FROM disposal.authority WHERE upper(number)=upper($1)`, [number]);
      if (dup.rowCount) throw new BadRequestException(`Authority "${number}" is already in the register. Edit it rather than adding a second one — a record sentenced under it has to name exactly one.`);
      const r = await c.query(
        `INSERT INTO disposal.authority (number, title, issuer, kind, approved_on, in_force_from, superseded_by, status, note, is_shipped, class_load_state)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,false,'not_loaded') RETURNING id`,
        [number, title, String(dto?.issuer ?? '').trim() || 'NSW State Archives and Records', kind,
         dto?.approvedOn || null, dto?.inForceFrom || null, dto?.supersededBy || null, status, dto?.note || null]);
      return { id: r.rows[0].id };
    });
  }

  /**
   * Remove an authority. Refused while anything is sentenced under it — those
   * records would be left naming a class that no longer exists, and 0215's
   * `sentence_class_chk` says a sentenced record must name its class. Resentence
   * them first; that is what resentencing is for.
   */
  async deleteAuthority(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const a = (await c.query(`SELECT number, is_shipped FROM disposal.authority WHERE id=$1`, [id])).rows[0];
      if (!a) return { ok: false, message: 'That authority no longer exists.' };
      const used = Number((await c.query(
        `SELECT count(*)::int AS n FROM disposal.record_sentence s
           JOIN disposal.class c2 ON c2.id = s.class_id WHERE c2.authority_id=$1`, [id])).rows[0].n);
      if (used) {
        return { ok: false, message:
          `${used.toLocaleString('en-AU')} record(s) are sentenced under ${a.number}. Deleting it would leave them naming a class that no longer exists — `
          + `resentence them onto the authority that replaced it first.` };
      }
      if (a.is_shipped) {
        return { ok: false, message:
          `${a.number} ships with LGERP because every NSW council needs it in the register: the ten published State Archives authorities, with all of their classes. `
          + `You cannot delete it. If it is not relevant to this council, set its status to Withdrawn instead.` };
      }
      await c.query(`DELETE FROM disposal.authority WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  // =========================================================================
  //  Classes
  // =========================================================================
  async listClasses(council: string, authorityId?: string | null, opts: { limit?: number } = {}) {
    const limit = Math.min(Math.max(Number(opts.limit ?? 5000) || 5000, 1), 20000);
    /* The invariant asserted where it is READ, exactly as SYNC_LOAD_STATE_SQL is
     * above: a class's periods live on `disposal.class_trigger`, and a class
     * written before 0220 carries them on the legacy columns instead. Migrating
     * it here means the screen cannot show a class whose rule it does not know,
     * and it is one-directional and idempotent — a class that already has
     * triggers is never touched. */
    await this.tenant.query(council, `SELECT disposal.ensure_class_triggers($1::uuid)`, [null]);
    const rows = await this.tenant.query<any>(council,
      `SELECT c.id, c.authority_id AS "authorityId", a.number AS "authorityNumber", a.status AS "authorityStatus",
              a.class_load_state AS "classLoadState",
              c.class_no AS "classNo", c.function_name AS "functionName", c.activity_name AS "activityName",
              c.description, c.retention_years AS "retentionYears", c.retention_note AS "retentionNote",
              c.trigger_code AS "triggerCode", t.label AS "triggerLabel",
              c.disposal_action AS "disposalAction", c.requires_review AS "requiresReview",
              c.council_edited AS "councilEdited", c.is_active AS "isActive",
              -- EDITING A SHIPPED CLASS IS AN OVERRIDE OF A LEGAL INSTRUMENT, and
              -- an override nobody can see is an override nobody can check. So
              -- the class carries what the AUTHORITY said (as the load wrote it),
              -- who changed it and when — migration 0230. NULL on a class the
              -- council created themselves: there is no published version of it.
              c.shipped_snapshot AS "shipped",
              -- The published legs rendered by the SAME database functions that
              -- render the live ones, so "what the authority said" and "what it
              -- says now" are two readings of one vocabulary rather than two
              -- wordings that can drift apart.
              (SELECT jsonb_agg(jsonb_build_object(
                        'seq',    (t->>'seq')::int,
                        'action', t->>'action',
                        'years',  (t->>'years')::int,
                        'months', (t->>'months')::int,
                        'field',  t->>'field',
                        'name',   disposal.trigger_name(t->>'field', t->>'name'),
                        'phrase', disposal.trigger_phrase(t->>'field', t->>'name'))
                      ORDER BY (t->>'seq')::int)
                 FROM jsonb_array_elements(COALESCE(c.shipped_snapshot->'triggers', '[]'::jsonb)) t) AS "shippedTriggers",
              eu.username AS "editedBy", c.edited_at AS "editedAt",
              -- THE WHOLE RULE, NOT ONE LEG OF IT. 36 of the 1,048 classes in
              -- the ten published authorities run from two or three dates and
              -- the LONGEST governs; retentionYears beside this is NULL for
              -- every one of them (0218) precisely so nothing reads one leg as
              -- the class. is_heading is here because a heading is a place in
              -- the tree, not a rule, and the screen must not offer it as one.
              disposal.class_trigger_json(c.id) AS triggers,
              c.use_earliest AS "useEarliest", c.is_heading AS "isHeading",
              c.parent_class_no AS "parentClassNo",
              (SELECT count(*)::int FROM disposal.record_sentence s WHERE s.class_id = c.id) AS "recordCount",
              (SELECT count(*)::int FROM platform.record_class_map m WHERE m.disposal_class_id = c.id) AS "mappingCount"
         FROM disposal.class c
         JOIN disposal.authority a ON a.id = c.authority_id
         LEFT JOIN disposal.trigger_kind t ON t.code = c.trigger_code
         LEFT JOIN platform.app_user eu ON eu.id = c.edited_by
        WHERE ($1::uuid IS NULL OR c.authority_id = $1)
        ORDER BY a.number, c.class_no
        LIMIT $2`,
      [authorityId || null, limit]);
    /* The sentence a records officer checks against the published authority, and
     * each leg on its own line for a class that has more than one.
     *
     * `shippedPhrase` is the SAME sentence for what the AUTHORITY said, from the
     * same builder. Present only where the council has overridden the class and
     * the two therefore differ — a class nobody has touched would print the same
     * sentence twice, which reads as a discrepancy where there is none. */
    return rows.map((r) => {
      const overridden = r.councilEdited && r.shipped;
      const shippedPhrase = overridden
        ? retentionPhrase({
            disposalAction: r.shipped.disposalAction, requiresReview: r.shipped.requiresReview,
            retentionYears: r.shipped.retentionYears, triggers: r.shippedTriggers,
            useEarliest: r.shipped.useEarliest,
          })
        : null;
      return {
        ...r,
        phrase: retentionPhrase(r),
        legs: triggerLines(r),
        shippedPhrase: shippedPhrase && shippedPhrase !== retentionPhrase(r) ? shippedPhrase : null,
        shippedLegs: overridden ? triggerLines({ triggers: r.shippedTriggers }) : [],
      };
    });
  }

  /**
   * WHAT A CLASS BEING EDITED WOULD SAY, WITHOUT SAVING IT.
   *
   * The class editor has to show the rule as a sentence while somebody types it,
   * because "Destroy 25 years after Date of Birth, or 7 years after Termination
   * Date — whichever is later" is checkable against the published authority and
   * three numbered rows of inputs are not.
   *
   * It is answered HERE rather than composed in the browser, and that is the
   * whole reason this method exists. There is exactly one composer of a
   * retention sentence in this product (disposal.vocabulary.ts) and exactly one
   * source for the wording of a trigger (disposal.trigger_phrase). A second
   * composer living in the staff app would eventually render a two-leg class as
   * one of its legs, on the screen whose entire job is to be checked — so the
   * form asks the same code that will describe the class once it is saved.
   *
   * Reads nothing but the trigger vocabulary and writes nothing at all.
   */
  async describeClass(council: string, dto: any) {
    const disposalAction = String(dto?.disposalAction ?? 'destroy').trim();
    const requiresReview = dto?.requiresReview === true;
    const useEarliest = dto?.useEarliest === true;
    const retentionYears = dto?.retentionYears === '' || dto?.retentionYears == null ? null : Number(dto.retentionYears);
    const legs = normaliseTriggerInput(dto?.triggers, disposalAction);

    // The date each leg runs from, named and phrased by the database's own
    // vocabulary — the same two functions disposal.class_trigger_json uses.
    const named = legs.length
      ? await this.tenant.query<any>(council,
          `SELECT t.i AS seq, disposal.trigger_name(t.f, t.nm) AS name, disposal.trigger_phrase(t.f, t.nm) AS phrase
             FROM unnest($1::int[], $2::text[], $3::text[]) AS t(i, f, nm) ORDER BY t.i`,
          [legs.map((l) => l.seq), legs.map((l) => l.field), legs.map((l) => l.name)])
      : [];

    const triggers = legs.map((l, i) => ({
      seq: l.seq, action: l.action, years: l.years, months: l.months, field: l.field,
      name: named[i]?.name ?? l.name ?? l.field, phrase: named[i]?.phrase ?? '',
    }));
    const shape = { disposalAction, requiresReview, retentionYears, triggers, useEarliest };
    return {
      phrase: retentionPhrase(shape),
      legs: triggerLines(shape),
      /* The refusal the save would give, offered BEFORE the save. A class that
       * says destroy and does not say when is refused either way; saying so
       * while the form is open is the difference between a correction and a
       * rejected submission. */
      refusal: classRefusal({
        classNo: String(dto?.classNo ?? '').trim() || '(no number)',
        disposalAction, retentionYears, requiresReview,
        triggerCode: dto?.triggerCode ?? null, triggerCount: triggers.length,
      }),
    };
  }

  /**
   * Add or correct ONE class by hand.
   *
   * Correcting a retention period is the case that motivates migration 0216: the
   * four hundred sentences already computed from the old period do not fix
   * themselves, and a stale `due_on` is how a record becomes destroyable a year
   * early. So this always ends with `disposal.recompute(class)`, in the same
   * transaction as the correction — there is no window in which the class says
   * twelve years and the records say seven.
   *
   * A CLASS MAY RUN FROM MORE THAN ONE DATE, AND THIS FORM MUST NOT HALVE ONE
   * -----------------------------------------------------------------------------
   * `triggers` is the whole set — each leg with its own period and its own date
   * — and it is what is written. The single `retentionYears` + `triggerCode`
   * pair is still accepted, because a council correcting an ordinary class
   * should not have to think about arrays, but it can only ever describe ONE
   * leg. So a class that already has SEVERAL is refused unless the caller sends
   * the whole set back: silently collapsing FA450-05.03 to its 7-year leg
   * because a form posted one number would take eighteen years off a record
   * about a child, and nothing on the screen would have said so.
   *
   * `disposal.class_trigger` is where the periods live; `retention_years` and
   * `trigger_code` on the class are maintained from them by
   * `disposal.sync_class_summary` (0218) and are NULL / 'multiple' for a
   * multi-trigger class on purpose.
   */
  async saveClass(council: string, userId: string | null, dto: any) {
    const classNo = String(dto?.classNo ?? '').trim();
    const disposalAction = String(dto?.disposalAction ?? '').trim();
    const requiresReview = dto?.requiresReview === true;
    const retentionYears = dto?.retentionYears === '' || dto?.retentionYears == null ? null : Number(dto.retentionYears);
    const legs = normaliseTriggerInput(dto?.triggers, disposalAction);
    const refusal = classRefusal({
      classNo, disposalAction, retentionYears, requiresReview,
      triggerCode: dto?.triggerCode ?? null, triggerCount: legs.length,
    });
    if (refusal) throw new BadRequestException(refusal);

    return this.tenant.withUser(council, userId, async (c) => {
      const authorityId = String(dto?.authorityId ?? '').trim();
      if (!authorityId) throw new BadRequestException('A class must belong to an authority.');

      /* WHICH CLASS THIS IS ACTUALLY CHANGING.
       *
       * Normally the id the caller sent. But "add a class" whose number already
       * exists under that authority is an EDIT of that class — the natural key
       * is (authority, class number) and there cannot be two — and it has to be
       * treated as one, or the whole comparison below could be walked around by
       * leaving the id off the request. */
      const targetId: string | null = dto?.id
        ? String(dto.id)
        : ((await c.query(
            `SELECT id FROM disposal.class WHERE authority_id = $1 AND upper(class_no) = upper($2)`,
            [authorityId, classNo])).rows[0]?.id ?? null);

      /* A HEADING IS A PLACE IN THE AUTHORITY, NOT A RULE.
       *
       * 426 of the 1,491 published entries are functions and activities: they
       * have children, nothing may be sentenced to them (the database refuses
       * it outright — disposal.refuse_heading_sentence), and giving one a
       * retention period would produce a period that can never apply to
       * anything. Refused here in words, because the constraint that catches it
       * says `class_heading_not_actionable_chk` and names neither the class nor
       * the reason. */
      const heading = targetId
        ? (await c.query(`SELECT is_heading, class_no FROM disposal.class WHERE id = $1`, [targetId])).rows[0]
        : null;
      if (heading?.is_heading && (legs.length || retentionYears != null)) {
        throw new BadRequestException(
          `${heading.class_no} is a HEADING — a function or an activity in the authority's own tree, not a class of record. `
          + `Nothing can be sentenced to it, so a retention period on it could never apply to anything. `
          + `Put the period on one of the classes underneath it.`);
      }

      /* What the class runs from TODAY, before anything is written. A class with
       * two triggers cannot be corrected by a form that carries one. */
      const existing = targetId
        ? Number((await c.query(`SELECT disposal.trigger_count($1::uuid) AS n`, [targetId])).rows[0]?.n ?? 0)
        : 0;
      if (existing > 1 && !legs.length) {
        const names = (await c.query(
          `SELECT disposal.trigger_name(trigger_field, user_date_name) AS name
             FROM disposal.class_trigger WHERE class_id=$1 ORDER BY seq`, [targetId])).rows.map((r: any) => r.name);
        throw new BadRequestException(
          `Class ${classNo} runs from ${existing} dates — ${names.join(', ')} — and whichever falls LATER governs. `
          + `Saving it with a single retention period would drop the others and make these records destroyable years early. `
          + `Send the whole set of triggers, or edit the class where all of them are shown.`);
      }

      /* THE SET TO WRITE. Either the legs the caller sent, or the one leg the
       * simple form describes. A class with no period at all — "until
       * administrative or reference use ceases" — keeps NO trigger row: the
       * absence of a period must stay an absence, because a row saying zero
       * years is an instruction to destroy at the trigger date. */
      const trigger = String(dto?.triggerCode ?? '').trim() || (disposalAction === 'retain_permanently' ? 'never' : '');
      let write = legs;

      /* A CALLER THAT SENDS BOTH MUST NOT BE SILENTLY OVERRULED.
       *
       * The ordinary correction is `{...theClass, retentionYears: 5}` — the
       * whole class read back, with one number changed — and the class it was
       * read from carries its triggers. Taking the triggers and ignoring the
       * number would make the correction do NOTHING, which is the worst
       * available outcome: a records officer would be told the class was saved
       * while the old period went on computing due dates.
       *
       * So a single-leg class takes the period from `retentionYears` when one is
       * sent, keeping the leg's own trigger and months. A MULTI-leg class
       * refuses it outright: one number cannot say what two legs say, and
       * guessing which leg it meant is how a 25-year leg becomes a 5-year one.
       */
      if (dto?.retentionYears !== undefined && write.length > 1) {
        throw new BadRequestException(
          `Class ${classNo} runs from ${write.length} dates, each with its own period, and whichever falls LATER governs. `
          + `A single retention period cannot say what those say — send the triggers with their periods instead.`);
      }
      if (dto?.retentionYears !== undefined && write.length === 1) {
        write = retentionYears == null
          ? []
          : [{ ...write[0], years: retentionYears }];
      }

      if (!write.length) {
        if (!trigger) {
          const known = (await c.query(`SELECT code FROM disposal.trigger_kind ORDER BY code`)).rows.map((r: any) => r.code);
          throw new BadRequestException(
            `Class ${classNo}: a retention period runs FROM something, so a trigger is required. We accept ${known.join(', ')}.`);
        }
        const knownRow = await c.query(`SELECT 1 FROM disposal.trigger_kind WHERE code=$1`, [trigger]);
        if (!knownRow.rowCount) {
          const all = (await c.query(`SELECT code FROM disposal.trigger_kind ORDER BY code`)).rows.map((r: any) => r.code);
          throw new BadRequestException(`Class ${classNo}: "${trigger}" is not a trigger we know. We accept ${all.join(', ')}.`);
        }
        if (retentionYears != null && !['retain_permanently', 'retain_in_agency'].includes(disposalAction)) {
          write = [{ seq: 1, years: retentionYears, months: 0, field: trigger, name: null,
                     action: disposalAction === 'required_as_state_archive' ? 'state_archive' : 'destroy' }];
        }
      } else {
        // Every leg must name a date somebody can recognise. 'UserDefined' with
        // no name is a trigger that names no date at all, which 0218 refuses in
        // the schema — refused here in words, naming the leg.
        for (const t of write) {
          if (t.field === 'UserDefined' && !t.name) {
            throw new BadRequestException(
              `Class ${classNo}, trigger ${t.seq}: the authority names the date this period runs from ("Date of Birth", `
              + `"Termination Date"). A trigger with no date named cannot ever be given one.`);
          }
          if (!t.field) throw new BadRequestException(`Class ${classNo}, trigger ${t.seq}: say what the period runs from.`);
        }
      }

      /* The class's own summary columns. Written to agree with the set in the
       * same statement, because `class_destroy_needs_period_chk` (0215, relaxed
       * by 0220) tests them: a DESTROY class must say WHEN, and for a
       * multi-trigger class the answer is "on its trigger rows", spelt
       * 'multiple'. */
      const summaryYears = write.length === 1 ? write[0].years : write.length ? null : retentionYears;
      const summaryTrigger = write.length > 1 ? 'multiple' : (write.length === 1 ? write[0].field : trigger);
      const useEarliest = dto?.useEarliest === true;

      let id: string;
      /* THE CLASS AS IT STANDS, KEPT ALIVE UNTIL THE NEW VERSION CAN BE COMPARED
       * WITH IT.
       *
       * A retention cannot be compared with itself after it has been
       * overwritten, and the comparison that decides whether this edit SHORTENS
       * one works on two class rows (disposal.trigger_set_change, migration
       * 0220). So the old version is copied to a scratch row first — switched
       * off, under a name nothing can collide with — the edit is applied, the
       * two are compared, and the scratch row is deleted.
       *
       * It lives only inside this transaction and is never committed: if the
       * comparison refuses the edit, everything here rolls back together, and if
       * it allows it, the scratch row is gone before the commit. `disposal.class`
       * carries no triggers of its own, so nothing observes it. */
      let shadowId: string | null = null;
      if (targetId) {
        const shadow = await c.query(
          `INSERT INTO disposal.class
             (authority_id, class_no, description, retention_years, retention_note, trigger_code,
              disposal_action, requires_review, use_earliest, is_heading, is_active)
           SELECT authority_id, '~before-' || gen_random_uuid()::text, description, retention_years,
                  retention_note, trigger_code, disposal_action, requires_review, use_earliest, is_heading, false
             FROM disposal.class WHERE id = $1
           RETURNING id`, [targetId]);
        if (!shadow.rowCount) throw new BadRequestException('That class no longer exists.');
        shadowId = shadow.rows[0].id;
        await c.query(
          `INSERT INTO disposal.class_trigger (class_id, seq, action, years, months, trigger_field, user_date_name, rounding)
           SELECT $2, seq, action, years, months, trigger_field, user_date_name, rounding
             FROM disposal.class_trigger WHERE class_id = $1`, [targetId, shadowId]);

        const r = await c.query(
          `UPDATE disposal.class
              SET class_no=$2, function_name=$3, activity_name=$4, description=$5,
                  retention_years=$6, retention_note=$7, trigger_code=$8, disposal_action=$9,
                  requires_review=$10, is_active=$11, use_earliest=$12, council_edited=true,
                  edited_by=$13, edited_at=now(), updated_at=now()
            WHERE id=$1 RETURNING id`,
          [targetId, classNo, dto?.functionName || null, dto?.activityName || null, dto?.description || null,
           summaryYears, dto?.retentionNote || null, summaryTrigger, disposalAction, requiresReview,
           dto?.isActive !== false, useEarliest, userId]);
        if (!r.rowCount) throw new BadRequestException('That class no longer exists.');
        id = r.rows[0].id;
      } else {
        const r = await c.query(
          `INSERT INTO disposal.class
             (authority_id, class_no, function_name, activity_name, description,
              retention_years, retention_note, trigger_code, disposal_action, requires_review, use_earliest,
              council_edited, edited_by, edited_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,$12,now())
           RETURNING id`,
          [authorityId, classNo, dto?.functionName || null, dto?.activityName || null, dto?.description || null,
           summaryYears, dto?.retentionNote || null, summaryTrigger, disposalAction, requiresReview, useEarliest, userId]);
        id = r.rows[0].id;
      }

      /* REPLACE the trigger set rather than merging into it. A merge cannot
       * express "this class no longer runs from a date of birth", and a leg
       * nobody can remove is a retention nobody can correct. Deleted and
       * re-inserted inside the same transaction as the class, so no reader ever
       * sees a class whose legs are half written. */
      await c.query(`DELETE FROM disposal.class_trigger WHERE class_id=$1`, [id]);
      for (const t of write) {
        await c.query(
          `INSERT INTO disposal.class_trigger (class_id, seq, action, years, months, trigger_field, user_date_name)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [id, t.seq, t.action, t.years, t.months, t.field, t.name]);
      }
      // Keep the legacy summary honest about what was just written.
      await c.query(`SELECT disposal.sync_class_summary($1::uuid)`, [id]);

      /* ================================================================
       * AN EDIT MUST NEVER SHORTEN A RETENTION SILENTLY.
       *
       * The same rule the resentencing half enforces, and deliberately the same
       * arithmetic: `ResentenceService.comparePairOn` runs the one expression
       * that orders two classes and reaches its verdict from the one pair of
       * lists (SAFE_CHANGES / CONFIRM_CHANGES). Correcting a class from twelve
       * years to seven does to the records under it exactly what resentencing
       * them onto a seven-year class does — it makes them destroyable five years
       * sooner — and "the records manager typed it into a different screen" is
       * not a difference the records care about.
       *
       * LONGER and SAME are applied without comment. SHORTER and NOT COMPARABLE
       * are refused unless the caller says, in the request, that it accepts the
       * shorter retention — and the refusal quotes BOTH rules as sentences, so
       * what is being accepted is legible rather than implied.
       * ============================================================== */
      let change: any = null;
      /** Records whose recorded trigger dates no longer mean what they meant. */
      let datesCleared = 0;
      if (shadowId) {
        change = await this.resentencing.comparePairOn(c, shadowId, id);
        if (change?.requiresConfirmation && dto?.confirmShorter !== true) {
          const affected = Number((await c.query(
            `SELECT count(*)::int AS n FROM disposal.record_sentence WHERE class_id = $1`, [id])).rows[0].n);
          throw new BadRequestException(
            `This change keeps records under ${classNo} for LESS time than the class does now`
            + `${change.retentionChange === 'not_comparable' ? ', or for a period that cannot be compared with it,' : ''} `
            + `and ${affected.toLocaleString('en-AU')} record(s) are sentenced under it.\n\n`
            + `Now:       ${change.fromPhrase}\n`
            + `Would be:  ${change.toPhrase}\n\n`
            + `${change.reason} Check it against the published authority, then save it again confirming that you accept the shorter retention.`);
        }
        /* ================================================================
         * AND IF THE DATES THEMSELVES MOVED, WHAT WAS RECORDED AGAINST THEM
         * IS NOT ABOUT THIS CLASS ANY MORE.
         *
         * The confirmation above is about the class's PERIODS. This is a
         * different question and it is not answered by confirming a shortening:
         * `record_sentence.trigger_dates` is an array aligned to
         * `class_trigger.seq` (0220) and read positionally, so renaming a leg,
         * reordering two of them or removing one leaves every stored date
         * meaning a different event. A date that meant "date of birth" becomes
         * the termination date, and the due date is computed from it.
         *
         * The shadow row is still here, which is what makes this one line: it
         * holds the legs as they were, and `same_trigger_identities` is the same
         * test the resentence path uses. Cleared BEFORE the recompute below,
         * because a recompute against a re-pointed date produces a due date that
         * looks exactly as correct as a right one. Back to awaiting_trigger is
         * the safe direction: a record with an undated leg can never fall due.
         * ============================================================== */
        datesCleared = Number((await c.query(
          `UPDATE disposal.record_sentence s
              -- The note of who entered them goes with them (migration 0253):
              -- it describes legs that have just stopped meaning what they meant.
              SET trigger_dates = NULL, trigger_date = NULL,
                  trigger_recorded_seqs = '{}'::int[], updated_at = now()
            WHERE s.class_id = $2
              AND NOT disposal.same_trigger_identities($1::uuid, $2::uuid)
              AND s.state NOT IN ${RESENTENCE_EXCLUDED_STATES}
              AND (s.trigger_dates IS NOT NULL OR s.trigger_date IS NOT NULL)`,
          [shadowId, id])).rowCount ?? 0);

        // The scratch copy has done its job. Deleted before the commit, so no
        // reader ever sees it and nothing can be sentenced under it.
        await c.query(`DELETE FROM disposal.class WHERE id = $1`, [shadowId]);
      }

      /* The correction and the recomputation are one transaction. See above.
       * Through `syncAndRecompute` rather than a bare recompute because this
       * editor can also switch a class OFF (`isActive`), and switching off the
       * last active class of an authority unloads it — which changes the answer
       * for every sentence under it, not just for this class. The delete path
       * had that reasoning and this one did not, which is precisely how the two
       * edit paths come to leave the register in two different states. */
      const recomputed = (await this.syncAndRecompute(c, id)).recomputed;

      /* WHAT HAPPENS NEXT, SAID OUT LOUD.
       *
       * A records officer who has just changed a retention period is owed two
       * facts: how many records it applies to, and that none of them has been
       * destroyed by it. A destruction takes a proposed run, a second person
       * authorising it and an execution — none of which happened here. */
      const affected = Number((await c.query(
        `SELECT count(*)::int AS n FROM disposal.record_sentence WHERE class_id = $1`, [id])).rows[0].n);
      return {
        id,
        recomputed,
        affectedRecords: affected,
        retentionChange: change?.retentionChange ?? null,
        shortened: change?.requiresConfirmation === true,
        datesCleared,
        message:
          `${targetId ? 'Class saved' : 'Class added'}. `
          + (affected
            ? `${affected.toLocaleString('en-AU')} record(s) are sentenced under it`
              + (recomputed ? `, and ${recomputed.toLocaleString('en-AU')} due date(s) were recomputed straight away — a stale due date is how a record becomes destroyable a year early. ` : '. ')
            : 'No record is sentenced under it yet. ')
          + (change?.requiresConfirmation
            ? 'You confirmed a SHORTER retention: those records become destroyable sooner than they were. '
            : '')
          /* Said out loud for the same reason the load report says it: a records
           * officer who is not told will find records back in "awaiting trigger"
           * with no explanation, and a date somebody typed in is not something to
           * discard quietly even when discarding it is the safe direction. */
          + (datesCleared
            ? `This class no longer runs from the same dates in the same order, so the recorded trigger dates of `
              + `${datesCleared.toLocaleString('en-AU')} record(s) were cleared and those records are awaiting their trigger again, because `
              + `a date recorded against the old trigger would have been read as the new one. `
            : '')
          + 'Nothing is destroyed by this. A record is only ever destroyed on a disposal run that somebody proposed, somebody else authorised, and then executed.',
      };
    });
  }

  /**
   * Retire a class. It is DEACTIVATED rather than deleted whenever anything
   * points at it, because a record sentenced under a class that has gone cannot
   * say what authorised its destruction, and the disposal register's whole job
   * is to be able to say that years later.
   *
   * RETIRING A CLASS CAN UNLOAD ITS AUTHORITY, AND THAT HAS TO REACH THE
   * SENTENCES
   * -----------------------------------------------------------------------------
   * SYNC_LOAD_STATE_SQL puts an authority back to 'not_loaded' once it has no
   * active classes left — which is exactly what retiring the last one does. That
   * is a change to the input of `disposal.sentence_state`, so every sentence
   * under that authority has a new answer, and until this recomputed it nothing
   * went and asked for it: the sentences kept saying 'due'.
   *
   * The two halves of this module then disagreed in the open. The disposal run's
   * candidate query reads `class_load_state` at query time and correctly refused
   * to propose any of them; the authorities screen reads the stored `state` and
   * carried on counting them as due. A records officer looking at "4 records due"
   * and a run list with nothing on it has been given two answers about the one
   * question this module exists to answer, and no way to tell which is true.
   * db/disposalintegrationtest.js drives both from one fixture for that reason.
   *
   * Recomputed in the SAME transaction as the retirement, so there is no window
   * in which the class list is gone and the sentences still say due — the same
   * rule `saveClass` follows for a corrected retention.
   */
  async deleteClass(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const row = (await c.query(
        `SELECT c.class_no, a.number,
                (SELECT count(*)::int FROM disposal.record_sentence s WHERE s.class_id=c.id) AS used,
                (SELECT count(*)::int FROM platform.record_class_map m WHERE m.disposal_class_id=c.id) AS mapped
           FROM disposal.class c JOIN disposal.authority a ON a.id=c.authority_id WHERE c.id=$1`, [id])).rows[0];
      if (!row) return { ok: false, message: 'That class no longer exists.' };
      if (Number(row.used) > 0) {
        await c.query(`UPDATE disposal.class SET is_active=false, updated_at=now() WHERE id=$1`, [id]);
        const { moved: unloaded } = await this.syncAndRecompute(c, id);
        return { ok: true, deactivated: true, message:
          `${row.number} ${row.class_no} is used by ${Number(row.used).toLocaleString('en-AU')} sentenced record(s), so it has been switched off rather than deleted. `
          + `Nothing new will be sentenced under it, and the records that already are can still say what authorised them. `
          + `They are no longer proposable for disposal — a class the council has withdrawn does not authorise a destruction`
          + `${unloaded ? `, and ${row.number} has no class list left, so it is back to NOT LOADED` : ''}.` };
      }
      await c.query(`DELETE FROM disposal.class WHERE id=$1`, [id]);
      await this.syncAndRecompute(c, null);
      return { ok: true, deactivated: false,
        message: Number(row.mapped) > 0
          ? `Deleted. ${row.mapped} classification mapping(s) now have no disposal class, so documents filed under them will not be sentenced until one is chosen.`
          : 'Deleted.' };
    });
  }

  /**
   * Put `class_load_state` back where the classes say it should be, then make the
   * sentences agree with it.
   *
   * `p_class_id` narrows the recompute to the class that just changed, which is
   * the cheap and normal case. When the sync actually MOVED an authority the
   * blast radius is wider than one class — every sentence under that authority
   * has a new answer, including ones on classes that were retired earlier — so
   * the whole-register pass runs instead. That pass writes only the rows whose
   * computed values actually changed (0216), and retiring a class is an
   * administrator's rare deliberate act, not a hot path.
   *
   * Returns whether an authority moved, so the caller can say so in words, and
   * how many sentences the recompute actually rewrote — the honest count, not
   * the number it looked at.
   */
  private async syncAndRecompute(
    client: { query: (sql: string, params?: any[]) => Promise<any> }, classId: string | null,
  ): Promise<{ moved: boolean; recomputed: number }> {
    const moved = ((await client.query(SYNC_LOAD_STATE_SQL)).rowCount ?? 0) > 0;
    if (moved) return { moved, recomputed: Number((await client.query(`SELECT disposal.recompute() AS n`)).rows[0].n) };
    if (classId) {
      return { moved, recomputed: Number((await client.query(`SELECT disposal.recompute($1::uuid) AS n`, [classId])).rows[0].n) };
    }
    return { moved, recomputed: 0 };
  }

  // =========================================================================
  //  The trigger vocabulary
  // =========================================================================
  async listTriggers(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT code, label, description, auto_source AS "autoSource", is_builtin AS "isBuiltin"
         FROM disposal.trigger_kind ORDER BY (auto_source IS NULL), code`);
    return rows.map((r) => ({ ...r, caption: triggerCaption(r.label), automatic: !!r.autoSource }));
  }

  // =========================================================================
  //  What a load did to the register
  // =========================================================================
  /**
   * Record that an authority's class list has been loaded, and from what.
   *
   * `partial` when the file had rows the loader refused, `loaded` when every row
   * was decided. That distinction is the whole point: a class list that failed
   * validation must not leave the authority looking loaded, because 'loaded' is
   * what unblocks disposal — and a council whose FA450 came in with forty
   * unreadable rows would otherwise be authorising destructions against a class
   * list with holes in it.
   *
   * Runs on the caller's client so a loader can call it inside its own batch
   * transaction: if the load rolls back, so does this.
   */
  async markLoaded(
    client: { query: (sql: string, params?: any[]) => Promise<any> },
    authorityIds: string[], opts: { failed: number; source: string; userId: string | null },
  ): Promise<void> {
    if (!authorityIds.length) return;
    const state = opts.failed > 0 ? 'partial' : 'loaded';
    await client.query(
      `UPDATE disposal.authority
          SET class_load_state = $2, class_source = $3, classes_loaded_at = now(), classes_loaded_by = $4, updated_at = now()
        WHERE id = ANY($1::uuid[])`,
      [authorityIds, state, opts.source, opts.userId]);
    await client.query(SYNC_LOAD_STATE_SQL);
  }

  // =========================================================================
  //  The screen's one call
  // =========================================================================
  /**
   * WHAT CAN ACTUALLY BE DISPOSED OF TODAY — from the query that decides it.
   *
   * ===================== THE NUMBER THAT WAS NOT THE NUMBER ==================
   *
   * `position` has always reported "Due for disposal" as
   * `count(record_sentence.state = 'due')`. That is the SENTENCING half's own
   * count and it is a true answer to a real question: how many sentences have
   * run their retention period. It is not an answer to the question the screen
   * appears to be answering, because the state machine knows nothing about:
   *
   *   • a hold — a GIPA application, litigation, an investigation, an audit;
   *   • a record in the custody of an EDRMS, which holds its own disposal;
   *   • a class the council has since switched off underneath the sentence;
   *   • an authority that has been superseded and authorises nothing;
   *   • a record with no description, which could not be evidenced afterwards;
   *   • safety rule 1's outcome review (migration 0232).
   *
   * So a council with a GIPA hold over forty records was told "40 due for
   * disposal" on the authorities screen while the due list offered none of them,
   * with nothing anywhere connecting the two. A records officer reading that
   * concludes the due list is broken, or worse, that forty records are about to
   * be destroyed under a hold.
   *
   * ======================= WHY THIS IS THE SHARED QUERY ======================
   *
   * The fix is emphatically NOT a second count with the exclusions written out
   * again here. disposal-run.sql.ts exists precisely because two places that
   * independently decide "may this be destroyed" is how a run destroys what a
   * screen called safe. So this embeds `candidateSql` — the same string the due
   * list and the execution embed — and simply groups it. A third opinion cannot
   * exist, because there is no third piece of SQL.
   *
   * The register's own number is KEPT beside it. It is what
   * db/disposalintegrationtest.js pins to the state machine as half of its seam
   * test, and it is the honest answer to "what has the register sentenced as
   * due" — which is a different and also useful question from "what can I act
   * on". Two numbers, both named.
   */
  private async livePosition(council: string) {
    /* GROUPED BY base_category AND held SEPARATELY, never by the collapsed
     * `category` — and this is the same point disposal-run.sql.ts's own header
     * makes about the run: "base_category is computed WITHOUT looking at the
     * hold, and `held` is a separate column… collapsing the two into one
     * category would lose exactly the fact the person authorising needs."
     *
     * It loses it here too, and visibly. A GIPA hold placed over a whole
     * register makes EVERY record in it `category = 'held'`, including the one
     * in EDRMS custody and the one safety rule 1 is holding — so a summary built
     * on `category` would tell a records officer "14 held" and nothing else, and
     * the day the hold is released two of those records still would not be
     * disposable and nothing would have said why.
     *
     * `ended` — the retention period has actually run out — is counted beside
     * each reason rather than used to filter it. Both numbers are needed and
     * neither is the other: a hold covering three thousand records that are
     * nowhere near due is not three thousand records "held back from disposal",
     * and safety rule 1's outcome review holds a file whose trigger date has
     * deliberately NOT been recorded, so it has no due date at all and would
     * vanish from a summary that only counted overdue ones.
     */
    const rows = await this.tenant.query<{ base_category: string; held: boolean; n: number; ended: number }>(council,
      `SELECT x.base_category, x.held, count(*)::int AS n,
              count(*) FILTER (WHERE x.due_on IS NOT NULL AND x.due_on <= current_date)::int AS ended
         FROM (${candidateSql(`s.state <> 'disposed'`, '$1')}) x
        GROUP BY 1, 2`,
      [DEFAULT_HORIZON]);

    /** The collapsed view, which is what the due list's chips show — so the two
     *  screens can be compared row for row. */
    const counts: Record<string, number> = {};
    /** By REASON: the hold where there is one, otherwise the base category. */
    const byReason: Record<string, { count: number; ended: number }> = {};
    const add = (k: string, n: number, ended: number) => {
      byReason[k] = { count: (byReason[k]?.count ?? 0) + n, ended: (byReason[k]?.ended ?? 0) + ended };
    };
    for (const r of rows) {
      const collapsed = r.held ? 'held' : r.base_category;
      counts[collapsed] = (counts[collapsed] ?? 0) + Number(r.n);
      /* A record excluded for its OWN reason is reported under that reason even
       * when a hold also covers it: "not ours to dispose of" does not stop being
       * true when the hold is released, and it is the one a records officer has
       * to do something different about. A record that would otherwise be due
       * and is held is reported as held, which is the whole of its answer. */
      add(r.base_category === 'due' && r.held ? 'held' : r.base_category, Number(r.n), Number(r.ended));
    }

    const frozen = FROZEN_CATEGORIES
      .filter((c) => Number(byReason[c]?.count ?? 0) > 0)
      .map((c) => ({
        category: c,
        count: byReason[c].count,
        /** Of those, how many have actually reached the end of their retention
         *  period — the ones a council would otherwise be disposing of today. */
        ended: byReason[c].ended,
        label: CATEGORY_LABEL[c] ?? c,
        reason: CATEGORY_REASON[c] ?? '',
      }));

    return {
      counts, frozen,
      dueNow: Number(counts.due ?? 0),
      heldNow: Number(counts.held ?? 0),
    };
  }

  /**
   * Everything Administration → Disposal Authorities draws, in one round trip:
   * the authorities, what is blocking disposal and in words, where the council's
   * records are up to, and the two vocabularies the drawers need.
   */
  async position(council: string) {
    const authorities = await this.listAuthorities(council);

    const sentence = (await this.tenant.query<any>(council,
      `SELECT count(*)::int                                                       AS total,
              count(*) FILTER (WHERE state = 'awaiting_trigger')::int              AS "awaitingTrigger",
              count(*) FILTER (WHERE state = 'sentenced')::int                     AS sentenced,
              count(*) FILTER (WHERE state = 'due')::int                           AS due,
              count(*) FILTER (WHERE state = 'on_hold')::int                       AS "onHold",
              count(*) FILTER (WHERE state = 'retained_permanently')::int          AS "retainedPermanently",
              count(*) FILTER (WHERE state = 'disposed')::int                      AS disposed,
              count(*) FILTER (WHERE state = 'unsentenced')::int                   AS unsentenced
         FROM disposal.record_sentence`))[0];

    // Documents described but not sentenced, split into the two reasons — they
    // need different things done about them and lumping them together tells a
    // records officer nothing.
    const described = Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM platform.record_metadata`))[0].n);
    const unsentenced = Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM platform.record_metadata m
         LEFT JOIN disposal.record_sentence s
                ON s.blob_table=m.blob_table AND s.blob_column=m.blob_column AND s.row_id=m.row_id
        WHERE s.row_id IS NULL`))[0].n);
    const mappingsWithoutClass = Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM platform.record_class_map
        WHERE is_active AND disposal_class_id IS NULL`))[0].n);

    const reviewDue = Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM disposal.record_sentence s JOIN disposal.class c ON c.id = s.class_id
        WHERE c.requires_review AND s.state NOT IN ('disposed','transferred','approved')`))[0].n);

    // The blockers, as sentences. A screen that says "not loaded" and stops has
    // told a records officer what the column contains, not what to do.
    const blockers: Array<{ authority: string; reason: string }> = [];
    for (const a of authorities) {
      if (a.status === 'in_force' && a.classLoadState === 'not_loaded') {
        blockers.push({ authority: a.number, reason:
          `${a.number} is in force but its class list has never been loaded, so LGERP does not know a single retention period under it. `
          + `Nothing can fall due and no record can be disposed of until you load the classes from the published authority. `
          + `This is deliberate: a retention period that is one year short is an unlawful destruction that nothing can undo.` });
      }
      // A half-loaded class list blocks disposal too, and it is the blocker most
      // likely to be missed: the authority reads as having classes, and the
      // screen said nothing. The loader already tells the operator this at load
      // time — but nobody reads a load summary a fortnight later, and the run
      // half has always refused a 'partial' authority, so this screen was the
      // only place saying disposal was fine when it was not.
      if (a.status === 'in_force' && a.classLoadState === 'partial') {
        blockers.push({ authority: a.number, reason:
          `${a.number} is only PARTIALLY loaded: rows of the class list were refused, so LGERP holds a class list with holes in it. `
          + `Nothing can be disposed of under it until the refused rows are corrected and the file loaded again — `
          + `a council authorising destructions against a half-loaded legal instrument is the failure this state exists to prevent. `
          + `Administration → Data Migration shows which rows were refused and why.` });
      }
      if (a.status === 'superseded' && Number(a.sentencedRecords) > 0) {
        blockers.push({ authority: a.number, reason:
          `${Number(a.sentencedRecords).toLocaleString('en-AU')} record(s) are still sentenced under ${a.number}, which was superseded`
          + `${a.supersededBy ? ` by ${a.supersededBy}` : ''}. A superseded authority can no longer authorise a destruction, so none of those records can be disposed of. `
          + `Load the mapping table and resentence them.` });
      }
    }

    /* WHAT CAN ACTUALLY BE DONE, from the query that decides it. See
     * `livePosition`. `sentence.due` above stays exactly what it always was. */
    const live = await this.livePosition(council);

    return {
      authorities,
      blockers,
      disposalBlocked: blockers.length > 0,
      counts: {
        ...sentence, described, unsentenced, mappingsWithoutClass, reviewDue,
        /* THE NUMBER THAT MATCHES THE BUTTON. `due` above is the state machine's
         * own count and answers "how many sentences have run their period";
         * `dueNow` answers "how many can be put into a disposal run today", and
         * where a hold, an EDRMS custody or an outcome review is in the way the
         * two differ by design. Both are reported, and the screen shows this one
         * with what is frozen beside it. */
        dueNow: live.dueNow,
        heldNow: live.heldNow,
      },
      /** Every category the shared candidate query produces, with its count —
       *  so the screen can say WHAT is frozen rather than only how much. */
      liveCounts: live.counts,
      /** What is due in the register but not offerable today, in the order a
       *  records officer wants to read it. Empty when the two numbers agree. */
      frozen: live.frozen,
      categoryLabels: CATEGORY_LABEL,
      categoryReasons: CATEGORY_REASON,
      actions: DISPOSAL_ACTIONS,
      states: SENTENCE_STATES,
      // What each class-list state means and whether it blocks — so the screen
      // explains 'partial' with the same words the API refuses it with.
      loadStates: CLASS_LOAD_STATES,
      triggers: await this.listTriggers(council),
    };
  }
}

/* ---------------------------------------------------------------------------
 * THE TRIGGER SET A CALLER SENT, IN THE SHAPE THE TABLE HOLDS.
 *
 * Tolerant of what a screen sends and strict about what reaches the database:
 * the sequence is renumbered 1..n so it can never have a gap (a gap would leave
 * a leg's date unreadable, because a sentence's dates are indexed BY seq), the
 * periods are whole non-negative numbers, and a leg with a date NAME is
 * UserDefined whatever the caller called it.
 *
 * A leg with no period at all is kept as zero rather than dropped: zero is a
 * real instruction in these authorities — FA367-01.06 destroys AT the Disposal
 * Date — and dropping the leg would remove a trigger the record must wait for.
 * ------------------------------------------------------------------------- */
type TriggerWrite = { seq: number; years: number; months: number; field: string; name: string | null; action: string };

function normaliseTriggerInput(raw: any, classAction?: string | null): TriggerWrite[] {
  if (!Array.isArray(raw)) return [];
  const whole = (v: any) => Math.max(0, Math.trunc(Number(v) || 0));
  const fallbackAction = classAction === 'required_as_state_archive' ? 'state_archive' : 'destroy';
  return raw
    .filter((t) => t && (t.field || t.trigger_field || t.triggerCode || t.name || t.userDateName))
    .map((t, i) => {
      const name = String(t.name ?? t.userDateName ?? '').trim() || null;
      const field = String(t.field ?? t.trigger_field ?? t.triggerCode ?? '').trim() || (name ? 'UserDefined' : '');
      return {
        seq: i + 1,
        years: whole(t.years),
        months: whole(t.months),
        field,
        // The schema requires a date name for 'UserDefined' and nothing else has
        // one — the name of a system field IS the field.
        name: field === 'UserDefined' ? name : null,
        action: t.action === 'state_archive' ? 'state_archive' : t.action === 'destroy' ? 'destroy' : fallbackAction,
      };
    });
}

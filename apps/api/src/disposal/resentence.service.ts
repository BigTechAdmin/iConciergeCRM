import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CLASS_MAP_CHANGE_SQL, CONFIRM_CHANGES, RESENTENCE_EXCLUDED_STATES, SAFE_CHANGES,
         classRef, resentenceSetSql, retentionChangeExpr } from './disposal.sql';
import { retentionPhrase, triggerLines } from './disposal.vocabulary';

/* =============================================================================
 * RESENTENCING — MOVING A CORPUS OFF A SUPERSEDED AUTHORITY.
 *
 * NSW State Archives supersede authorities, and a superseded authority CAN NO
 * LONGER AUTHORISE A DESTRUCTION. FA450, approved on 14 February 2025, replaced
 * the general authority for local government records; every council that had
 * sentenced records under its predecessor had to move them. That happens again
 * every time an authority is reissued, which makes resentencing a corpus from
 * one authority to another a live operation rather than a feature for later.
 *
 * ========================= THE RULE, IN ONE LINE ===========================
 *
 *      A RESENTENCE MUST NEVER SHORTEN A RETENTION SILENTLY.
 *
 * Retention periods change in BOTH directions when an authority is replaced.
 * Applying
 * the mapping table wholesale is a single click that can make four years of a
 * council's records destroyable — and the difference between
 *
 *      "the current authority says seven years"
 * and  "we just made four years of records destroyable by running an upgrade"
 *
 * is only visible if somebody is shown it. So:
 *
 *   LONGER          applied without comment. Keeping a record longer than the
 *                   old authority required is never the harmful direction.
 *   SAME            applied without comment.
 *   SHORTER         reported, and applied ONLY on an explicit confirmation that
 *                   names the number of records and the classes involved.
 *   NOT COMPARABLE  treated exactly like shorter. "Until administrative use
 *                   ceases" against "7 years after action completed" cannot be
 *                   ordered arithmetically, and a system that guesses at that
 *                   ordering will sometimes guess shorter.
 *   NO SUCCESSOR    reported and LEFT ALONE. Never guessed at. A class the
 *                   mapping tables do not carry forward is a question for a
 *                   records manager and State Archives, not for a heuristic.
 *   NOT LOADED      the successor class is named by the mapping but is not in
 *                   the register — usually because the new authority's classes
 *                   have not been loaded yet. Reported, left alone.
 *
 * ========================== WHAT THE PREVIEW IS FOR ========================
 *
 * The preview is the screen a records manager actually uses to plan the
 * transition: how many records move, how many get longer, how many shorter, how
 * many have nowhere to go. It writes nothing to any record. (It does refresh
 * `disposal.class_map.retention_change`, which is a comparison of two classes
 * and not a statement about anybody's records — that column is documented in
 * 0215 as NULL until both classes are resolved, and this is what resolves it.)
 * ===========================================================================*/

@Injectable()
export class ResentenceService {
  private readonly log = new Logger('Resentence');

  constructor(private readonly tenant: TenantService) {}

  /** Recompute every mapped pair's retention_change. Cheap, idempotent, and run
   *  before any preview so a class loaded since the mapping was imported is
   *  taken into account. */
  async refreshChanges(council: string): Promise<number> {
    const rows = await this.tenant.query<{ n: number }>(council, `${CLASS_MAP_CHANGE_SQL} RETURNING 1 AS n`);
    return rows.length;
  }

  /* ===========================================================================
   * THE SAME RULE, FOR A CHANGE THAT IS NOT AN AUTHORITY REPLACEMENT.
   *
   * A council changing what a RECORD TYPE is mapped to moves a corpus from one
   * class to another exactly as a resentence does — "Illegal Dumping was
   * sentenced under the service-request default and will now be 450.28.03" — and
   * it can shorten a retention in precisely the same way. So it is answered
   * here, by the same comparison, rather than by a second opinion living in the
   * mapping service. If the rule about what may move without asking ever
   * changes, it changes once.
   *
   * Reads only. It compares two CLASSES and says which way the retention moved;
   * how many records that touches, and whether to go ahead, belong to the caller.
   * ======================================================================== */
  async compareToClass(council: string, toClassId: string | null, fromClassIds: Array<string | null>) {
    const ids = [...new Set(fromClassIds.filter(Boolean).map(String))];
    if (!toClassId) return [] as any[];
    const rows = await this.tenant.query<any>(council, pairSql('fc.id = ANY($1::uuid[])'), [ids, toClassId]);
    return rows.map(decidePair);
  }

  /* ===========================================================================
   * THE SAME COMPARISON, ON A CALLER'S TRANSACTION.
   *
   * A THIRD thing now moves a retention: a records officer EDITING a class.
   * Correcting FA450-12.01 from twelve years to seven does to the records under
   * it precisely what a resentence onto a shorter class does — it makes them
   * destroyable sooner — so it must be refused for the same reasons, by the same
   * arithmetic, and be capable of the same explicit confirmation.
   *
   * It cannot go through `compareToClass` because the two things being compared
   * are the class BEFORE the edit and the class AFTER it, and only one of those
   * exists at a time. The editor therefore keeps the old version alongside the
   * new one inside its own transaction and asks this — which runs the SAME
   * expression, on the caller's client so it can see uncommitted rows, and
   * reaches its verdict from the SAME two lists. There is one opinion in this
   * product about whether a change shortens a retention.
   * ======================================================================== */
  async comparePairOn(
    client: { query: (sql: string, params?: any[]) => Promise<any> },
    fromClassId: string, toClassId: string,
  ) {
    const r = await client.query(pairSql('fc.id = $1::uuid'), [fromClassId, toClassId]);
    return r.rows.length ? decidePair(r.rows[0]) : null;
  }

  /** The loaded mapping table, for the screen. */
  async listClassMap(council: string, opts: { fromAuthority?: string | null; limit?: number } = {}) {
    const limit = Math.min(Math.max(Number(opts.limit ?? 5000) || 5000, 1), 20000);
    return this.tenant.query<any>(council,
      `SELECT cm.id, cm.from_authority AS "fromAuthority", cm.from_class_no AS "fromClassNo",
              cm.to_authority AS "toAuthority", cm.to_class_no AS "toClassNo",
              cm.note, cm.retention_change AS "retentionChange",
              fc.description AS "fromDescription", tc.description AS "toDescription",
              fc.retention_years AS "fromYears", tc.retention_years AS "toYears",
              (fc.id IS NOT NULL) AS "fromLoaded", (tc.id IS NOT NULL) AS "toLoaded"
         FROM disposal.class_map cm
         LEFT JOIN disposal.authority fa ON upper(fa.number)=upper(cm.from_authority)
         LEFT JOIN disposal.class fc ON fc.authority_id=fa.id AND upper(fc.class_no)=upper(cm.from_class_no) AND fc.is_active
         LEFT JOIN disposal.authority ta ON upper(ta.number)=upper(cm.to_authority)
         LEFT JOIN disposal.class tc ON tc.authority_id=ta.id AND upper(tc.class_no)=upper(cm.to_class_no) AND tc.is_active
        WHERE ($1::text IS NULL OR upper(cm.from_authority)=upper($1))
        ORDER BY cm.from_authority, cm.from_class_no
        LIMIT $2`, [opts.fromAuthority || null, limit]);
  }

  /**
   * WHAT WOULD HAPPEN, before anything happens.
   *
   * Grouped by the class records are currently sentenced under, because that is
   * the unit a records manager reasons about and the unit the confirmation is
   * given for — "yes, I accept that 12.3.1 goes from 7 years to 5" is a
   * decision about a class, not about 4,812 individual documents.
   */
  async preview(council: string, fromAuthority: string) {
    const from = String(fromAuthority ?? '').trim();
    if (!from) throw new BadRequestException('Which authority are you resentencing from?');
    await this.refreshChanges(council);

    const groups = await this.tenant.query<any>(council,
      `SELECT fc.id            AS "fromClassId",
              fc.class_no      AS "fromClassNo",
              fc.description   AS "fromDescription",
              fc.retention_years AS "fromYears",
              fc.requires_review AS "fromReview",
              fc.disposal_action AS "fromAction",
              fc.trigger_code  AS "fromTrigger",
              -- BOTH RULES, IN FULL. A preview that showed "7 years" against
              -- "25 years" would be comparing one leg of each class, and the
              -- classes with two legs are the child and patient ones. The
              -- verdict is computed leg by leg in SQL (disposal.sql.ts); these
              -- are what a records manager reads to check it.
              disposal.class_trigger_json(fc.id) AS "fromTriggers",
              fc.use_earliest  AS "fromUseEarliest",
              disposal.class_trigger_json(tc.id) AS "toTriggers",
              tc.use_earliest  AS "toUseEarliest",
              cm.id            AS "mapId",
              cm.to_class_no   AS "toClassNo",
              cm.to_authority  AS "toAuthority",
              cm.retention_change AS "retentionChange",
              tc.id            AS "toClassId",
              tc.description   AS "toDescription",
              tc.retention_years AS "toYears",
              tc.requires_review AS "toReview",
              tc.disposal_action AS "toAction",
              tc.trigger_code  AS "toTrigger",
              ta.id            AS "toAuthorityId",
              count(s.*)::int  AS records
         FROM disposal.record_sentence s
         JOIN disposal.class     fc ON fc.id = s.class_id
         JOIN disposal.authority fa ON fa.id = fc.authority_id AND upper(fa.number) = upper($1)
         LEFT JOIN disposal.class_map cm ON upper(cm.from_authority) = upper(fa.number)
                                        AND upper(cm.from_class_no)  = upper(fc.class_no)
         LEFT JOIN disposal.authority ta ON upper(ta.number) = upper(cm.to_authority)
         LEFT JOIN disposal.class     tc ON tc.authority_id = ta.id
                                        AND upper(tc.class_no) = upper(cm.to_class_no) AND tc.is_active
        -- A record already destroyed or transferred is not resentenced. It is
        -- not here any more; what authorised its disposal is in the register and
        -- must not be rewritten by a later mapping.
        WHERE s.state NOT IN ('disposed','transferred')
        GROUP BY fc.id, fc.class_no, fc.description, fc.retention_years, fc.requires_review, fc.disposal_action, fc.trigger_code,
                 cm.id, cm.to_class_no, cm.to_authority, cm.retention_change,
                 tc.id, tc.description, tc.retention_years, tc.requires_review, tc.disposal_action, tc.trigger_code, ta.id
        ORDER BY fc.class_no`, [from]);

    const decided = groups.map((g) => ({
      ...g,
      // The two rules as sentences, from the one phrase builder every screen
      // uses. A records manager confirming a shortening is confirming these.
      fromPhrase: retentionPhrase({
        disposalAction: g.fromAction, requiresReview: g.fromReview, retentionYears: g.fromYears,
        triggers: g.fromTriggers, useEarliest: g.fromUseEarliest,
      }),
      toPhrase: g.toClassId ? retentionPhrase({
        disposalAction: g.toAction, requiresReview: g.toReview, retentionYears: g.toYears,
        triggers: g.toTriggers, useEarliest: g.toUseEarliest,
      }) : null,
      fromLegs: triggerLines({ triggers: g.fromTriggers }),
      toLegs: triggerLines({ triggers: g.toTriggers }),
      ...verdict(g),
    }));
    const sum = (pred: (g: any) => boolean) => decided.filter(pred).reduce((n, g) => n + Number(g.records), 0);

    return {
      fromAuthority: from,
      groups: decided,
      totals: {
        classes: decided.length,
        records: sum(() => true),
        applyNow: sum((g) => g.outcome === 'apply'),
        longer: sum((g) => g.retentionChange === 'longer'),
        same: sum((g) => g.retentionChange === 'same'),
        shorter: sum((g) => g.retentionChange === 'shorter'),
        notComparable: sum((g) => g.retentionChange === 'not_comparable'),
        noSuccessor: sum((g) => g.outcome === 'no_successor'),
        successorNotLoaded: sum((g) => g.outcome === 'successor_not_loaded'),
        needsConfirmation: sum((g) => g.outcome === 'confirm'),
      },
    };
  }

  /**
   * Apply the mapping.
   *
   * `confirmShorter` is the whole control. Without it, only 'same' and 'longer'
   * move; with it, the shortenings and the incomparable pairs move too — and the
   * response says exactly how many did either way, so what happened is on the
   * record rather than in somebody's memory of which checkbox they ticked.
   *
   * `previous_class_id` and `resentenced_at` leave the trail: the question
   * "what was this sentenced under before, and when did that change" has an
   * answer for every record that moved.
   */
  async resentence(
    council: string, userId: string | null,
    dto: { fromAuthority: string; confirmShorter?: boolean; classIds?: string[] },
  ) {
    const preview = await this.preview(council, dto?.fromAuthority);
    const confirm = dto?.confirmShorter === true;
    const only = Array.isArray(dto?.classIds) && dto.classIds.length ? new Set(dto.classIds) : null;

    const applied: any[] = [];
    const skipped: any[] = [];
    let movedRecords = 0, shortenedRecords = 0;

    await this.tenant.withUser(council, userId, async (c) => {
      /* -------------------------------------------------------------------
       * THIS RESENTENCE MOVES MANUAL SENTENCES TOO, AND SAYS SO OUT LOUD.
       *
       * Migration 0225 keeps a sentence somebody made BY HAND from being
       * overwritten by a re-sentence, because the case it guards is a mapping
       * change: a records officer files one document somewhere else on purpose
       * and the next person to re-map that record type must not silently undo
       * it.
       *
       * Replacing a SUPERSEDED AUTHORITY is the other case entirely. The
       * instrument the manual decision was made under is being retired — the
       * class it names is going away — so leaving those records behind would
       * pin a council to an authority it is trying to retire and leave a
       * handful of records sentenced under a class nothing can act on.
       *
       * The trigger cannot tell the two apart from the row, so this path
       * DECLARES itself. Transaction-local (`SET LOCAL`), so it cannot leak
       * into the next statement on a pooled connection, and set inside the same
       * `withUser` transaction as the UPDATE it licenses.
       * ----------------------------------------------------------------- */
      await c.query(`SET LOCAL disposal.move_manual = 'on'`);
      for (const g of preview.groups as any[]) {
        if (only && !only.has(g.fromClassId)) continue;
        const goes = g.outcome === 'apply' || (g.outcome === 'confirm' && confirm);
        if (!goes) {
          skipped.push({ fromClassNo: g.fromClassNo, toClassNo: g.toClassNo, records: g.records,
                         outcome: g.outcome, retentionChange: g.retentionChange, reason: g.reason });
          continue;
        }
        // The SET clause — and in particular what becomes of the trigger dates
        // when a record changes class — is shared with the type-mapping change,
        // in disposal.sql.ts. See its header: getting that CASE the wrong way
        // round computes a due date out of a date that means something else.
        const r = await c.query(
          `UPDATE disposal.record_sentence s
              SET ${resentenceSetSql('$2', '$3', '$4')}
            WHERE s.class_id = $1
              AND s.state NOT IN ${RESENTENCE_EXCLUDED_STATES}
            RETURNING 1`,
          [g.fromClassId, g.toClassId, g.toAuthorityId, g.toTrigger]);
        const n = r.rowCount ?? 0;
        movedRecords += n;
        if (g.retentionChange === 'shorter' || g.retentionChange === 'not_comparable') shortenedRecords += n;
        applied.push({ fromClassNo: g.fromClassNo, toClassNo: g.toClassNo, records: n,
                       retentionChange: g.retentionChange, triggerChanged: g.toTrigger !== g.fromTrigger });
        // The due dates that follow from the new class. One place, as ever.
        await c.query(`SELECT disposal.recompute($1::uuid)`, [g.toClassId]);
      }
    });

    return {
      fromAuthority: preview.fromAuthority,
      moved: movedRecords,
      shortened: shortenedRecords,
      applied, skipped,
      confirmedShorter: confirm,
      message: buildMessage(movedRecords, shortenedRecords, skipped, confirm),
    };
  }
}

/* ---------------------------------------------------------------------------
 * ONE PAIR OF CLASSES, COMPARED — the query and the verdict, written once.
 *
 * Two callers use it and a third would be a second opinion about what "shorter"
 * means: the record-type mapping change, and the class editor. `$1` is the from-
 * side (an array or a single id, per the predicate) and `$2` the to-side.
 * ------------------------------------------------------------------------- */
const pairSql = (fromPredicate: string) => `
  WITH pair AS (
    SELECT fc.id AS from_id, fc.disposal_action AS from_disposal_action,
           fc.requires_review AS from_requires_review, fc.retention_years AS from_years,
           fc.class_no AS from_class_no, fc.use_earliest AS from_use_earliest,
           disposal.class_trigger_json(fc.id) AS from_triggers,
           fa.number AS from_authority,
           tc.id AS to_id, tc.disposal_action AS to_disposal_action,
           tc.requires_review AS to_requires_review, tc.retention_years AS to_years,
           tc.class_no AS to_class_no, tc.use_earliest AS to_use_earliest,
           disposal.class_trigger_json(tc.id) AS to_triggers,
           ta.number AS to_authority
      FROM disposal.class fc
      JOIN disposal.authority fa ON fa.id = fc.authority_id
      CROSS JOIN disposal.class tc
      JOIN disposal.authority ta ON ta.id = tc.authority_id
     WHERE ${fromPredicate} AND tc.id = $2::uuid
  )
  SELECT p.from_id AS "fromClassId", p.from_class_no AS "fromClassNo", p.from_authority AS "fromAuthority",
         p.from_disposal_action AS "fromAction", p.from_requires_review AS "fromReview",
         p.from_years AS "fromYears", p.from_triggers AS "fromTriggers", p.from_use_earliest AS "fromUseEarliest",
         p.to_id AS "toClassId", p.to_class_no AS "toClassNo", p.to_authority AS "toAuthority",
         p.to_disposal_action AS "toAction", p.to_requires_review AS "toReview",
         p.to_years AS "toYears", p.to_triggers AS "toTriggers", p.to_use_earliest AS "toUseEarliest",
         ${retentionChangeExpr('p.from', 'p.to')} AS "retentionChange"
    FROM pair p`;

/** The verdict for one compared pair, with both rules as sentences. The three
 *  buckets come from SAFE_CHANGES and CONFIRM_CHANGES — a verdict this code does
 *  not recognise is treated as needing confirmation, never as safe. */
function decidePair(g: any) {
  const change = g.retentionChange as string | null;
  const safe = change != null && SAFE_CHANGES.includes(change);
  const confirm = change == null || CONFIRM_CHANGES.includes(change) || !safe;
  return {
    ...g,
    fromPhrase: retentionPhrase({
      disposalAction: g.fromAction, requiresReview: g.fromReview, retentionYears: g.fromYears,
      triggers: g.fromTriggers, useEarliest: g.fromUseEarliest,
    }),
    toPhrase: retentionPhrase({
      disposalAction: g.toAction, requiresReview: g.toReview, retentionYears: g.toYears,
      triggers: g.toTriggers, useEarliest: g.toUseEarliest,
    }),
    fromLegs: triggerLines({ triggers: g.fromTriggers }),
    toLegs: triggerLines({ triggers: g.toTriggers }),
    requiresConfirmation: confirm,
    reason: changeReason(change, g),
  };
}

/* ---------------------------------------------------------------------------
 * The verdict for one class group — what will happen to it and why, in words a
 * records manager can act on. Separate from the SQL that computed
 * `retention_change` because this is about the RECORDS and that is about the two
 * classes.
 * ------------------------------------------------------------------------- */
function verdict(g: any): { outcome: string; reason: string } {
  if (!g.mapId) {
    return { outcome: 'no_successor', reason:
      `The mapping tables carry no entry for ${g.fromClassNo}, so LGERP does not know what replaces it. `
      + `Left alone — a successor is not something to guess at.` };
  }
  if (!g.toClassNo || !String(g.toClassNo).trim()) {
    return { outcome: 'no_successor', reason:
      `The published mapping says ${g.fromClassNo} has no successor class. Left alone; this is a question for your records manager.` };
  }
  if (!g.toClassId) {
    return { outcome: 'successor_not_loaded', reason:
      `${g.toAuthority} ${g.toClassNo} is not in the register — load that authority's classes and preview again. `
      + `Nothing is moved onto a class LGERP has never seen.` };
  }
  if (SAFE_CHANGES.includes(g.retentionChange)) {
    return { outcome: 'apply', reason: g.retentionChange === 'longer'
      ? `${g.toClassNo} keeps these records longer than ${g.fromClassNo} did. Applied without asking — keeping a record longer is never the harmful direction.`
      : `${g.toClassNo} keeps these records for the same period. Applied.` };
  }
  if (CONFIRM_CHANGES.includes(g.retentionChange)) {
    return { outcome: 'confirm', reason: g.retentionChange === 'shorter'
      ? `${g.toClassNo} keeps these records for a SHORTER period than ${g.fromClassNo} did`
        + `${g.fromYears != null && g.toYears != null ? ` (${g.fromYears} years down to ${g.toYears})` : ''}. `
        + `${Number(g.records).toLocaleString('en-AU')} record(s) become destroyable sooner, so this is not applied until you confirm it.`
      : `${g.fromClassNo} and ${g.toClassNo} cannot be compared arithmetically — one is decided by review and the other is a number of years, `
        + `so LGERP cannot prove this is not a shortening. Treated as one: it is not applied until you confirm it.` };
  }
  return { outcome: 'successor_not_loaded', reason:
    `The two classes have not been compared yet, which normally means one of them is not loaded. Left alone.` };
}

/**
 * The verdict for ONE pair of classes, in words, for a change that is not an
 * authority replacement — a record type being pointed somewhere else.
 *
 * Separate from `verdict()` above because that one also answers "the mapping
 * tables name no successor", which has no meaning here: a council changing a
 * mapping has already named the successor. Everything the two DO share — which
 * verdicts may be applied without asking — comes from SAFE_CHANGES and
 * CONFIRM_CHANGES, not from either of these functions.
 */
function changeReason(change: string | null, g: any): string {
  const from = classRef(g.fromAuthority, g.fromClassNo);
  const to = classRef(g.toAuthority, g.toClassNo);
  if (change === 'same') return `${to} keeps these records for the same period as ${from}. Nothing about how long they are kept changes.`;
  if (change === 'longer') return `${to} keeps these records LONGER than ${from} did. Applied without asking — keeping a record longer is never the harmful direction.`;
  if (change === 'shorter') {
    return `${to} keeps these records for a SHORTER period than ${from} did`
      + `${g.fromYears != null && g.toYears != null ? ` (${g.fromYears} years down to ${g.toYears})` : ''}. `
      + `They become destroyable sooner, so this is not applied until you confirm it.`;
  }
  if (change === 'not_comparable') {
    return `${from} and ${to} cannot be compared arithmetically — one is decided by review or runs from a different date — `
      + `so LGERP cannot prove this is not a shortening. Treated as one: it is not applied until you confirm it.`;
  }
  return `LGERP could not compare ${from} with ${to}, usually because one of the two authorities has no classes loaded. `
    + `Treated as a possible shortening and not applied until you confirm it.`;
}

function buildMessage(moved: number, shortened: number, skipped: any[], confirm: boolean): string {
  const held = skipped.filter((s) => s.outcome === 'confirm').reduce((n, s) => n + Number(s.records), 0);
  const orphan = skipped.filter((s) => s.outcome === 'no_successor').reduce((n, s) => n + Number(s.records), 0);
  const parts = [`${moved.toLocaleString('en-AU')} record(s) resentenced`];
  if (shortened) parts.push(`${shortened.toLocaleString('en-AU')} of them onto a SHORTER retention, which you confirmed`);
  if (held) parts.push(`${held.toLocaleString('en-AU')} left alone because the new class would keep them for less time (or cannot be compared) and that was not confirmed`);
  if (orphan) parts.push(`${orphan.toLocaleString('en-AU')} left alone because the mapping names no successor`);
  if (!confirm && held) parts.push('re-run with the confirmation to move those as well');
  return parts.join('; ') + '.';
}

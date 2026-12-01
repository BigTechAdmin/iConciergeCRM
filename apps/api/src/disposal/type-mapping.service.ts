import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ResentenceService } from './resentence.service';
import { RESENTENCE_EXCLUDED_STATES, classRef, resentenceSetSql } from './disposal.sql';
import { retentionPhrase, triggerLines } from './disposal.vocabulary';
import { TYPE_REGISTERS, typeRegister } from './type-registry';
import { normaliseRegister, registerLabel } from '../records/record-registers';

/* =============================================================================
 * MAPPING A RECORD TYPE TO A CLASSIFICATION AND A SCHEDULE.
 *
 * ========================= THE DECISION THIS SERVES ========================
 *
 * Nobody classifies documents one at a time. A council decides ONCE that a kind
 * of record belongs somewhere —
 *
 *      "a Development Application files at 450.12.01 and is sentenced under
 *       FA450-12.01";   "an Illegal Dumping request is 450.28.03"
 *
 * — and then every DA and every dumping report inherits it for ever, with nobody
 * choosing anything. That single decision is also exactly what a council with
 * Content Manager fills in to say which CM record type to capture into, which is
 * why `edrms_record_type` and `edrms_container` are saved on the same row: one
 * screen answers both, and a council that later buys an EDRMS has already done
 * the work.
 *
 * ==================== THE THREE FIELDS, AND THEIR ORDER =====================
 *
 *   CLASSIFICATION   what a person chooses — a place in the business
 *                    classification scheme, by number and name.
 *   SCHEDULE CLASS   what FOLLOWS from it. Derived from the classification and
 *                    shown read-only with the reason, and settable directly only
 *                    for a council that sentences without a scheme.
 *   EDRMS            what the council's existing EDRMS calls this kind of
 *                    record. Free text, because it is that system's vocabulary
 *                    and not ours to validate.
 *
 * ===================== WHAT IS REFUSED, AND WHY =============================
 *
 *   A HEADING. 429 of the 1,472 loaded classifications resolve to a class that
 *   is a HEADING — a function or an activity in the authority's tree, carrying
 *   no period and authorising nothing. Choosing one looks like finishing the
 *   work and sentences nothing, so it is refused here, at the point somebody
 *   would choose it, rather than discovered later as a count of unsentenced
 *   documents.
 *
 *   A CLASSIFICATION WITH NO SCHEDULE CLASS. Four of the 1,472 name a schedule
 *   class the published export does not contain. They are a real fact about the
 *   instrument, they are reported by number by the authority loader — and they
 *   cannot sentence anything, so they cannot be mapped to.
 *
 *   A SILENT SHORTENING. Changing a mapping moves a corpus from one class to
 *   another exactly as replacing a superseded authority does, and it can shorten
 *   a retention in exactly the same way. The comparison is
 *   ResentenceService.compareToClass — the SAME rule, not a second opinion — and
 *   a change that shortens (or that cannot be proved not to) is reported and
 *   refused until it is confirmed.
 *
 * ================= HOW IT REACHES A DOCUMENT ================================
 *
 * `disposal.class_for_record` (migration 0222) is the one function that says
 * what a stored file is sentenced under: this mapping first, then the register's
 * classification map, then nothing — and "nothing" is COUNTED, never guessed.
 * The bulk sentencing pass and the capture path both call it; neither of them
 * has a second opinion about the precedence.
 * ===========================================================================*/

/** Everything a screen needs to draw one class as a sentence rather than a code. */
const CLASS_COLUMNS = `
        c.id              AS "classId",
        c.class_no        AS "classNo",
        c.title           AS "className",
        c.description     AS "classDescription",
        c.disposal_action AS "disposalAction",
        c.requires_review AS "requiresReview",
        c.retention_years AS "retentionYears",
        c.use_earliest    AS "useEarliest",
        c.is_heading      AS "isHeading",
        c.is_active       AS "classActive",
        disposal.class_trigger_json(c.id) AS "triggers",
        a.number          AS "authority",
        a.status          AS "authorityStatus",
        a.class_load_state AS "authorityLoadState"`;

/**
 * The same, without the authority's scope note.
 *
 * A type-ahead returns sixty rows on every keystroke and a published class's
 * `description` is several hundred words of legal text — the FA450-12.01 note
 * alone is 600 characters. Sending them all is a search box that gets slower the
 * more of the scheme a council has loaded, on a council PC over a council LAN,
 * for text nothing on the picker draws. The scope note is still available: it is
 * on the mapping once one is chosen, and on the Disposal Authorities screen.
 */
const CLASS_COLUMNS_BRIEF = CLASS_COLUMNS.replace(/^.*c\.description.*$\n/m, '');

/* =============================================================================
 * THE ORDER THE PICKER GETS ITS ROWS IN — written ONCE and used twice.
 *
 * The classification query orders inside the `picked` CTE (so the LIMIT keeps
 * the right rows) and again in the outer SELECT (so what comes back is in that
 * order). Two hand-written copies of a six-key ordering is two copies that drift
 * — and the one that drifts is the outer one, which is the one anybody looking
 * at the screen would see, so the bug would present as "the LIMIT is dropping
 * good rows" and be looked for in entirely the wrong place. The two call sites
 * name different expressions for the same six things, which is why this takes
 * them as arguments rather than being a constant string.
 *
 * ---- THE KEYS, IN ORDER, AND WHY EACH ONE IS WHERE IT IS -------------------
 *
 *  1. A NUMBER TYPED IS A NUMBER WANTED. Somebody who typed '450.12' or
 *     'FA450-12.04' has the instrument open in front of them and is not asking
 *     to be ranked. This sits ABOVE the affinity so that reading a class number
 *     off a file cover always lands on that class, whichever authority it is in.
 *
 *  2. THE AFFINITY BAND (migration 0229). 0 likely, 1 neutral, 2 unlikely. This
 *     is the key that fixes the case this whole design exists for: "Abandoned
 *     Vehicles" on a service request type used to answer with twelve GA 28 FLEET
 *     MANAGEMENT classes — the council's own utes — because GA 28 has 1,016
 *     classification entries and a word search is nine parts administrative
 *     records by weight before anybody types anything. Nothing is excluded; the
 *     fleet classes are still there, below, saying GA 28 on every row.
 *
 *  3. THE MATCH TIER — the number, then the title, then the scope note and the
 *     headings above, then "some of the words".
 *
 *  4. SOMETHING THAT CAN ACTUALLY BE CHOSEN, ahead of a heading — except in the
 *     number tiers, where somebody who typed a heading's exact number was
 *     looking for that heading.
 *
 *  5, 6. Text rank, then the class number, so the order is stable.
 * ===========================================================================*/
function classOrder(tier: string, band: string, pickable: string, rank: string, number: string): string {
  return `
            (CASE WHEN ${tier} <= 1 THEN 0 ELSE 1 END),
            ${band},
            ${tier},
            (CASE WHEN ${tier} <= 1 THEN 0 WHEN ${pickable} THEN 0 ELSE 1 END),
            ${rank} DESC,
            ${number}`;
}

/** Inside the `picked` CTE, where the six things are still raw expressions. */
const CLASS_ORDER_INNER = classOrder(
  'COALESCE(h.tier, 9)', 'aff.band',
  '(k.id IS NOT NULL AND k.is_active AND NOT k.is_heading)',
  'COALESCE(h.rank, 0)', 'cl.number');

/** In the outer SELECT, where `cl` is the `picked` CTE and they are columns. */
const CLASS_ORDER_OUTER = classOrder(
  'cl.tier', 'cl.band', 'cl.pickable', 'cl.rank', 'cl.number');

@Injectable()
export class TypeMappingService {
  private readonly log = new Logger('TypeMapping');

  constructor(
    private readonly tenant: TenantService,
    private readonly resentencing: ResentenceService,
  ) {}

  // =========================================================================
  //  The classification scheme — searched, and browsed as a tree
  // =========================================================================
  /**
   * NOBODY TYPES A CLASS NUMBER FROM MEMORY, AND NOBODY KNOWS THE AUTHORITY'S
   * OWN WORDS EITHER.
   *
   * The first version of this searched `number` and `name`. That answers a
   * records officer who already knows where they are going, and nobody else. A
   * person configuring an "Abandoned Vehicles" request type types the words
   * their council uses and, on the schemes this product ships, used to get:
   *
   *      "abandoned vehicle" -> nothing     "dumping" -> nothing
   *      "rates notice"      -> nothing
   *
   * — while all three ARE in the authority, in the SCOPE NOTE and in the name of
   * the heading above. An empty list reads as "the scheme does not cover this",
   * the type stays unmapped, and an unmapped type is a document nothing
   * sentences. So the search now covers the class number, the class title, the
   * words of the scope note AND the titles of the parent headings — see
   * migration 0224, which stores and indexes exactly that text.
   *
   * ---- THE ORDER, WHICH IS THE HALF THAT MAKES IT USABLE --------------------
   *
   *   0  the number, exactly            '450.12' -> 450.12 itself
   *   1  the number, as a prefix        '450.12' -> 450.12.01 …
   *   2  every word in the TITLE
   *   3  every word anywhere            scope note, parent heading titles
   *   4  SOME of the words              only when nothing above matched at all
   *
   * Tier 4 exists for the seeded search — the picker opens for a type already
   * called "Abandoned Vehicles" and puts that in the box, and two words that
   * never co-occur must still produce candidates to look at rather than a blank
   * screen. It is gated on the strict tiers being EMPTY precisely so it can
   * never dilute a search that did find something: "dumping" returns the two
   * entries whose scope notes mention it and nothing else.
   *
   * Within a tier a selectable class comes before a heading — except in the
   * number tiers, where somebody who typed a heading's exact number wants that
   * heading.
   *
   * ---- WHY THE WORK IS HERE AND NOT IN THE BROWSER --------------------------
   *
   * 1,472 classifications with their scope notes is a megabyte and a half of
   * legal text. Shipping it so the browser can filter it is a screen that gets
   * slower every time a council loads another authority, on a council PC over a
   * council LAN. It is one indexed GIN lookup here.
   *
   * `selectable` is computed here rather than left to the screen: a heading and a
   * classification with no schedule class both LOOK like ordinary entries and
   * neither can sentence anything. The reason is returned beside it so the screen
   * can say why rather than silently omitting a row a records officer is looking
   * for — an entry that vanishes from a search reads as a system that has lost
   * part of the authority.
   */
  async listClassifications(council: string, opts: {
    q?: string | null; parent?: string | null; authorityId?: string | null;
    roots?: boolean; limit?: number;
    /**
     * WHAT KIND OF RECORD IS BEING CLASSIFIED — either the mapping's entity code
     * ('service_request_type') or the records register itself ('hr_employee').
     *
     * This is the whole of the abandoned-vehicles fix. Without it the search has
     * no way to know that GA 28 is the authority for the ORGANISATION'S OWN
     * administrative records and a service request is not one of those, so
     * "Abandoned Vehicles" came back as twelve GA 28 FLEET MANAGEMENT classes —
     * the council's own utes — with a "Use this" button beside each. See
     * migration 0229.
     *
     * Optional, and a caller that omits it gets the BASELINE affinity rather
     * than nothing: FA450 first is the right default for a NSW council.
     */
    entityCode?: string | null; register?: string | null;
  } = {}) {
    const q = String(opts.q ?? '').trim();
    const limit = Math.min(Math.max(Number(opts.limit ?? 60) || 60, 1), 500);
    const { numberPrefix, ref, tsAll, tsAny } = classificationQuery(q);
    const register = this.registerContext(opts);
    /* A CALL THAT ASKS FOR NOTHING GETS THE TOP OF THE TREE, NOT THE SCHEME.
     * "No search, no parent, no roots" used to mean "everything, up to the
     * limit" — which is the whole classification scheme with its scope notes,
     * handed to whoever asked, and exactly the shape this picker was rebuilt to
     * stop. Every caller already passes one of the three; this only decides what
     * a caller that forgot gets, and the roots are the useful answer as well as
     * the safe one. */
    const searching = !!(numberPrefix || ref || tsAll || tsAny);
    const roots = opts.roots === true || (!searching && !opts.parent);

    return this.tenant.query<any>(council,
      `WITH q AS (
         SELECT $4::text AS numq, $9::text AS ref,
                CASE WHEN $5::text IS NULL THEN NULL ELSE to_tsquery('english', $5) END AS tq_all,
                CASE WHEN $6::text IS NULL THEN NULL ELSE to_tsquery('english', $6) END AS tq_any
       ),
       /* HOW RELEVANT EACH AUTHORITY IS TO THIS KIND OF RECORD (migration 0229).
        *
        * Ten rows, resolved once, joined to everything below — rather than
        * calling disposal.authority_affinity() per classification, which would
        * be a table lookup for each of 1,472 rows on every keystroke.
        *
        * The band is 0 likely / 1 neutral / 2 unlikely, and it is the FIRST thing
        * the ordering below looks at after an exact number. That single fact is
        * what stops "abandoned vehicles" on a service request type answering
        * with the council's own fleet register. */
       aff AS (
         SELECT a.id AS authority_id,
                COALESCE(r.affinity, 'neutral') AS affinity,
                r.reason,
                disposal.affinity_band(COALESCE(r.affinity, 'neutral')) AS band
           FROM disposal.authority a
           LEFT JOIN LATERAL disposal.authority_affinity_row($10::text, a.id) r ON true
       ),
       /* The rows that match ALL of what was typed. Named separately because the
        * loose fallback below has to know whether this is empty — a "some of the
        * words" list shown BESIDE a good answer is noise, and shown INSTEAD of a
        * blank screen it is the difference between a usable picker and one a
        * records officer gives up on.
        *
        * It also carries the BAND each hit landed in and whether it was matched
        * by NUMBER, because the fallback's gate now asks both questions. */
       strict AS (
         SELECT cl.id, aff.band,
                ((q.numq IS NOT NULL AND upper(cl.number) LIKE q.numq || '%')
                 OR (q.ref IS NOT NULL AND (upper(cl.number) LIKE '%' || q.ref || '%' ESCAPE '\\'
                                         OR upper(COALESCE(cl.schedule_class_no, '')) LIKE '%' || q.ref || '%' ESCAPE '\\')))
                AS by_number
           FROM disposal.classification cl
           JOIN aff ON aff.authority_id = cl.authority_id, q
          WHERE cl.is_active
            AND ($1::uuid IS NULL OR cl.authority_id = $1)
            AND ((q.numq IS NOT NULL AND upper(cl.number) LIKE q.numq || '%')
              -- A reference typed whole ('FA450-12.04'), which the full-text
              -- parser cannot reassemble from prefix tokens.
              OR (q.ref IS NOT NULL AND (upper(cl.number) LIKE '%' || q.ref || '%' ESCAPE '\\'
                                      OR upper(COALESCE(cl.schedule_class_no, '')) LIKE '%' || q.ref || '%' ESCAPE '\\'))
              OR (q.tq_all IS NOT NULL AND cl.search_tsv @@ q.tq_all))
       ),
       hits AS (
         SELECT cl.id,
                (CASE
                   WHEN q.numq IS NOT NULL AND upper(cl.number) = q.numq THEN 0
                   WHEN q.numq IS NOT NULL AND upper(cl.number) LIKE q.numq || '%' THEN 1
                   WHEN q.ref IS NOT NULL AND (upper(cl.number) LIKE '%' || q.ref || '%' ESCAPE '\\'
                                            OR upper(COALESCE(cl.schedule_class_no, '')) LIKE '%' || q.ref || '%' ESCAPE '\\') THEN 1
                   WHEN q.tq_all IS NOT NULL AND to_tsvector('english', cl.name) @@ q.tq_all THEN 2
                   WHEN q.tq_all IS NOT NULL AND cl.search_tsv @@ q.tq_all THEN 3
                   ELSE 4 END) AS tier,
                ts_rank(cl.search_tsv, COALESCE(q.tq_any, q.tq_all)) AS rank
           FROM disposal.classification cl
           JOIN aff ON aff.authority_id = cl.authority_id, q
          WHERE cl.is_active
            AND ($1::uuid IS NULL OR cl.authority_id = $1)
            AND ( cl.id IN (SELECT id FROM strict)
               /* ---------------------------------------------------------------
                * "SOME OF THE WORDS" — the loose fallback, and the two gates on
                * it.
                *
                * It exists so a picker seeded with a type's own name ("Abandoned
                * Vehicles") never shows a blank screen when the two words do not
                * co-occur anywhere in the scheme.
                *
                * GATE 1 — A NUMBER SEARCH STAYS A NUMBER SEARCH. If anything
                * matched by NUMBER or by reference, no loose row is admitted at
                * all. Somebody who typed '450.12' is not helped by every entry
                * whose scope note says "12".
                *
                * GATE 2 — THE RELEVANT AUTHORITIES MUST NOT BE THE EMPTY ONES.
                * The old gate was "admit loose rows only when NOTHING matched
                * anywhere", and that is exactly how the abandoned-vehicles bug
                * survived: GA 28 has 1,016 classification entries and twelve of
                * them say "vehicle", so something always matched — in the one
                * authority that had no business answering. So loose rows are
                * also admitted for the LIKELY band when the likely band produced
                * no strict hit of its own.
                *
                * Only for the likely band, and only when it is empty. A loose
                * list shown beside a good answer is noise, and this must not
                * become a screen that pads every search with near-misses.
                * ------------------------------------------------------------ */
               OR (q.tq_any IS NOT NULL AND cl.search_tsv @@ q.tq_any
                   AND NOT EXISTS (SELECT 1 FROM strict s WHERE s.by_number)
                   AND ( NOT EXISTS (SELECT 1 FROM strict)
                      OR (aff.band = 0 AND NOT EXISTS (SELECT 1 FROM strict s WHERE s.band = 0)) )))
       ),
       /* Search mode and tree mode answer from the same place on purpose: two
        * endpoints would be two orderings and two definitions of what a council
        * may choose, and the one that drifted would be the one nobody tested. */
       picked AS (
         SELECT cl.*,
                COALESCE(h.tier, 9) AS tier, COALESCE(h.rank, 0) AS rank,
                aff.band, aff.affinity, aff.reason AS affinity_reason,
                -- Carried out of the CTE so the LIMIT and the final ORDER BY
                -- agree about what "can be chosen" means. Two spellings of that
                -- test is how a row gets ranked into the top ten and then
                -- rendered as unusable.
                (k.id IS NOT NULL AND k.is_active AND NOT k.is_heading) AS pickable
           FROM disposal.classification cl
           JOIN aff ON aff.authority_id = cl.authority_id
           LEFT JOIN hits h ON h.id = cl.id
           LEFT JOIN disposal.class k ON k.id = cl.class_id
          WHERE cl.is_active
            AND ($1::uuid IS NULL OR cl.authority_id = $1)
            AND ($2::text IS NULL OR cl.parent_number = $2)
            AND (NOT $3::boolean OR cl.parent_number IS NULL)
            -- Tree mode asks for a level and takes it whole; search mode keeps
            -- only what matched.
            AND (NOT $8::boolean OR h.id IS NOT NULL)
          ORDER BY ${CLASS_ORDER_INNER}
          LIMIT $7
       )
       /* The per-row counts are computed AFTER the limit, over the handful of
        * rows actually being returned. Computed inside the picked CTE they run
        * for every candidate row in the scheme on every keystroke. */
       SELECT cl.id, cl.number, cl.name, cl.parent_number AS "parentNumber",
              -- Enough of the scope note to tell two similar entries apart, not
              -- the whole legal text. See CLASS_COLUMNS_BRIEF.
              left(cl.notes, 300) AS notes,
              (length(COALESCE(cl.notes, '')) > 300) AS "notesTruncated",
              cl.schedule_class_no AS "scheduleClassNo",
              ca.number AS "classificationAuthority",
              /* WHICH INSTRUMENT THIS CAME OUT OF, AND WHETHER IT IS EVEN THE
               * RIGHT KIND OF INSTRUMENT FOR THIS RECORD. Both go on the row,
               * because "028.08.02.01 Acquisition of vehicles" is indefensible
               * on its own and obvious the moment it says
               * "GA 28 — General Retention and Disposal Authority — Administrative
               * Records · unlikely for a service request". */
              ca.title  AS "classificationAuthorityTitle",
              ca.kind   AS "classificationAuthorityKind",
              cl.affinity        AS "authorityAffinity",
              cl.affinity_reason AS "authorityAffinityReason",
              ${CLASS_COLUMNS_BRIEF},
              /* WHERE THIS SITS, so a person can tell 'Key records' in
               * ENVIRONMENTAL MANAGEMENT from 'Key records' in six other
               * functions. Root first, and it costs nothing: 0224 stores it. */
              (SELECT COALESCE(jsonb_agg(jsonb_build_object('number', n, 'name', nm)
                                         ORDER BY ord), '[]'::jsonb)
                 FROM unnest(cl.ancestor_numbers, cl.ancestor_names)
                      WITH ORDINALITY AS a(n, nm, ord)) AS path,
              -- A tree is only browsable if a node knows whether it has children.
              EXISTS (SELECT 1 FROM disposal.classification k
                       WHERE k.authority_id = cl.authority_id AND k.parent_number = cl.number
                         AND k.is_active) AS "hasChildren",
              /* WHAT IS INSIDE A HEADING, as a number rather than as a paragraph
               * of warning. Every level down, not just the children: the roots
               * are headings of headings, and "0 classes inside 450 Local
               * Government" would be a lie told about the largest branch in the
               * scheme. An index lookup on ancestor_numbers (0224), not a
               * recursive walk. */
              (SELECT count(*)::int
                 FROM disposal.classification d
                 JOIN disposal.class dc ON dc.id = d.class_id
                WHERE d.authority_id = cl.authority_id
                  AND d.ancestor_numbers @> ARRAY[cl.number]
                  AND d.is_active AND dc.is_active AND NOT dc.is_heading) AS "classesInside",
              cl.tier AS "matchTier",
              -- The one computed fact the screen must not work out for itself.
              (c.id IS NOT NULL AND c.is_active AND NOT c.is_heading) AS "selectable",
              /* A HEADING IS STRUCTURE, NOT AN ERROR. It used to carry a
               * four-line warning, repeated on every heading row, so the screen
               * shouted the exception while the thing being looked for was below
               * the fold. The count of classes inside it is what a person
               * actually needs; the sentence is one line, and the screen says
               * the rest once, at the top.
               *
               * ANYTHING WITH CHILDREN IS A HEADING, whatever its schedule class
               * says. Some structural entries — the authority roots among them —
               * carry no class_id at all, and those used to get the 115-character
               * "no retention schedule behind it" sentence instead: a paragraph
               * of alarm on the very rows a person has to walk through to browse
               * the scheme at all. The children are the test, and they are asked
               * FIRST. */
              CASE WHEN (c.id IS NOT NULL AND c.is_active AND NOT c.is_heading) THEN NULL
                   WHEN EXISTS (SELECT 1 FROM disposal.classification k
                                 WHERE k.authority_id = cl.authority_id AND k.parent_number = cl.number
                                   AND k.is_active) THEN
                     'A heading — open it for the classes inside.'
                   WHEN c.id IS NULL THEN
                     CASE WHEN cl.schedule_class_no IS NULL
                          THEN 'This entry is a place in the scheme with no retention schedule behind it, so nothing filed here would be sentenced.'
                          ELSE 'Its schedule class ' || cl.schedule_class_no || ' is not in the register, so nothing filed here would be sentenced.' END
                   WHEN c.is_heading THEN
                     'A heading — open it for the classes inside.'
                   WHEN NOT c.is_active THEN
                     'The schedule class behind this entry has been switched off in this council''s register.'
                   ELSE NULL END AS "notSelectableBecause"
         FROM picked cl
         JOIN disposal.authority ca ON ca.id = cl.authority_id
         LEFT JOIN disposal.class     c ON c.id = cl.class_id
         LEFT JOIN disposal.authority a ON a.id = c.authority_id
        ORDER BY ${CLASS_ORDER_OUTER}`,
      [opts.authorityId || null,
       opts.parent ? String(opts.parent) : null,
       roots,
       numberPrefix, tsAll, tsAny,
       limit,
       searching,
       ref,
       register])
      .then((rows) => rows.map((r) => this.withPhrase(r)));
  }

  /**
   * WHICH RECORDS REGISTER IS DOING THE ASKING.
   *
   * A picker is opened from a record TYPE ('service_request_type') or from a
   * REGISTER ('hr_employee'), and the affinity is keyed on the register. One
   * fold, here, so the search, the browse and the scheme endpoint cannot come to
   * three different conclusions about which register a caller meant — which
   * would be a browse that opens on FA450 while the search underneath it ranks
   * GA 28 first, and no way for anybody to tell which was right.
   *
   * An unknown entity code resolves to NULL rather than throwing: the picker is
   * a READ, and a caller that names a register LGERP has never heard of should
   * get the baseline ranking, not a 400 in the middle of somebody's search.
   */
  private registerContext(opts: { entityCode?: string | null; register?: string | null }): string | null {
    const entity = String(opts.entityCode ?? '').trim();
    if (entity) {
      const reg = typeRegister(entity);
      if (reg) return reg.register;
    }
    const raw = String(opts.register ?? '').trim();
    return raw ? normaliseRegister(raw, raw) : null;
  }

  /**
   * THE SCHEME AS A PERSON WOULD PICK UP A BINDER: which authorities there are,
   * which one is relevant to THIS kind of record, and where to open it.
   *
   * ---- Why this exists at all -------------------------------------------
   * Free-text search over 1,472 classifications was the picker's PRIMARY
   * interaction, and it was confidently wrong: "Abandoned Vehicles" on a service
   * request type answered with the council's own fleet register. The scheme is
   * not a haystack — it is a shallow tree with plain-English tops. FA450 has
   * twenty-two functions, and anybody can pick from twenty-two named functions.
   *
   * So browsing is the primary path and searching is the secondary one, and this
   * is what the browse opens on: the authorities, ranked, with the one to open
   * named and the REASON it was named. A ranking with no reason on it is
   * indistinguishable from a bug.
   *
   * It ranks; it does not decide. Every authority is returned, including the
   * unlikely ones, because a council whose records manager wants GA 28 must be
   * able to get to GA 28 in the same control and not somewhere else.
   */
  async scheme(council: string, opts: { entityCode?: string | null; register?: string | null } = {}) {
    const register = this.registerContext(opts);
    const reg = opts.entityCode ? typeRegister(String(opts.entityCode).trim()) : null;

    const rows = await this.tenant.query<any>(council,
      `SELECT a.id                AS "authorityId",
              a.number            AS authority,
              a.title             AS "authorityTitle",
              a.kind              AS "authorityKind",
              a.status            AS "authorityStatus",
              a.class_load_state  AS "authorityLoadState",
              cl.id, cl.number, cl.name,
              COALESCE(r.affinity, 'neutral') AS "authorityAffinity",
              r.reason                        AS "authorityAffinityReason",
              disposal.affinity_band(COALESCE(r.affinity, 'neutral')) AS band,
              EXISTS (SELECT 1 FROM disposal.classification k
                       WHERE k.authority_id = cl.authority_id AND k.parent_number = cl.number
                         AND k.is_active) AS "hasChildren",
              /* The functions inside this authority — the twenty-two a person
               * actually chooses between — and the classes underneath them all
               * the way down. Both, because "22 functions" is what the browse
               * shows next and "122 classes" is whether it is worth opening. */
              (SELECT count(*)::int FROM disposal.classification f
                WHERE f.authority_id = cl.authority_id AND f.parent_number = cl.number
                  AND f.is_active) AS "functionCount",
              (SELECT count(*)::int
                 FROM disposal.classification d
                 JOIN disposal.class dc ON dc.id = d.class_id
                WHERE d.authority_id = cl.authority_id
                  AND d.ancestor_numbers @> ARRAY[cl.number]
                  AND d.is_active AND dc.is_active AND NOT dc.is_heading) AS "classesInside"
         FROM disposal.classification cl
         JOIN disposal.authority a ON a.id = cl.authority_id
         LEFT JOIN LATERAL disposal.authority_affinity_row($1::text, a.id) r ON true
        WHERE cl.is_active AND cl.parent_number IS NULL
        ORDER BY band, a.number, cl.number`,
      [register]);

    /* WHERE THE BROWSE OPENS. The first LIKELY authority that has classes in it;
     * failing that the first authority with classes at all. Never an authority
     * whose classes are not loaded — opening on an empty branch is a control
     * that looks broken on the screen it is meant to fix. Computed here rather
     * than left to the browser so the staff app and any other caller cannot
     * disagree about it. */
    const usable = rows.filter((r: any) => Number(r.classesInside) > 0);
    const openAt = usable.find((r: any) => r.authorityAffinity === 'likely') ?? usable[0] ?? null;

    return {
      register,
      registerLabel: register ? registerLabel(register) : null,
      entityCode: reg?.entityCode ?? null,
      recordLabel: reg?.label ?? (register ? registerLabel(register) : null),
      authorities: rows,
      openAt: openAt ? { authorityId: openAt.authorityId, authority: openAt.authority, number: openAt.number, name: openAt.name } : null,
      /* Why it opened there, in words, for the line above the list. */
      openReason: openAt
        ? (openAt.authorityAffinityReason
           || `${openAt.authority} is the first authority in this council's register with classes loaded.`)
        : null,
    };
  }

  /**
   * WHICH PLACES IN THE SCHEME FILE TO THIS SCHEDULE CLASS.
   *
   * The other direction of the same join, and the reason a council can now
   * choose EITHER field and get both. `disposal.classification.class_id` (0219)
   * is the link; this reads it backwards.
   *
   * It returns a LIST rather than an answer, because the honest answer has three
   * shapes and the screen has to say which:
   *
   *   exactly one   set the classification, and say it was set
   *   several       offer them; guessing which of six places a council files
   *                 this under is a filing decision LGERP has no standing to
   *                 make on its behalf
   *   none          say so plainly and leave the classification empty. Inventing
   *                 a link would put a classification on the mapping screen that
   *                 the council never chose and cannot account for.
   */
  async classificationsForClass(council: string, classId: string) {
    const id = String(classId ?? '').trim();
    if (!id) return [];
    return this.tenant.query<any>(council,
      `SELECT cl.id, cl.number, cl.name, cl.parent_number AS "parentNumber",
              ca.number AS "classificationAuthority",
              (SELECT COALESCE(jsonb_agg(jsonb_build_object('number', n, 'name', nm)
                                         ORDER BY ord), '[]'::jsonb)
                 FROM unnest(cl.ancestor_numbers, cl.ancestor_names)
                      WITH ORDINALITY AS a(n, nm, ord)) AS path,
              ${CLASS_COLUMNS_BRIEF}
         FROM disposal.classification cl
         JOIN disposal.authority ca ON ca.id = cl.authority_id
         JOIN disposal.class     c  ON c.id = cl.class_id
         JOIN disposal.authority a  ON a.id = c.authority_id
        WHERE cl.is_active AND cl.class_id = $1::uuid
          -- A classification that resolves to a heading or a switched-off class
          -- cannot be saved anyway (resolvePlan refuses it), so offering it here
          -- would be offering a choice that always fails.
          AND c.is_active AND NOT c.is_heading
        ORDER BY cl.number`, [id])
      .then((rows) => rows.map((r) => this.withPhrase(r)));
  }

  /**
   * THE RETENTION SCHEDULE, SEARCHED — for the council that sentences without a
   * classification scheme at all.
   *
   * This replaced a <select> carrying all 1,491 classes. That control shipped
   * every authority the council had loaded to the browser to be scrolled, which
   * is the same "you can only find it if you already know where it is" problem
   * as the classification picker had, wearing a different hat. Searched on the
   * server over the class number, its title and its scope note (migration 0224),
   * and every row says how many places in the scheme point at it, so the screen
   * can set the classification at the same time instead of leaving half the
   * decision unmade.
   *
   * Headings are not offered at all here: `resolvePlan` refuses one, so an entry
   * in this list would be a choice that always fails.
   */
  async searchScheduleClasses(council: string, q: string | null, limit?: number) {
    const text = String(q ?? '').trim();
    const n = Math.min(Math.max(Number(limit ?? 30) || 30, 1), 200);
    // A class number is 'FA450-12.04' — it is never a bare number, so the class
    // search takes the whole typed reference (`ref`) where the classification
    // search takes a dotted prefix. Same builder, so "450 12" still folds to
    // "450.12" in both.
    const { numberPrefix, ref, tsAll, tsAny } = classificationQuery(text);
    const noMatch = ref ?? numberPrefix;
    return this.tenant.query<any>(council,
      `WITH q AS (
         SELECT $1::text AS numq,
                CASE WHEN $2::text IS NULL THEN NULL ELSE to_tsquery('english', $2) END AS tq_all,
                CASE WHEN $3::text IS NULL THEN NULL ELSE to_tsquery('english', $3) END AS tq_any
       ),
       strict AS (
         SELECT c.id FROM disposal.class c, q
          WHERE c.is_active AND NOT c.is_heading
            AND ((q.numq IS NOT NULL AND upper(c.class_no) LIKE '%' || q.numq || '%' ESCAPE '\\')
              OR (q.tq_all IS NOT NULL AND c.search_tsv @@ q.tq_all))
       ),
       picked AS (
         SELECT c.id,
                (CASE WHEN q.numq IS NOT NULL AND upper(c.class_no) LIKE '%' || q.numq || '%' ESCAPE '\\' THEN 0
                      WHEN q.tq_all IS NOT NULL AND to_tsvector('english', COALESCE(c.title, '')) @@ q.tq_all THEN 1
                      WHEN q.tq_all IS NOT NULL AND c.search_tsv @@ q.tq_all THEN 2
                      ELSE 3 END) AS tier,
                ts_rank(c.search_tsv, COALESCE(q.tq_any, q.tq_all)) AS rank
           FROM disposal.class c, q
          WHERE c.is_active AND NOT c.is_heading
            AND ( q.numq IS NULL AND q.tq_any IS NULL
               OR c.id IN (SELECT id FROM strict)
               OR (q.tq_any IS NOT NULL AND c.search_tsv @@ q.tq_any
                   AND NOT EXISTS (SELECT 1 FROM strict)))
          ORDER BY tier, rank DESC, c.class_no
          LIMIT $4
       )
       SELECT ${CLASS_COLUMNS},
              /* How many places in the scheme file here. The screen needs this
               * BEFORE the class is chosen: "one classification points at this"
               * and "none does" are different decisions and a person should see
               * which one they are about to make. */
              (SELECT count(*)::int FROM disposal.classification cl
                WHERE cl.class_id = c.id AND cl.is_active) AS "classificationCount"
         FROM picked p
         JOIN disposal.class     c ON c.id = p.id
         JOIN disposal.authority a ON a.id = c.authority_id
        ORDER BY p.tier, p.rank DESC, c.class_no`,
      [noMatch, tsAll, tsAny, n])
      .then((rows) => rows.map((r) => this.withPhrase(r)));
  }

  // =========================================================================
  //  The overview — every record type in the system, and what is not mapped
  // =========================================================================
  /**
   * THE UNMAPPED COUNT IS THE POINT OF THIS SCREEN.
   *
   * It is the number a records manager works down to zero, so it is computed
   * from the same list of types the screen draws rather than from a count query
   * that could disagree with the rows underneath it.
   *
   * "Unmapped" means: this type has no mapping of its own AND its register has
   * no default mapping either. A type covered by an entity default is NOT
   * unmapped — it is mapped by a decision somebody made — and counting it would
   * make a finished council look unfinished for ever.
   */
  async overview(council: string) {
    const mappings = await this.listMappings(council);
    const fallbacks = await this.registerFallbacks(council);

    const registers: any[] = [];
    let unmapped = 0, mapped = 0, total = 0;

    for (const reg of TYPE_REGISTERS) {
      const types = await this.tenant.query<any>(council, reg.listSql).catch((e) => {
        // A register whose table is not in this install is reported, not fatal —
        // an overview that 500s because one module is absent tells a records
        // manager nothing about the four registers that ARE there.
        this.log.warn(`Record types for ${reg.entityCode} could not be listed: ${e?.message || e}`);
        return [] as any[];
      });
      const byKey = new Map(mappings.filter((m) => m.entityCode === reg.entityCode && m.typeKey)
        .map((m) => [String(m.typeKey), m]));
      const dflt = mappings.find((m) => m.entityCode === reg.entityCode && !m.typeKey) ?? null;
      const fallback = fallbacks.find((f) => f.registerCode === reg.register) ?? null;

      const rows = types.map((t: any) => {
        const own = byKey.get(String(t.typeKey)) ?? null;
        const eff = own ?? dflt;
        return {
          ...t,
          entityCode: reg.entityCode,
          registerCode: reg.register,
          registerLabel: registerLabel(reg.register),
          mapping: own,
          /** The mapping that actually governs — the type's own, or the register
           *  default it inherits. Named so the screen can say WHICH. */
          effective: eff,
          inherited: !own && !!dflt,
          /** Unmapped, and what happens to those documents in the meantime. */
          unmapped: !eff,
          fallback: !eff ? fallback : null,
        };
      });
      total += rows.length;
      for (const r of rows) { if (r.unmapped) unmapped++; else mapped++; }
      registers.push({
        entityCode: reg.entityCode, label: reg.label, pluralLabel: reg.pluralLabel,
        register: reg.register, registerLabel: registerLabel(reg.register),
        configuredAt: reg.configuredAt,
        default: dflt, fallback,
        types: rows,
        unmapped: rows.filter((r: any) => r.unmapped).length,
      });
    }

    /* What the mapping is doing to real documents right now. Both numbers come
     * from the SAME resolution the sentencing pass uses (class_for_record), so
     * the screen cannot say "everything is mapped" while the pass leaves
     * documents behind.
     *
     * It is a scan with a per-row function call, and that is a deliberate
     * choice rather than an oversight: an administration screen that takes a
     * couple of seconds and tells the truth is worth more than one that loads
     * instantly and cannot answer the only question a records officer has. The
     * same call RecordMetadataService.position() makes, for the same reason. */
    const docs = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS documents,
              count(*) FILTER (WHERE disposal.class_for_record(m.blob_table, m.row_id, m.register_code, m.document_type) IS NULL)::int AS "notResolvable",
              count(*) FILTER (WHERE (SELECT rt.type_key FROM disposal.record_type_of(m.blob_table, m.row_id) rt) IS NOT NULL)::int AS "onATypedRecord"
         FROM platform.record_metadata m`))[0] ?? {};

    return { registers, totals: { types: total, mapped, unmapped, ...docs } };
  }

  /** Every mapping there is, resolved to its class and rendered as a sentence. */
  async listMappings(council: string, entityCode?: string | null) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ts.id, ts.entity_code AS "entityCode", ts.type_key AS "typeKey",
              ts.type_label AS "typeLabel", ts.note, ts.set_at AS "setAt",
              ts.edrms_record_type AS "edrmsRecordType", ts.edrms_container AS "edrmsContainer",
              ts.classification_id AS "classificationId",
              cl.number AS "classificationNumber", cl.name AS "classificationName",
              (ts.class_id IS NOT NULL) AS "classSetDirectly",
              u.display_name AS "setBy",
              ${CLASS_COLUMNS}
         FROM disposal.type_sentence ts
         LEFT JOIN disposal.classification cl ON cl.id = ts.classification_id
         LEFT JOIN disposal.class          c  ON c.id  = COALESCE(ts.class_id, cl.class_id)
         LEFT JOIN disposal.authority      a  ON a.id  = c.authority_id
         LEFT JOIN platform.app_user       u  ON u.id  = ts.set_by
        WHERE ($1::text IS NULL OR ts.entity_code = $1)
        ORDER BY ts.entity_code, (ts.type_key IS NULL), ts.type_label, ts.type_key`,
      [entityCode || null]);
    return rows.map((r) => this.withPhrase(r));
  }

  /** One type's mapping, for the panel embedded in the type's own screen. */
  async forType(council: string, entityCode: string, typeKey: string | null) {
    const reg = typeRegister(entityCode);
    if (!reg) throw new BadRequestException(`"${entityCode}" is not a record type register LGERP knows about.`);
    const all = await this.listMappings(council, reg.entityCode);
    const own = typeKey ? all.find((m) => String(m.typeKey) === String(typeKey)) ?? null : null;
    const dflt = all.find((m) => !m.typeKey) ?? null;
    const fallback = (await this.registerFallbacks(council)).find((f) => f.registerCode === reg.register) ?? null;
    return {
      entityCode: reg.entityCode, typeKey: typeKey ?? null,
      registerCode: reg.register, registerLabel: registerLabel(reg.register),
      mapping: own, default: dflt, inherited: !own && !!dflt,
      effective: own ?? dflt, fallback,
    };
  }

  // =========================================================================
  //  Changing a mapping
  // =========================================================================
  /**
   * WHAT WOULD HAPPEN, BEFORE IT HAPPENS.
   *
   * Writes nothing. A records manager pointing a type somewhere new is entitled
   * to know how many records already filed will be re-sentenced by it and
   * whether any of them will be kept for LESS time than they are now — before
   * the change, not in a message afterwards.
   */
  async preview(council: string, dto: any) {
    const plan = await this.resolvePlan(council, dto);
    const { groups, manualHeld, outcomeHeld } = await this.affected(council, plan);
    return this.summarise(plan, groups, manualHeld, outcomeHeld);
  }

  /**
   * Save one mapping, or the same mapping across many types at once.
   *
   * BULK IS NOT A CONVENIENCE. A council setting this up has fifty request types
   * and a records manager will not open fifty screens; if the only way to do it
   * is one at a time, most of them stay unmapped for ever and the whole scheme
   * is decoration. So `typeKeys` takes a list, and everything below — the
   * validation, the count, the shortening check — is done for the WHOLE list
   * before anything is written, so a bulk assignment cannot be applied to the
   * first thirty types and refused for the rest.
   */
  async save(council: string, userId: string | null, dto: any) {
    const plan = await this.resolvePlan(council, dto);
    const { groups, manualHeld, outcomeHeld } = await this.affected(council, plan);
    const summary = this.summarise(plan, groups, manualHeld, outcomeHeld);

    // THE SHORTENING GATE. Identical to the resentence screen's: nothing that
    // shortens a retention, and nothing that cannot be PROVED not to, is applied
    // on a single click.
    if (summary.requiresConfirmation && dto?.confirmShorter !== true) {
      return { applied: false, ...summary };
    }

    const written: any[] = [];
    let resentenced = 0;
    await this.tenant.withUser(council, userId, async (c) => {
      for (const t of plan.types) {
        // Two partial unique indexes, not one composite UNIQUE (0219): in
        // PostgreSQL NULL does not collide with itself, so ON CONFLICT has to
        // name the index that actually applies — the typed one, or the entity's
        // single default. Getting this wrong is how a register ends up with
        // fifteen defaults and a lookup that depends on which came back first.
        const conflict = t.typeKey
          ? `ON CONFLICT (entity_code, type_key) WHERE type_key IS NOT NULL`
          : `ON CONFLICT (entity_code) WHERE type_key IS NULL`;
        const r = await c.query(
          `INSERT INTO disposal.type_sentence
             (entity_code, type_key, type_label, classification_id, class_id,
              edrms_record_type, edrms_container, note, set_by, set_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),now())
           ${conflict} DO UPDATE
              SET type_label        = EXCLUDED.type_label,
                  classification_id = EXCLUDED.classification_id,
                  class_id          = EXCLUDED.class_id,
                  edrms_record_type = EXCLUDED.edrms_record_type,
                  edrms_container   = EXCLUDED.edrms_container,
                  note              = EXCLUDED.note,
                  set_by            = EXCLUDED.set_by,
                  set_at            = now(),
                  updated_at        = now()
           RETURNING id`,
          [plan.entityCode, t.typeKey, t.typeLabel, plan.classificationId, plan.classIdDirect,
           plan.edrmsRecordType, plan.edrmsContainer, plan.note, userId]);
        written.push({ id: r.rows[0].id, typeKey: t.typeKey, typeLabel: t.typeLabel });
      }

      // Re-sentence what is already filed. The SET clause — and what becomes of
      // the trigger dates — is the resentence path's, shared in disposal.sql.ts.
      if (plan.classId) {
        for (const g of groups) {
          const r = await c.query(
            `UPDATE disposal.record_sentence s
                SET ${resentenceSetSql('$1', '$2', '$3')}
              WHERE (s.blob_table, s.blob_column, s.row_id) IN (
                    SELECT x.blob_table, x.blob_column, x.row_id FROM (${this.scopeSql('$4', '$5')}) x
                     WHERE x.class_id = $6::uuid
                       -- The same two exclusions the counts above apply, applied
                       -- to the write. Left off here, the preview would say "12
                       -- records" and the UPDATE would move fourteen — including
                       -- two whose class was decided by what happened to their
                       -- file. The number shown is the number that happens.
                       --
                       -- manual_held here is belt-and-braces with
                       -- trg_sentence_keep_manual, which refuses the same rows in
                       -- the database. It is stated here anyway so the preview
                       -- and the save describe the identical set in the identical
                       -- words: a filter that lives only in a trigger is a filter
                       -- the count in front of it can drift away from, which is
                       -- exactly how these two came to disagree.
                       AND NOT x.manual_held
                       AND NOT x.outcome_governed)
                AND s.state NOT IN ${RESENTENCE_EXCLUDED_STATES}
              RETURNING 1`,
            [plan.classId, plan.authorityId, plan.triggerCode,
             plan.entityCode, plan.typeKeys, g.fromClassId]);
          resentenced += r.rowCount ?? 0;
        }
        // The due dates that follow from the new class. One place, as ever.
        await c.query(`SELECT disposal.recompute($1::uuid)`, [plan.classId]);
      }
    });

    return {
      applied: true, written, resentenced, ...summary,
      message: buildSaveMessage(plan, written.length, resentenced, summary),
    };
  }

  /**
   * Remove a mapping. The type falls back to its register's default mapping, and
   * failing that to the classification map — never to nothing, and the overview
   * says which it landed on. Records already sentenced are LEFT AS THEY ARE:
   * un-deciding a mapping is not a decision to re-sentence a corpus, and doing it
   * silently would be a retention change nobody asked for.
   */
  async remove(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const row = (await c.query(
        `DELETE FROM disposal.type_sentence WHERE id=$1 RETURNING entity_code, type_key, type_label`, [id])).rows[0];
      if (!row) return { ok: false, message: 'That mapping no longer exists.' };
      return {
        ok: true,
        message: `Mapping removed for ${row.type_label || row.type_key || 'the register default'}. `
          + `Documents already sentenced keep the class they were given; new ones fall back to `
          + `${row.type_key ? 'this register’s default mapping, or the classification map' : 'the classification map'}.`,
      };
    });
  }

  // =========================================================================
  //  Internals
  // =========================================================================
  /**
   * Turn what a screen sent into a plan, refusing everything that cannot
   * sentence a record. Shared by the preview and the save so the two cannot
   * disagree about what is legal — a preview that accepts what the save refuses
   * is worse than no preview at all.
   */
  private async resolvePlan(council: string, dto: any) {
    const reg = typeRegister(dto?.entityCode);
    if (!reg) {
      throw new BadRequestException(
        `"${dto?.entityCode}" is not a record type register LGERP knows about. `
        + `Add it to apps/api/src/disposal/type-registry.ts — one entry, and it is mappable everywhere.`);
    }

    const keys: Array<string | null> = Array.isArray(dto?.typeKeys) && dto.typeKeys.length
      ? dto.typeKeys.map((k: any) => (k == null || k === '' ? null : String(k)))
      : [dto?.typeKey == null || dto?.typeKey === '' ? null : String(dto.typeKey)];
    const unique = [...new Set(keys.map((k) => k ?? ''))].map((k) => (k === '' ? null : k));
    if (!unique.length) throw new BadRequestException('Which record type is this mapping for?');

    // Names for the keys, from the register itself. Stored on the row so the
    // mapping table reads as English without joining six type tables — and
    // checked, so a typo cannot create a mapping for a type that does not exist
    // and then sit on the screen looking finished.
    const known = new Map<string, string>(
      (await this.tenant.query<any>(council, reg.listSql)).map((t: any) => [String(t.typeKey), String(t.typeLabel)]));
    const types = unique.map((k) => {
      if (k === null) return { typeKey: null, typeLabel: `Everything else — ${reg.pluralLabel.toLowerCase()}` };
      const label = known.get(k);
      if (!label) throw new BadRequestException(`There is no ${reg.label.toLowerCase()} with the code "${k}".`);
      return { typeKey: k, typeLabel: label };
    });

    const classificationId = String(dto?.classificationId ?? '').trim() || null;
    const classIdDirect = String(dto?.classId ?? '').trim() || null;
    const edrmsRecordType = String(dto?.edrmsRecordType ?? '').trim() || null;
    const edrmsContainer = String(dto?.edrmsContainer ?? '').trim() || null;
    const note = String(dto?.note ?? '').trim() || null;

    if (!classificationId && !classIdDirect && !edrmsRecordType) {
      // The CHECK on the table says the same thing; this says it in words
      // somebody can act on. A row that names nothing looks like a decision and
      // is not.
      throw new BadRequestException(
        'A mapping has to say something: choose a records classification, or a retention schedule class, '
        + 'or name the record type in your EDRMS.');
    }

    let classId: string | null = null;
    let classification: any = null;
    if (classificationId) {
      classification = (await this.tenant.query<any>(council,
        `SELECT cl.id, cl.number, cl.name, cl.schedule_class_no AS "scheduleClassNo",
                ${CLASS_COLUMNS}
           FROM disposal.classification cl
           LEFT JOIN disposal.class     c ON c.id = cl.class_id
           LEFT JOIN disposal.authority a ON a.id = c.authority_id
          WHERE cl.id = $1`, [classificationId]))[0];
      if (!classification) throw new BadRequestException('That classification is not in this council’s scheme any more.');
      classId = classification.classId ?? null;
      if (!classId) {
        throw new BadRequestException(
          `${classification.number} ${classification.name} has no retention schedule behind it`
          + `${classification.scheduleClassNo ? ` — it names ${classification.scheduleClassNo}, which is not in the register` : ''}. `
          + `Nothing filed there would be sentenced, so it cannot be used. Load that authority’s classes, or choose an entry that has a schedule.`);
      }
    }
    if (classIdDirect) {
      // A council that sentences without a classification scheme sets the class
      // directly. It still has to be a class, not a heading.
      classId = classIdDirect;
      classification = null;
    }

    let cls: any = null;
    if (classId) {
      cls = (await this.tenant.query<any>(council,
        `SELECT ${CLASS_COLUMNS}, c.authority_id AS "authorityId", c.trigger_code AS "triggerCode"
           FROM disposal.class c JOIN disposal.authority a ON a.id = c.authority_id
          WHERE c.id = $1`, [classId]))[0];
      if (!cls) throw new BadRequestException('That retention schedule class no longer exists.');
      if (cls.isHeading) {
        throw new BadRequestException(
          `${classRef(cls.authority, cls.classNo)} is a HEADING in the authority — a function or an activity, not a class. `
          + `It carries no retention period and authorises nothing, so records cannot be sentenced under it. `
          + `Choose one of the classes beneath it.`);
      }
      if (!cls.classActive) {
        throw new BadRequestException(`${classRef(cls.authority, cls.classNo)} has been switched off in this council’s register, so nothing may be sentenced under it.`);
      }
      cls = this.withPhrase(cls);
    }

    return {
      entityCode: reg.entityCode, register: reg, types,
      typeKeys: types.map((t) => t.typeKey),
      classificationId, classIdDirect, classId,
      authorityId: cls?.authorityId ?? null, triggerCode: cls?.triggerCode ?? null,
      classification, cls, edrmsRecordType, edrmsContainer, note,
    };
  }

  /**
   * WHICH SENTENCED RECORDS THIS CHANGE WOULD MOVE.
   *
   * `$1` is the entity, `$2` the type keys the mapping covers. A NULL in that
   * array is the entity DEFAULT, and its scope is "every record of this entity
   * whose own type has no mapping" — which is why the default's scope is written
   * as a NOT EXISTS against type_sentence rather than as a list of keys: the
   * whole point of a default is that it covers the types nobody has got to yet,
   * including types created after it was set.
   */
  private scopeSql(entityParam: string, keysParam: string) {
    // The sentence table is aliased `rs`, not `s`: this fragment is embedded
    // inside an UPDATE of disposal.record_sentence s, and an inner alias of the
    // same name would shadow the row being updated. That reads as working and
    // silently changes which rows the WHERE describes.
    return `
      SELECT rs.blob_table, rs.blob_column, rs.row_id, rs.class_id, rs.sentence_source,
             /* ------------------------------------------------------------------
              * WILL THE MANUAL OVERRIDE ACTUALLY HOLD? This is the same test
              * disposal.keep_manual_sentence (0225) applies, asked here so the
              * preview and the save cannot answer it differently.
              *
              * The preview used to count EVERY sentence_source='manual' row as
              * "filed by hand, left alone". The trigger is narrower than that on
              * purpose, and 0225's own comment says why: a manual sentence IS
              * moved when "the class the manual sentence names has been switched
              * off, or its authority is no longer in force. There is then
              * nothing left for the decision to stand on, whoever is asking."
              *
              * So on a withdrawn class the preview promised "1 filed by hand,
              * left alone" and the save moved it, which is the one thing a number shown
              * before an irreversible-feeling action must never do. Stated once,
              * read by the groups, by the count and by the UPDATE.
              *
              * disposal.move_manual is not consulted: only ResentenceService
              * sets it, and this is not that path.
              * ---------------------------------------------------------------- */
             (rs.sentence_source = 'manual'
              AND EXISTS (SELECT 1 FROM disposal.class mc
                            JOIN disposal.authority ma ON ma.id = mc.authority_id
                           WHERE mc.id = rs.class_id AND mc.is_active AND ma.status = 'in_force')) AS manual_held,
             /* ------------------------------------------------------------------
              * IS THIS RECORD'S CLASS ALREADY DECIDED BY WHAT HAPPENED TO ITS FILE?
              *
              * disposal.class_for_record (0233) puts the OUTCOME above the type
              * mapping: arm 0 is "what happened to the record this file is on",
              * arm 1 is "what kind of record is it". A change at arm 1 therefore
              * cannot move a document arm 0 has already decided — and this is not
              * a nicety. 0233's own header names the failure it would cause:
              *
              *   "a refused application whose file is half at 09.06 and half at
              *    09.03. Half a file sentenced two ways is worse than either
              *    answer alone: the destruction run takes the short half and
              *    leaves the rest, and the file is neither kept nor destroyed."
              *
              * That is exactly what saving a type mapping used to do. It moved
              * the documents ALREADY on a determined application onto the type's
              * class, while their DESCRIPTION (record_metadata.disposal_class,
              * resolved through the same function) and every document filed on
              * that application afterwards stayed on the outcome's class. One
              * class on the screen, another on the certificate — the thing this
              * module exists to prevent — and the mapping did not even stick,
              * because the next outcome evaluation moves them back.
              *
              * So an outcome-governed record is treated exactly as a manual
              * override is treated below: NOT MOVED, and COUNTED SEPARATELY so
              * the number a records manager is shown before they click is the
              * number that actually happens.
              * ---------------------------------------------------------------- */
             EXISTS (SELECT 1
                       FROM disposal.file_record_of(rs.blob_table, rs.row_id) fr
                       JOIN disposal.record_outcome ro
                         ON ro.entity_code = fr.entity_code AND ro.record_id = fr.record_id
                       JOIN disposal.class oc ON oc.id = ro.class_id
                      WHERE oc.is_active AND NOT oc.is_heading) AS outcome_governed
        FROM disposal.record_sentence rs
        JOIN platform.record_metadata m
          ON m.blob_table = rs.blob_table AND m.blob_column = rs.blob_column AND m.row_id = rs.row_id
        CROSS JOIN LATERAL disposal.record_type_of(m.blob_table, m.row_id) rt
       WHERE rt.entity_code = ${entityParam}
         AND ( rt.type_key = ANY(${keysParam}::text[])
            -- A NULL in the key list is the ENTITY DEFAULT, whose scope is every
            -- record whose own type nobody has mapped — including types created
            -- after the default was set, which is the whole reason to have one.
            OR (EXISTS (SELECT 1 FROM unnest(${keysParam}::text[]) k WHERE k IS NULL)
                AND NOT EXISTS (SELECT 1 FROM disposal.type_sentence ts
                                 WHERE ts.entity_code = ${entityParam}
                                   AND ts.type_key = rt.type_key)))`;
  }

  /** The records that would move, grouped by the class they are on now, with the
   *  verdict for each group from the resentence rule. */
  private async affected(council: string, plan: any) {
    if (!plan.classId) return { groups: [], manualHeld: 0, outcomeHeld: 0 };
    /* ------------------------------------------------------------------------
     * A MANUAL OVERRIDE IS NOT GOING TO MOVE, SO IT MUST NOT BE COUNTED AS IF
     * IT WERE.
     *
     * `trg_sentence_keep_manual` (migration 0225) refuses to let a mapping
     * change overwrite a sentence somebody made by hand. That is right — an
     * override is a decision with a name and a date on it. But this preview
     * counted those rows anyway, so it promised "12 records re-sentenced" and
     * then moved 11, with nothing saying which one stayed or why.
     *
     * A number shown before an irreversible-feeling action has to be the number
     * that happens. So the groups exclude the manual sentences THAT WILL
     * ACTUALLY BE HELD, and those are reported separately as what they are:
     * records a person already decided about, which this change deliberately
     * leaves alone.
     *
     * `manual_held`, not `sentence_source = 'manual'`, and the distinction is
     * the second half of the same defect. See `scopeSql`: a manual sentence on
     * a class that has since been switched off, or whose authority is no longer
     * in force, IS moved by the trigger, so counting it as held made the preview
     * promise "1 filed by hand, left alone" and then overwrite it.
     * --------------------------------------------------------------------- */
    const groups = await this.tenant.query<any>(council,
      `SELECT x.class_id AS "fromClassId", count(*)::int AS records
         FROM (${this.scopeSql('$1', '$2')}) x
        WHERE x.class_id IS DISTINCT FROM $3::uuid
          AND NOT x.manual_held
          AND NOT x.outcome_governed
        GROUP BY x.class_id`,
      [plan.entityCode, plan.typeKeys, plan.classId]);
    /* The two kinds of record this change deliberately leaves where they are,
     * counted in the SAME PASS ORDER the save applies them: outcome first,
     * because an outcome decision governs a file whether the sentence on it was
     * made by hand or by a mapping, and counting one record under both headings
     * would make the totals add up to more than the corpus. */
    const [held, outcomeHeld] = await Promise.all([
      this.tenant.query<any>(council,
        `SELECT count(*)::int AS n
           FROM (${this.scopeSql('$1', '$2')}) x
          WHERE x.class_id IS DISTINCT FROM $3::uuid
            AND x.manual_held
            AND NOT x.outcome_governed`,
        [plan.entityCode, plan.typeKeys, plan.classId]).then((r) => r[0]?.n ?? 0),
      this.tenant.query<any>(council,
        `SELECT count(*)::int AS n
           FROM (${this.scopeSql('$1', '$2')}) x
          WHERE x.class_id IS DISTINCT FROM $3::uuid
            AND x.outcome_governed`,
        [plan.entityCode, plan.typeKeys, plan.classId]).then((r) => r[0]?.n ?? 0),
    ]);
    if (!groups.length) return { groups: [], manualHeld: held, outcomeHeld };

    // The comparison itself is ResentenceService's — the same rule that decides
    // whether replacing a superseded authority may go ahead without asking.
    const verdicts = await this.resentencing.compareToClass(
      council, plan.classId, groups.map((g) => g.fromClassId));
    const byFrom = new Map(verdicts.map((v: any) => [String(v.fromClassId), v]));
    return { manualHeld: held, outcomeHeld, groups: groups.map((g) => ({
      ...g,
      ...(byFrom.get(String(g.fromClassId)) ?? {
        retentionChange: null, requiresConfirmation: true,
        reason: 'These records are not sentenced under any class LGERP can compare, so this is treated as a possible shortening.',
      }),
    })) };
  }

  private summarise(plan: any, groups: any[], manualHeld = 0, outcomeHeld = 0) {
    const sum = (pred: (g: any) => boolean) => groups.filter(pred).reduce((n, g) => n + Number(g.records), 0);
    const needsConfirm = groups.filter((g) => g.requiresConfirmation);
    return {
      entityCode: plan.entityCode,
      types: plan.types,
      classification: plan.classification
        ? { id: plan.classification.id, number: plan.classification.number, name: plan.classification.name }
        : null,
      schedule: plan.cls ?? null,
      /** The sentence a records officer reads instead of a code. */
      consequence: plan.cls
        ? `Sentenced under ${classRef(plan.cls.authority, plan.cls.classNo)} — ${String(plan.cls.phrase || '').toLowerCase()}`
        : 'Nothing is sentenced by this mapping — it records where these files go in your EDRMS only.',
      groups,
      totals: {
        records: sum(() => true),
        longer: sum((g) => g.retentionChange === 'longer'),
        same: sum((g) => g.retentionChange === 'same'),
        shorter: sum((g) => g.retentionChange === 'shorter'),
        notComparable: sum((g) => g.retentionChange === 'not_comparable'),
        needsConfirmation: sum((g) => g.requiresConfirmation),
        /** Sentenced by hand, and therefore deliberately NOT moved by this
         *  change. Counted separately so the preview's headline number is the
         *  number that actually happens. */
        manualHeld: Number(manualHeld ?? 0),
        /** On a file whose OUTCOME has already decided its class, and therefore
         *  deliberately NOT moved either: the outcome is the more specific
         *  decision and sits above the type mapping in class_for_record. Counted
         *  for the same reason as manualHeld — so the number shown before the
         *  click is the number that happens — and reported separately from it,
         *  because "a person decided this one" and "what happened to the file
         *  decided this one" are different answers to "why did it not move". */
        outcomeHeld: Number(outcomeHeld ?? 0),
      },
      requiresConfirmation: needsConfirm.length > 0,
    };
  }

  /** The register defaults from the classification map — what a type with no
   *  mapping of its own actually falls back to, named so the screen can say it. */
  private async registerFallbacks(council: string) {
    return this.tenant.query<any>(council,
      `SELECT cm.register_code AS "registerCode", cm.record_class AS "recordClass",
              cm.disposal_class AS "disposalClassText",
              ${CLASS_COLUMNS}
         FROM platform.record_class_map cm
         LEFT JOIN disposal.class     c ON c.id = cm.disposal_class_id
         LEFT JOIN disposal.authority a ON a.id = c.authority_id
        WHERE cm.document_type IS NULL AND cm.is_active`)
      .then((rows) => rows.map((r) => this.withPhrase(r)));
  }

  /**
   * NEVER SHOW A RAW CODE WHERE A SENTENCE WILL DO.
   *
   * The phrase is built on the SERVER, by the one phrase builder every screen
   * uses, and shipped ready to print. Two apps composing the same retention
   * sentence is two chances to write "0 years" where the authority said six
   * months — and the staff app and the API would then disagree on the screen a
   * council checks its legal instrument against.
   */
  private withPhrase(r: any) {
    if (!r?.classId) return { ...r, phrase: null, legs: [] };
    return {
      ...r,
      phrase: retentionPhrase({
        disposalAction: r.disposalAction, requiresReview: r.requiresReview,
        retentionYears: r.retentionYears, triggers: r.triggers, useEarliest: r.useEarliest,
      }),
      legs: triggerLines({ triggers: r.triggers }),
    };
  }
}

/* ===========================================================================
 * WHAT A PERSON TYPED, TURNED INTO SOMETHING POSTGRES CAN ANSWER.
 *
 * Shared by the classification search and the schedule-class search so the two
 * cannot come to different conclusions about what "450 12" means.
 *
 * Three things come out of it, any of which may be null:
 *
 *   numberPrefix  the leading NUMBER, upper-cased, spaces folded to dots, so
 *                 "450 12" and "450.12" are the same search. A records officer
 *                 reading a number off a file cover types it either way and
 *                 neither should be a dead end.
 *   tsAll         every word, ANDed, each with a prefix match, so "develop"
 *                 finds "development". This is the real search.
 *   tsAny         the same words ORed, for the fallback that only runs when
 *                 tsAll matched nothing at all.
 *
 * Purely numeric words are dropped from tsAny. '450' on its own is in the
 * ancestor text of every one of the 122 FA450 entries, so an OR that includes it
 * returns a third of the scheme ranked by nothing — and the one meaningful word
 * beside it is buried.
 * ========================================================================= */
export function classificationQuery(raw: string): {
  numberPrefix: string | null; ref: string | null; tsAll: string | null; tsAny: string | null;
} {
  const q = String(raw ?? '').trim();
  if (!q) return { numberPrefix: null, ref: null, tsAll: null, tsAny: null };

  /* A REFERENCE TYPED WHOLE — 'FA450-12.04'. The full-text parser turns that
   * into tokens a prefix query cannot reassemble ('12.04' is one numeric token,
   * so '12:*' misses it), and the result was a search for the schedule class a
   * person had in their hand returning every class in the authority. So a query
   * that looks like a reference — has a digit, has no spaces — is also matched
   * as a plain substring against the numbers. LIKE metacharacters are escaped
   * rather than stripped: a council's own scheme may contain an underscore. */
  const ref = /\d/.test(q) && !/\s/.test(q)
    ? q.toUpperCase().replace(/([\\%_])/g, '\\$1')
    : null;

  // The leading number, if the query starts with one. Everything after the first
  // non-numeric token is left to the word search.
  const numMatch = q.match(/^[0-9][0-9.\s-]*/);
  const numberPrefix = numMatch
    ? (numMatch[0].trim().replace(/\s+/g, '.').replace(/\.+$/, '').toUpperCase() || null)
    : null;

  /* to_tsquery is a PARSER, not a search box: a stray ':', '&' or '!' from a
   * class title is a syntax error thrown at a user mid-keystroke. So the words
   * are reduced to letters and digits here and the operators are ours alone —
   * the same reason the previous version escaped LIKE metacharacters. */
  const words = (q.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1);
  if (!words.length) return { numberPrefix, ref, tsAll: null, tsAny: null };

  /* A QUERY THAT IS NOTHING BUT A NUMBER IS A NUMBER SEARCH, and searching the
   * words of it as well is what used to drop 450.07.03 into the middle of a
   * search for "450.12" — '450' is in the ancestor text of 122 entries and '12'
   * turns up in a scope note somewhere. So the AND query is demoted to the
   * fallback slot, which only runs when the number prefix found nothing at all.
   * That keeps "450.12" clean AND still answers somebody who typed "12.04"
   * without the function number in front of it. */
  if (/^[0-9][0-9.\s-]*$/.test(q)) {
    return { numberPrefix, ref, tsAll: null, tsAny: words.map((w) => `${w}:*`).join(' & ') };
  }

  const tsAll = words.map((w) => `${w}:*`).join(' & ');
  const anyWords = words.filter((w) => !/^[0-9]+$/.test(w));
  const tsAny = anyWords.length ? anyWords.map((w) => `${w}:*`).join(' | ') : null;
  return { numberPrefix, ref, tsAll, tsAny };
}

/** What actually happened, in a sentence, rather than in the caller's memory of
 *  which checkbox they ticked. */
function buildSaveMessage(plan: any, written: number, resentenced: number, summary: any): string {
  const what = plan.cls
    ? `${plan.classification ? `${plan.classification.number} ${plan.classification.name} — ` : ''}${classRef(plan.cls.authority, plan.cls.classNo)}`
    : 'an EDRMS record type only';
  const parts = [`${written} record type${written === 1 ? '' : 's'} mapped to ${what}`];
  if (resentenced) parts.push(`${resentenced.toLocaleString('en-AU')} document(s) already filed were re-sentenced`);
  else if (summary.totals.records) parts.push('nothing already filed changed class');
  if (summary.totals.shorter || summary.totals.notComparable) {
    parts.push(`${(summary.totals.shorter + summary.totals.notComparable).toLocaleString('en-AU')} of them onto a shorter (or not-comparable) retention, which you confirmed`);
  }
  /* SAID OUT LOUD, BECAUSE A RECORDS MANAGER WILL GO LOOKING FOR THESE. They
   * mapped the type and some documents did not move; without a sentence naming
   * why, the only reading available is that the mapping half-worked. */
  if (summary.totals.outcomeHeld) {
    parts.push(`${summary.totals.outcomeHeld.toLocaleString('en-AU')} document(s) kept the class their file's outcome `
      + 'gave them — what happened to a record decides its class, and a type mapping does not override that');
  }
  return parts.join('; ') + '.';
}

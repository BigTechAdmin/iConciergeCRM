import { RECORD_COLUMNS } from '../storage/attachment-columns';
import { KNOWN_REGISTERS, registerLabel } from '../records/record-registers';

/* =============================================================================
 * EVERYWHERE A COUNCIL CAN SAY WHERE ITS RECORDS FILE — AND WHY IT IS DERIVED.
 *
 * ---- What a "record type" is here ------------------------------------------
 * Not a document type. A record type is the kind of BUSINESS RECORD a council
 * creates — an Illegal Dumping request, a Development Application, a Footpath
 * Dining permit. It is the thing a council decides about ONCE:
 *
 *     "a Development Application files at 450.12.01 and is sentenced under
 *      FA450-12.01"
 *
 * and then every DA inherits for ever, with nobody choosing anything. That is
 * the same decision a council with Content Manager fills in to say which CM
 * record type to capture into, which is why the EDRMS fields sit on the same
 * row (see db/migrations/0219).
 *
 * ---- What this file used to be, and what went wrong ------------------------
 * It was a hand-written list of THREE registers: service request types,
 * application types, permit types. Everything else a council stores documents
 * against — rates notices, property files, customer files, personnel and WHS
 * files, waste bookings, venue hire certificates, the knowledge base — could not
 * be mapped AT ALL. Those documents fell to `platform.record_class_map`'s
 * register default, which ships with no disposal class in it, so they were
 * sentenced under nothing and the mapping screen had no row a records manager
 * could even fill in. A records specialist put it plainly: "applications don't
 * have a mapping to the appropriate disposal/classification, same with rates
 * notices or any other module where documents/attachments might live."
 *
 * A LONGER hand-written list would have been the same defect with a later date
 * on it. The register that gets forgotten is the one filed nowhere, and nothing
 * about a hand-copied list can fail loudly when somebody forgets.
 *
 * ---- So the mappable set is DERIVED ----------------------------------------
 * `RECORDS_REGISTERS` below is built from the two lists that already have to be
 * right for a document to exist at all:
 *
 *   • storage/attachment-columns.ts — every place an uploaded file is stored,
 *     and (for the polymorphic tables) the register its rows land in;
 *   • records/record-registers.ts — the register codes those rows fold to, which
 *     is also the list the shipped class map must carry a fallback row for.
 *
 * Every register in that union gets a mapping route:
 *
 *   PER TYPE      where the register has a record-type concept — a service
 *                 request type, an application type, a permit type, a waste
 *                 booking type. The council maps each type, and the register
 *                 default catches the ones nobody has got to.
 *
 *   PER REGISTER  where it has none — property, customer, rate assessment,
 *                 hardship, asset, parcel, improvement, personnel, WHS,
 *                 timesheets, venue hire, the knowledge base. One decision for
 *                 the whole register, stored as the `type_key IS NULL` row of
 *                 disposal.type_sentence and resolved by
 *                 `disposal.class_for_register` (migration 0225).
 *
 * A register-level entry is GENERATED, not written down. Add a blob column to
 * attachment-columns.ts, or a register code to record-registers.ts, and it is
 * mappable the same day — and db/registercoveragetest.js FAILS if a records
 * register ever exists with no route, which is the assertion that keeps this
 * list from going short again. Writing a TYPED entry below is an improvement on
 * the register-level route a register gets for free, never a prerequisite.
 *
 * ---- Why a registry rather than a column per register ----------------------
 * db/migrations/0219 deliberately keyed disposal.type_sentence on
 * (entity_code, type_key) text instead of adding a `classification_id` column to
 * sr_request_type, da_application_type, permit_type and every register still to
 * come. A column per register is a migration per register for ever, and the
 * register somebody forgets is the one whose records are filed nowhere.
 *
 * ---- The `register` field, and why it matters ------------------------------
 * Each record type files documents into a records REGISTER
 * (apps/api/src/records/record-registers.ts), and that register's row in
 * platform.record_class_map is what a type with no mapping of its own falls back
 * to. Naming it here is what lets the screen say "unmapped — falls back to the
 * Service request default" rather than "unmapped", which is the difference
 * between a records manager knowing what is happening to those documents and
 * assuming the worst.
 * ===========================================================================*/

export type TypeRegister = {
  /**
   * Matches `disposal.type_sentence.entity_code` and the arms of
   * `disposal.record_type_of()` in migrations 0222/0225. Change one, change both.
   *
   * A TYPED register's code is its type table's name and always ends in `_type`
   * ('service_request_type'); a REGISTER-level entry's code is the register code
   * itself ('rate_assessment'). The two can therefore never collide in one
   * `entity_code` column — asserted by db/registercoveragetest.js rather than
   * merely hoped for, because a collision would make one register's mapping
   * silently govern another register's documents.
   */
  entityCode: string;
  /**
   * 'type'     — the council maps each record type of this register.
   * 'register' — the register has no type concept, so one mapping covers it.
   *
   * A screen needs to know which, because "Everything else — permit types" and
   * "Every document filed against a rate assessment" are different sentences and
   * only one of them is true of each.
   */
  kind: 'type' | 'register';
  /** What a person calls this kind of type. */
  label: string;
  /** Plural, for the overview's group heading. */
  pluralLabel: string;
  /** The records register its documents land in — the fallback's key. */
  register: string;
  /**
   * The types themselves. `key` is the type's own CODE rather than its uuid:
   * a code survives a re-seed and a cutover, reads as itself in the mapping
   * table, and is what a council's EDRMS consultant will ask for. A uuid in
   * `type_key` would make the mapping table unreadable and would not survive
   * being exported and re-imported into a second environment.
   *
   * `records` counts the business records of that type, so a records manager
   * can start with the type that has forty thousand of them rather than the one
   * with two.
   *
   * A REGISTER-level entry returns no rows — not because the query failed, but
   * because there is nothing to enumerate: the single decision for that register
   * is the `type_key IS NULL` mapping, which every caller already handles as the
   * register default. It is still a valid statement of the right SHAPE, because
   * the overview runs it like any other.
   */
  listSql: string;
  /** Where a person configures this, in words, for the empty state. */
  configuredAt: string;
  /**
   * ONE BUSINESS RECORD'S OWN TYPE, given `$1` = the record's id: one row of
   * `typeKey` / `typeLabel`, or none.
   *
   * Present on a TYPED register only. It is what lets the panel on a service
   * request or a development application say what that record is filed as
   * BEFORE anybody has attached a file to it — resolving the type from the
   * record's documents would answer nothing for a record that has none, which
   * is precisely the record whose officer wants to know what will happen to the
   * first one they upload.
   */
  recordTypeSql?: string;
  /**
   * The permission module whose `.view` lets somebody SEE what a record of this
   * register is filed as, beside `disposal.view`.
   *
   * A request officer looking at a service request should be able to read "this
   * is filed at 450.28.03 and destroyed 7 years after it is completed" without
   * holding the records manager's permissions — it is a fact about the record
   * already on their screen. NULL means only `disposal.view` opens it, which is
   * the safe default for a register whose module is not obvious.
   */
  permissionModule: string | null;
};

/* ---------------------------------------------------------------------------
 * THE REGISTERS THAT HAVE A RECORD TYPE.
 *
 * Hand-written, because each needs a real query over its own type table and
 * there is no honest way to derive "this register has a type concept" from a
 * schema. That is safe in the direction that matters: forgetting one here costs
 * a council PER-TYPE mapping and nothing else — the register still appears
 * below, still gets a register-level mapping, and its documents are still
 * sentenced. Forgetting a REGISTER is what used to happen, and cannot now.
 * ------------------------------------------------------------------------- */
const TYPED_REGISTERS: TypeRegister[] = [
  {
    entityCode: 'service_request_type',
    kind: 'type',
    label: 'Service request type',
    pluralLabel: 'Service request types',
    register: 'service_request',
    permissionModule: 'requests',
    configuredAt: 'Service Requests → Manage Request Types',
    recordTypeSql: `
      SELECT rt.code::text AS "typeKey", rt.name::text AS "typeLabel"
        FROM property.service_request s
        JOIN property.sr_request_type rt ON rt.id = s.type_id
       WHERE s.id = $1`,
    listSql: `
      SELECT t.code::text                              AS "typeKey",
             t.name::text                              AS "typeLabel",
             COALESCE(c.name, '')::text                AS "grouping",
             t.is_active                               AS "isActive",
             (SELECT count(*)::int FROM property.service_request s WHERE s.type_id = t.id) AS records
        FROM property.sr_request_type t
        LEFT JOIN property.sr_category c ON c.id = t.category_id
       ORDER BY t.name`,
  },
  {
    entityCode: 'application_type',
    kind: 'type',
    label: 'Planning application type',
    pluralLabel: 'Planning application types',
    register: 'planning_application',
    permissionModule: 'planning',
    configuredAt: 'Planning → Application Types',
    recordTypeSql: `
      SELECT dt.code::text AS "typeKey", dt.name::text AS "typeLabel"
        FROM property.da_application da
        JOIN property.da_application_type dt ON dt.id = da.type_id
       WHERE da.id = $1`,
    listSql: `
      SELECT t.code::text                              AS "typeKey",
             t.name::text                              AS "typeLabel",
             COALESCE(t.category, '')::text            AS "grouping",
             t.is_active                               AS "isActive",
             (SELECT count(*)::int FROM property.da_application a WHERE a.type_id = t.id) AS records
        FROM property.da_application_type t
       ORDER BY t.sort_order, t.name`,
  },
  {
    entityCode: 'permit_type',
    kind: 'type',
    label: 'Permit type',
    pluralLabel: 'Permit and approval types',
    register: 'permit',
    permissionModule: 'permits',
    configuredAt: 'Permits → Permit Types',
    recordTypeSql: `
      SELECT pt.code::text AS "typeKey", pt.name::text AS "typeLabel"
        FROM property.permit pm
        JOIN property.permit_type pt ON pt.id = pm.permit_type_id
       WHERE pm.id = $1`,
    listSql: `
      SELECT t.code::text                              AS "typeKey",
             t.name::text                              AS "typeLabel",
             COALESCE(t.category, '')::text            AS "grouping",
             t.is_active                               AS "isActive",
             (SELECT count(*)::int FROM property.permit p WHERE p.permit_type_id = t.id) AS records
        FROM property.permit_type t
       ORDER BY t.sort_order, t.name`,
  },
  {
    /* Waste bookings carry photographs (property.waste_attachment) and every
     * booking has a type — a mattress collection and an illegal-dumping clean-up
     * are not kept for the same reasons or for the same length of time. It was
     * mappable at register level only until this entry existed; the register
     * default still covers the types nobody has mapped. */
    entityCode: 'waste_booking_type',
    kind: 'type',
    label: 'Waste booking type',
    pluralLabel: 'Waste booking types',
    register: 'waste_booking',
    permissionModule: 'waste',
    configuredAt: 'Waste → Booking Types',
    recordTypeSql: `
      SELECT wt.code::text AS "typeKey", wt.name::text AS "typeLabel"
        FROM property.waste_booking wb
        JOIN property.waste_booking_type wt ON wt.id = wb.type_id
       WHERE wb.id = $1`,
    listSql: `
      SELECT t.code::text                              AS "typeKey",
             t.name::text                              AS "typeLabel",
             ''::text                                  AS "grouping",
             t.is_active                               AS "isActive",
             (SELECT count(*)::int FROM property.waste_booking b WHERE b.type_id = t.id) AS records
        FROM property.waste_booking_type t
       ORDER BY t.sort_order, t.name`,
  },
  {
    /* ====================================================================
     * A REPORT TO COUNCIL, MAPPED BY THE BODY IT WAS TABLED AT.
     *
     * ---- WHY THIS REGISTER CANNOT BE MAPPED AS A WHOLE -----------------
     *
     * `gov_report` arrived as a records register in the previous delivery and
     * got the only route a register with no type concept can have: ONE decision
     * for the whole register, the `type_key IS NULL` row read by
     * `disposal.class_for_register`. Seed 0124 wrote down what that decision
     * should be and, in the same breath, the one question it could not answer:
     *
     *   FA450-07.01 "Council and sub committees of Council" is required as State
     *   archives and its own note sets the limit — "A sub-committee of Council
     *   is comprised of Council members only." A body with community members on
     *   it is not a sub committee of Council by that sentence, and FA450-07.00's
     *   scope note redirects it to GA28-01 COMMITTEES, where the disposition
     *   ranges from required as State archives (advisory and consultative,
     *   GA28-01.00.08) down to destroy 5 years after the completed date
     *   (internal and operational, GA28-01.00.07).
     *
     * A council with both kinds of body therefore has TWO answers about one
     * register, and a register-level mapping has room for one: one row per
     * entity code, enforced by `uq_type_sentence_default`. Whichever answer the
     * council chose would silently govern the other kind of body — and in one
     * direction that means destroying a business paper required as a State
     * archive.
     *
     * ---- SO IT IS TYPED, AND THE TYPE IS THE BODY ----------------------
     *
     * The product already has the shape that fits. A record type here is "the
     * kind of BUSINESS RECORD a council creates", decided once, after which
     * every record of that kind inherits for ever with nobody choosing anything.
     * A report's body class is exactly that: a council decides once that reports
     * to a councillor-only sub committee are FA450-07.01 and reports to a
     * community advisory committee are GA28-01.00.08, and every report to every
     * such body follows, including bodies constituted next year.
     *
     * migration 0277 gives `property.committee` the two facts the authorities
     * ask about (is every member a councillor, and where they are not, which
     * GA28-01 shape the body is), enumerates the eight resulting body classes in
     * `property.gov_body_class`, and resolves a report's documents to one of them
     * in `disposal.record_type_of`. Nothing in type-mapping.service.ts, the
     * overview, the bulk assignment, the shortening check or the re-sentence path
     * is special-cased: they all read `listSql`.
     *
     * ---- WHAT THIS ENTRY DOES TO THE REGISTER-LEVEL ROUTE --------------
     *
     * It replaces it. `TYPE_REGISTERS` below builds a register-level entry only
     * for registers no typed entry covers, so from here on `gov_report` appears
     * on the mapping screen once, per body class, and not twice. Section 6 of
     * migration 0277 moves a register-level row a council may already hold onto
     * this entity code's DEFAULT, whose scope is identical ("every report whose
     * body class nobody has mapped"), so no decision a council made is lost and
     * no row is left live but invisible.
     *
     * ---- AN UNANSWERED COMPOSITION IS NOT A TYPE HERE ------------------
     *
     * Deliberately. `listSql` returns the eight DETERMINATE body classes and
     * nothing for a committee whose composition has not been recorded, because
     * `disposal.record_type_of` returns no row for those documents at all: they
     * resolve to nothing, are counted as unmapped, and cannot be sentenced.
     * Listing "composition not recorded" as a mappable type would be worse than
     * silent — it would inherit this entity's default the moment a council set
     * one, so the screen would call it mapped while the sentencing pass left it
     * alone, which is the one disagreement db/typemappingtest.js exists to catch.
     * Where that gap IS reported is the committee register, the committee record,
     * the overview's count of documents that resolve to nothing, and the cutover
     * checklist.
     *
     * `configuredAt` is Governance -> Committees and not this screen, because
     * that is where the fact a body class is derived FROM is recorded, and a
     * council cannot use half of this by mapping alone.
     * ================================================================== */
    entityCode: 'gov_report_body_type',
    kind: 'type',
    label: 'Body a report is made to',
    pluralLabel: 'Bodies a report is made to',
    register: 'gov_report',
    permissionModule: 'governance',
    configuredAt: 'Governance → Committees (each committee’s composition is recorded there first)',
    recordTypeSql: `
      SELECT b.code::text AS "typeKey", b.label::text AS "typeLabel"
        FROM property.gov_body_class b
       WHERE b.code = property.gov_report_body_class($1)`,
    /* `records` counts the REPORTS resolving to each body class, not the
     * committees: the promise this column makes everywhere else is "this many
     * business records inherit this decision", and a council with one busy
     * advisory committee and eleven dormant ones should start with the busy one.
     * ONE grouped pass rather than a subquery per row, because the resolution is
     * a function call and eight of those over gov_report is eight scans.
     *
     * A report not yet listed on a meeting falls into NO group, which is correct:
     * nobody yet knows which body it will go to. The overview counts it as a
     * document that resolves to nothing, which is the honest place for it. */
    listSql: `
      WITH tabled AS (
        SELECT property.gov_body_class_of(m.committee_id) AS code, count(*)::int AS n
          FROM property.gov_report r
          JOIN property.gov_meeting m ON m.id = r.meeting_id
         GROUP BY 1)
      SELECT b.code::text                              AS "typeKey",
             b.label::text                             AS "typeLabel",
             (CASE WHEN b.composition IS NULL              THEN 'No committee'
                   WHEN b.composition = 'councillors_only' THEN 'Councillors only'
                   ELSE 'Not councillors only' END)::text  AS "grouping",
             b.is_active                               AS "isActive",
             COALESCE(t.n, 0)                          AS records
        FROM property.gov_body_class b
        LEFT JOIN tabled t ON t.code = b.code
       ORDER BY b.sort_order, b.label`,
  },
];

/**
 * EVERY REGISTER A DOCUMENT CAN LAND IN, from the two lists that already have to
 * be right for one to be stored and described at all.
 *
 * `RECORD_COLUMNS[].records.register` is each blob column's own register (and
 * the fallback for a polymorphic row); `KNOWN_REGISTERS` is every code those
 * polymorphic rows fold to. Neither alone is the whole answer — the first misses
 * rate assessments and customers, which arrive through property.attachment's
 * `entity_code`; the second is a vocabulary rather than a list of storage — so
 * it is the union, and a register missing from BOTH cannot hold a described
 * document.
 */
export const RECORDS_REGISTERS: string[] = [...new Set([
  ...RECORD_COLUMNS.map((c) => c.records.register),
  ...KNOWN_REGISTERS,
])].sort();

/**
 * Which permission module owns a register, for the "may I see what this record
 * is filed as" check. A register not named here opens on `disposal.view` alone.
 *
 * Deliberately NOT derived: a permission decision is a decision, and guessing a
 * module name out of a register code would fail OPEN the day the guess was
 * wrong.
 */
const REGISTER_MODULES: Record<string, string> = {
  property: 'property', parcel: 'property', improvement: 'property',
  rate_assessment: 'rates', hardship_application: 'rates',
  customer: 'customers',
  complaint: 'complaints',
  permit: 'permits',
  infringement: 'infringements',
  animal: 'animals',
  order: 'orders',
  premises: 'health',
  pool: 'poolfire',
  fire_safety_building: 'poolfire',
  planning_application: 'planning',
  service_request: 'requests',
  asset: 'assets',
  waste_booking: 'waste',
  venue_booking: 'venue',
  knowledge_base: 'kb',
  hr_employee: 'people', hr_position: 'people', hr_approval: 'people',
  whs_incident: 'people', timesheet: 'people',
  /* FINANCE AND PROCUREMENT. Two modules, seven registers, and the module's
   * `.view` IS the whole of the read rule for every one of them — checked against
   * each module's own detail route rather than assumed. The long form is in
   * ENTITY_ACCESS in attachments/attachments.controller.ts. Naming them here is
   * what lets the finance officer who raised the bill see what happens to the
   * supplier's invoice, instead of the file view and the Records panel falling
   * back to `disposal.view` and shutting them out of their own records. */
  ar_invoice: 'finance', ap_invoice: 'finance', pcard_txn: 'finance', gl_journal: 'finance', job: 'jobs',
  purchase_requisition: 'procurement', purchase_order: 'procurement',
  procurement_tender: 'procurement', procurement_contract: 'procurement',
  /* THE THREE REGISTERS. All four belong to the `registers` module, and the
   * module's `.view` IS the whole of the read rule for three of them: nothing
   * in the registers module restricts one grave, one right or one lease against
   * another. The LEGAL DOCUMENT register is the exception and the record-level
   * rule is applied on top of this one by the routes: every legal route, the
   * read included, additionally requires `registers.legal`, which is why
   * naming the module here is necessary and not sufficient. The long form is in
   * ENTITY_ACCESS in attachments/attachments.controller.ts. */
  cemetery_interment: 'registers', cemetery_right: 'registers',
  lease_agreement: 'registers', legal_document: 'registers',
  /* Developer contributions (0461): planning.view is the whole read rule. */
  planning_agreement: 'planning', contribution_security: 'planning',
  /* Community grants (0504): community.view is the whole read rule. */
  grant_application: 'community',
  sg_application: 'venue',
  /* A REPORT TO COUNCIL. `governance` owns it, and this is the one register in
   * this map where the module's `.view` is NOT the whole of the read rule: a
   * report is readable by its author, a contributor, an approver or a wide
   * governance permission, and a confidential one additionally needs
   * governance.confidential. That record-level rule is applied on top of this
   * one, by the routes, from records/register-record-rules.ts. Naming the module
   * here is still necessary and still right: without it the mapping screen, the
   * file view and the Records panel would all fall back to `disposal.view` only,
   * so the governance officer who writes the report could not see what happens to
   * its documents. */
  gov_report: 'governance',
  /* OUTGOING CORRESPONDENCE IS DELIBERATELY ABSENT FROM THIS MAP, and that is
   * written down here because an absence in this file is otherwise
   * indistinguishable from somebody not having got to it.
   *
   * There is no communications module permission to name. `property.communication`
   * is one polymorphic timeline written by six modules, and every request against
   * it — the list, the stored copy, the attachment download, the delete — is gated
   * by the permission module of the ENTITY the row concerns, out of ENTITY_MODULE
   * in communications/communications.controller.ts, which REFUSES an entity code it
   * has no entry for rather than defaulting to `customers`. Writing `customers`
   * here would be a guess, and this file's own rule is that guessing a module out
   * of a register code fails OPEN the day the guess is wrong. It would also hand
   * `canFile` to anybody holding `customers.edit`, drawing an upload control for a
   * register that has no uploader at all.
   *
   * So the file view and the Records panel for this register open on
   * `disposal.view` — the records officer, who is the person this register exists
   * for — and on nothing else. The bytes do not move with them: the only route that
   * serves an archived attachment is scoped through the timeline entry, on the
   * owning module's permission, and it is not reachable from a register code (see
   * `downloadPath: null` in storage/attachment-columns.ts). Nothing about this
   * register is a second path to a resident's correspondence. */
};

/**
 * WHICH MODULE'S `.view` / `.edit` OPENS A RECORD OF THIS REGISTER.
 *
 * Exported because the same decision now answers three questions that must not
 * be allowed to disagree: may this person SEE what the record is filed as, may
 * they open its FILE, and may they attach a document to a part of it. Three
 * copies of one permission map is how a part becomes attachable by somebody who
 * cannot open the record it is on.
 *
 * Still not derived, for the reason above: guessing a module name out of a
 * register code fails OPEN the day the guess is wrong. A register not named
 * returns null, and every caller treats that as "the records permissions only".
 */
export function moduleForRegister(register: string): string | null {
  const k = String(register ?? '').trim().toLowerCase();
  return REGISTER_MODULES[k] ?? null;
}

/**
 * Where a person goes to look at a record of this register, for the empty state
 * on the mapping screen — which is otherwise a dead end: "nothing to configure"
 * with no hint of where these documents come from.
 */
const REGISTER_SCREENS: Record<string, string> = {
  property: 'Property → Properties', parcel: 'Property → Parcels',
  improvement: 'Property → Improvements',
  rate_assessment: 'Rates → Assessments', hardship_application: 'Rates → Hardship',
  customer: 'Customers', asset: 'Assets', complaint: 'Complaints and Feedback',
  venue_booking: 'Venue Hire → Bookings', knowledge_base: 'Knowledge Base',
  hr_employee: 'Organisation → Employees', hr_position: 'Organisation → Positions',
  hr_approval: 'Organisation → Approvals', whs_incident: 'WHS → Incidents',
  timesheet: 'Payroll → Timesheets',
  ar_invoice: 'Finance → Receivables → Invoices',
  ap_invoice: 'Finance → Payables → Bills',
  pcard_txn: 'Finance → Purchasing Cards → Transactions',
  job: 'Job Costing → Jobs',
  gl_journal: 'Finance → Journals',
  purchase_requisition: 'Procurement → Requisitions',
  purchase_order: 'Procurement → Purchase Orders',
  procurement_tender: 'Procurement → Tenders & Quotes',
  procurement_contract: 'Procurement → Contracts Register',
  cemetery_interment: 'Registers → Cemetery → Interments',
  cemetery_right: 'Registers → Cemetery → Rights of burial',
  infringement: 'Infringements → Penalty Notices',
  animal: 'Companion Animals → Animal Register',
  order: 'Orders & Notices → Register',
  premises: 'Food & Health Inspections → Premises',
  pool: 'Pool & Fire Safety → Pools',
  fire_safety_building: 'Pool & Fire Safety → Fire Safety Register',
  lease_agreement: 'Registers → Leases and licences',
  legal_document: 'Registers → Legal documents',
  planning_agreement: 'Developer Contributions → Planning Agreements',
  contribution_security: 'Developer Contributions → Securities',
  grant_application: 'Community Engagement → Grant Applications',
  sg_application: 'Venue Hire → Sportsground Seasons',
  /* The archive is not configured anywhere and has no screen of its own: it is
   * written by the one door every email leaves through, and a person reaches one
   * of its messages from the resident's Communications timeline. So that is what
   * the empty state says, because "Administration → Records Mapping" — the
   * fallback — would send a records manager looking for a setting that does not
   * exist. What IS configurable about it is the horizon
   * (SENT_MESSAGE_RETENTION_DAYS), and db/seed/0127 says so where it matters. */
  outgoing_correspondence: 'Customers → a resident’s Communications timeline',
  /* Kept, and no longer reached: `gov_report` is a TYPED register now (mapped per
   * body a report is made to), so `registerLevelEntry` is never built for it. It
   * stays because this map answers "where does a person go to look at a record of
   * this register", which is still Governance -> Reports and is still true, and
   * because the day somebody adds a register-level route back the answer should
   * already be here rather than defaulting to the mapping screen itself. */
  gov_report: 'Governance → Reports',
};

/**
 * A register with no record TYPE, as a mappable entry.
 *
 * `listSql` returns no rows ON PURPOSE, in SQL that is still of the right shape,
 * so the overview's per-register query runs unchanged and an empty result reads
 * as "there is nothing to enumerate here" rather than as a query that failed.
 * The single decision for such a register is the `type_key IS NULL` mapping —
 * the register default — which every caller already understands.
 */
function registerLevelEntry(code: string): TypeRegister {
  const label = registerLabel(code);
  return {
    entityCode: code,
    kind: 'register',
    label: `${label} documents`,
    pluralLabel: `${label} documents`,
    register: code,
    permissionModule: REGISTER_MODULES[code] ?? null,
    configuredAt: REGISTER_SCREENS[code] ?? 'Administration → Records Mapping',
    listSql: `
      SELECT NULL::text  AS "typeKey",
             NULL::text  AS "typeLabel",
             ''::text    AS "grouping",
             true        AS "isActive",
             0::int      AS records
       WHERE false`,
  };
}

/**
 * THE MAPPABLE SET. Typed registers first — they are what a council configures
 * type by type — then a register-level entry for every records register no typed
 * register already covers.
 *
 * Nothing filters this list down. A register appearing here with no mapping is
 * one a council can SEE and fix; a register missing from here is one whose
 * documents are sentenced by nobody and reported by nothing, which is the defect
 * this file was rewritten to make impossible.
 */
export const TYPE_REGISTERS: TypeRegister[] = [
  ...TYPED_REGISTERS,
  ...RECORDS_REGISTERS
    .filter((r) => !TYPED_REGISTERS.some((t) => t.register === r))
    .map(registerLevelEntry),
];

export function typeRegister(entityCode: string): TypeRegister | null {
  const k = String(entityCode ?? '').trim().toLowerCase();
  return TYPE_REGISTERS.find((r) => r.entityCode === k) ?? null;
}

export const TYPE_ENTITY_CODES = TYPE_REGISTERS.map((r) => r.entityCode);

/**
 * How a register can be mapped — the typed entry where there is one, and the
 * register-level entry otherwise.
 *
 * An EMPTY array means a records register with no route at all, which
 * db/registercoveragetest.js treats as a failure exactly as db/recordsexporttest
 * .js treats a blob column that says nothing about whether its files are
 * records: the alternative to an empty list of unmappable registers is an
 * INVISIBLE one.
 */
export function routesForRegister(register: string): TypeRegister[] {
  const k = String(register ?? '').trim().toLowerCase();
  return TYPE_REGISTERS.filter((r) => r.register === k);
}

/** Records registers with NO way to map them. Empty, and meant to stay empty. */
export const UNMAPPABLE_REGISTERS: string[] =
  RECORDS_REGISTERS.filter((r) => routesForRegister(r).length === 0);

/**
 * The query that answers "what type is THIS record", for a typed register.
 *
 * Returns null for a register-level entry, which is the honest answer: a rate
 * assessment has no record type, and inventing one would put a heading on a
 * panel that says nothing.
 */
export function recordTypeSqlFor(entityCode: string): string | null {
  return typeRegister(entityCode)?.recordTypeSql ?? null;
}

import { KNOWN_REGISTERS, normaliseRegister } from './record-registers';

/* =============================================================================
 * EVERY KIND OF THING THAT CAN BE RAISED ON A FILE.
 *
 * ========================= WHAT A FILE IS, AND WHY ===========================
 *
 * A council with an EDRMS gets one thing from it above all others: a CONTAINER.
 * A development application is not a row with four documents stapled to it — it
 * is a FILE, and the lodged plans, the owner's consent, six referral responses,
 * the neighbour submissions, the notification letters, the inspection reports and
 * the determination are records ON that file. Without an EDRMS, LGERP has to be
 * the container, and a records specialist asked the question that way round:
 *
 *      "there may be all sorts of documents that are raised against that
 *       development application. All of them need to be registered correctly in
 *       the records tab, but also must sit within that development application…
 *       how do they access those documents if they don't have an existing EDRMS
 *       where there is integration?"
 *
 * ==================== WHY A LIST HERE AND NOT A UNION THERE ==================
 *
 * The trap this file exists to avoid is not the missing tab. It is the tab that
 * shows `property.attachment WHERE entity_code = 'planning_application'` and
 * nothing else: the referral response lives on `da_referral`, the submission on
 * `da_submission`, the inspection report on `da_inspection`. An officer would
 * open the file, see four documents, and believe that was the file. That is how a
 * council answers a subpoena incompletely and does not know it — and the screen
 * looks perfect either way, which is what makes it dangerous.
 *
 * So containment is DATA, in exactly one place, the way storage/attachment-
 * columns.ts is the one place a blob column exists. Adding a sub-object is one
 * entry here; it is not an edit to a UNION nobody remembers, and it cannot be
 * half-done, because:
 *
 *   • `records.file_parent` is seeded from this list (FileRegistryService), so
 *     the database's walk and this list cannot disagree;
 *   • the attachments controller derives what it will ACCEPT from this list, so
 *     a part becomes attachable and authorised by appearing here;
 *   • db/recordfiletest.js asserts the completeness property — every entity a
 *     document can be attached to either IS a file or resolves to one — so a
 *     part added to the controller and forgotten here fails the gate rather than
 *     producing a document that is on no file at all.
 *
 * That last one is the assertion that stops this rotting. Everything else is
 * derivation hanging off it.
 *
 * ============ WHAT IS DELIBERATELY *NOT* A PART, AND WHY =====================
 *
 * A sub-object earns an entry when a document can genuinely be raised on it and
 * belongs on the parent's file. Three kinds of row are deliberately left out:
 *
 *   JOIN ROWS. `da_application_property` links an application to a lot. Nobody
 *     attaches a document to a link; the document is on the application.
 *
 *   EVENT / HISTORY ROWS. `da_status_history`, `venue_booking_event`,
 *     `sr_status_history`. These are the audit trail OF the file, not records on
 *     it. A document proving why a status changed belongs on the file itself.
 *
 *   RECORDS THAT ARE THEIR OWN FILE. `hardship_application` has an
 *     `assessment_id` and could technically be modelled as a part of a rate
 *     assessment. It is not, and that is a records decision rather than a
 *     shortcut: a hardship file carries income statements and medical
 *     certificates, which record-metadata marks 'confidential' precisely because
 *     they are not ordinary rating correspondence. Folding it into the assessment
 *     would put a resident's medical certificate in front of every officer who
 *     can open a rates file. It is its own register, with its own mapping, and it
 *     stays one.
 * ===========================================================================*/

export interface FilePart {
  /**
   * The entity_code a document is attached UNDER — the value in
   * `property.attachment.entity_code`, and the `child_entity` key of
   * `records.file_parent`.
   *
   * It is the child TABLE's name without its schema, always, and never a
   * register code and never anything ending in '_type'. Those two shapes are
   * already spoken for: a register code is what `disposal.type_sentence` keys a
   * register-level mapping on, and a '_type' code is what it keys a per-type
   * mapping on (see disposal/type-registry.ts). A collision would make one
   * register's mapping silently govern another's documents.
   */
  childEntity: string;
  /** Schema-qualified table the part lives in. */
  childTable: string;
  /** The column on it naming its parent. */
  parentIdCol: string;
  /** What the parent is — a register code, or another part's `childEntity`. */
  parentEntity: string;
  /** What a person calls one of these. */
  label: string;
  /**
   * How the file view describes what RAISED the document — the "Raised on"
   * column. It is read next to a file name by somebody who has never seen this
   * screen before, so it is a noun phrase in a records officer's words
   * ("Referral response"), not a table name and not a verb.
   */
  partLabel: string;
  /**
   * A SQL expression over the child row, aliased `c`, naming this PARTICULAR
   * part. Six documents all labelled "Referral response" are six rows an officer
   * cannot tell apart; "Referral response — NSW Rural Fire Service" is a file.
   *
   * `null` where the row carries nothing a person would recognise — an honest
   * absence, shown as the label alone rather than as an invented string.
   *
   * It is interpolated into dynamic SQL by `records.file_members`, and the
   * column it is stored in carries a CHECK refusing a semicolon or a comment
   * marker. Keep these to plain column references and COALESCE.
   */
  partNameExpr: string | null;
}

/* ---------------------------------------------------------------------------
 * THE PARTS.
 *
 * Grouped by the file they belong to, which is also the order a person would
 * read them in.
 * ------------------------------------------------------------------------- */
export const FILE_PARTS: FilePart[] = [
  /* ---- A DEVELOPMENT APPLICATION -----------------------------------------
   * The most document-heavy record a council keeps, and the one the gap was
   * found on. Nine parts, and every one of them is a real pile of paper in a
   * real DA file. */
  {
    childEntity: 'da_referral', childTable: 'property.da_referral',
    parentIdCol: 'application_id', parentEntity: 'planning_application',
    label: 'Referral', partLabel: 'Referral response',
    // The agency, which is the only thing that tells six referrals apart.
    partNameExpr: `COALESCE(NULLIF(c.body_name, ''), c.kind)`,
  },
  {
    childEntity: 'da_submission', childTable: 'property.da_submission',
    parentIdCol: 'application_id', parentEntity: 'planning_application',
    label: 'Submission', partLabel: 'Submission',
    // A submission is usually FROM A MEMBER OF THE PUBLIC, so the name here is
    // staff information and nothing else. It reaches exactly one screen — the
    // file view, behind the planning module's own view permission — and no
    // resident-facing route reads any of this. db/recordfiletest.js asserts a
    // portal session cannot reach the file endpoint at all.
    partNameExpr: `COALESCE(NULLIF(c.submitter_name, ''), c.kind)`,
  },
  {
    childEntity: 'da_inspection', childTable: 'property.da_inspection',
    parentIdCol: 'application_id', parentEntity: 'planning_application',
    label: 'Inspection', partLabel: 'Inspection report',
    partNameExpr: `COALESCE(NULLIF(c.inspection_type, ''), 'Inspection')`,
  },
  {
    childEntity: 'da_condition', childTable: 'property.da_condition',
    parentIdCol: 'application_id', parentEntity: 'planning_application',
    label: 'Condition', partLabel: 'Condition',
    partNameExpr: `COALESCE(NULLIF(c.condition_number, ''), NULLIF(c.title, ''))`,
  },
  {
    childEntity: 'da_checklist_item', childTable: 'property.da_checklist_item',
    parentIdCol: 'application_id', parentEntity: 'planning_application',
    label: 'Lodgement requirement', partLabel: 'Lodgement requirement',
    // The lodged plans, the owner's consent, the BASIX certificate, the survey.
    // This is where most of a DA's paper actually arrives, which is why the
    // checklist is a part rather than a tick-box list.
    partNameExpr: `NULLIF(c.label, '')`,
  },
  {
    childEntity: 'da_appeal', childTable: 'property.da_appeal',
    parentIdCol: 'application_id', parentEntity: 'planning_application',
    label: 'Appeal', partLabel: 'Appeal',
    partNameExpr: `COALESCE(NULLIF(c.court_reference, ''), c.appeal_type)`,
  },
  {
    childEntity: 'da_breach', childTable: 'property.da_breach',
    parentIdCol: 'application_id', parentEntity: 'planning_application',
    label: 'Breach', partLabel: 'Compliance',
    partNameExpr: `COALESCE(NULLIF(c.breach_type, ''), 'Breach')`,
  },
  /* THE ONE PART THAT IS A PART OF A PART.
   *
   * A notice is issued about a BREACH, not about the application, and a breach
   * normally produces several over its life — a notice of intention, then the
   * order, then a penalty notice — each served on its own parties on its own
   * date. Hanging the notice off the application instead would have flattened
   * that: an officer looking at a file with five enforcement documents on it
   * could not say which breach any of them was about.
   *
   * The descent handles it. `records.file_members` walks breadth-first to a depth
   * of eight, so these come back at depth 2, and `records.file_of` still resolves
   * them UP to the development application. That second walk is what makes a
   * served-notice document inherit the DA's own disposal mapping — 0227 resolves
   * a part through file_of BEFORE asking what it is — so enforcement paper is
   * sentenced by the decision a council already made about development
   * applications rather than falling into a register called 'da_breach_notice'
   * that nothing can ever answer for.
   *
   * The part is named by the notice's REFERENCE and not by who it was served on.
   * The served party is on the document, which is the entire point of the
   * document; but the "Raised on" column is a list header read by everybody with
   * the module's view permission, and a person's name does not have to be in a
   * list header to be findable.
   */
  {
    childEntity: 'da_breach_notice', childTable: 'property.da_breach_notice',
    parentIdCol: 'breach_id', parentEntity: 'da_breach',
    label: 'Notice', partLabel: 'Notice served',
    partNameExpr: `COALESCE(NULLIF(c.reference, ''), c.notice_type)`,
  },
  {
    childEntity: 'da_party', childTable: 'property.da_party',
    parentIdCol: 'application_id', parentEntity: 'planning_application',
    label: 'Party', partLabel: 'Party',
    // The owner's consent and an authority to act are filed against the PARTY
    // they came from, which is what makes them checkable years later.
    partNameExpr: `COALESCE(NULLIF(c.name, ''), c.role)`,
  },
  {
    childEntity: 'da_fee', childTable: 'property.da_fee',
    parentIdCol: 'application_id', parentEntity: 'planning_application',
    label: 'Fee', partLabel: 'Fee',
    partNameExpr: `NULLIF(c.description, '')`,
  },

  /* ---- A PERMIT OR APPROVAL ----------------------------------------------- */
  {
    childEntity: 'permit_condition', childTable: 'property.permit_condition',
    parentIdCol: 'permit_id', parentEntity: 'permit',
    label: 'Condition', partLabel: 'Condition',
    // Numbered with an integer here and with text on a development application.
    // `records.file_members` casts the result, but NULLIF has to be given two
    // things of the same type before it can compare them.
    partNameExpr: `NULLIF(c.condition_number::text, '')`,
  },
  {
    childEntity: 'permit_inspection', childTable: 'property.permit_inspection',
    parentIdCol: 'permit_id', parentEntity: 'permit',
    label: 'Inspection', partLabel: 'Inspection report',
    partNameExpr: `COALESCE(NULLIF(c.inspection_type, ''), 'Inspection')`,
  },
  {
    childEntity: 'permit_fee', childTable: 'property.permit_fee',
    parentIdCol: 'permit_id', parentEntity: 'permit',
    label: 'Fee', partLabel: 'Fee',
    partNameExpr: `NULLIF(c.description, '')`,
  },

  /* ---- A RATE ASSESSMENT --------------------------------------------------
   * The register the same records specialist named first ("rates notices"). A
   * notice, an objection, an arrangement and a recovery step each generate paper
   * and each belongs on the assessment's file, not in four separate places. */
  {
    childEntity: 'rate_notice', childTable: 'property.rate_notice',
    parentIdCol: 'assessment_id', parentEntity: 'rate_assessment',
    label: 'Rate notice', partLabel: 'Rate notice',
    partNameExpr: `NULLIF(c.notice_number, '')`,
  },
  {
    childEntity: 'rate_dispute', childTable: 'property.rate_dispute',
    parentIdCol: 'assessment_id', parentEntity: 'rate_assessment',
    label: 'Objection', partLabel: 'Objection or dispute',
    partNameExpr: `COALESCE(NULLIF(c.dispute_type, ''), 'Objection')`,
  },
  {
    childEntity: 'payment_arrangement', childTable: 'property.payment_arrangement',
    parentIdCol: 'assessment_id', parentEntity: 'rate_assessment',
    label: 'Arrangement', partLabel: 'Payment arrangement',
    partNameExpr: `COALESCE(NULLIF(c.reference, ''), c.kind)`,
  },
  {
    childEntity: 'recovery_action', childTable: 'property.recovery_action',
    parentIdCol: 'assessment_id', parentEntity: 'rate_assessment',
    label: 'Recovery action', partLabel: 'Recovery action',
    partNameExpr: `NULLIF(c.stage, '')`,
  },

  /* ---- A WHS INCIDENT ----------------------------------------------------- */
  {
    childEntity: 'whs_action', childTable: 'property.whs_action',
    parentIdCol: 'incident_id', parentEntity: 'whs_incident',
    label: 'Corrective action', partLabel: 'Corrective action',
    partNameExpr: `NULLIF(c.title, '')`,
  },

  /* ---- AN ASSET ----------------------------------------------------------- */
  {
    childEntity: 'asset_component', childTable: 'property.asset_component',
    parentIdCol: 'asset_id', parentEntity: 'asset',
    label: 'Component', partLabel: 'Component',
    partNameExpr: `NULLIF(c.name, '')`,
  },
  {
    childEntity: 'asset_work_order', childTable: 'property.asset_work_order',
    parentIdCol: 'asset_id', parentEntity: 'asset',
    label: 'Work order', partLabel: 'Work order',
    partNameExpr: `NULLIF(c.wo_number, '')`,
  },

  /* ---- A PURCHASE ORDER ---------------------------------------------------
   * The delivery docket. It arrives on a pallet with the goods, it is what the
   * storeman signs, and it is the document that proves a three-way match: the
   * order, the receipt and the supplier's invoice. It belongs on the ORDER's
   * file and not on a file of its own, because nobody ever asks for a goods
   * receipt by number without already holding the order. */
  {
    childEntity: 'goods_receipt', childTable: 'property.goods_receipt',
    parentIdCol: 'po_id', parentEntity: 'purchase_order',
    label: 'Goods receipt', partLabel: 'Delivery docket',
    partNameExpr: `COALESCE(NULLIF(c.docket_ref, ''), c.grn_number)`,
  },

  /* ---- A TENDER -----------------------------------------------------------
   * What a tenderer actually submitted. A part rather than a file for the same
   * reason a submission on a development application is: it is read in the
   * context of the thing it responds to, and the evaluation reads all of them
   * together.
   *
   * THESE ARE COMMERCIAL-IN-CONFIDENCE AND THE PART NAME IS THE TENDERER'S NAME,
   * which is staff information until the award is published. It reaches exactly
   * one screen, the file view, behind the procurement module's own view
   * permission, and no resident-facing route reads any of it — the same property
   * db/recordfiletest.js already asserts for a planning submission. */
  {
    childEntity: 'procurement_tender_response', childTable: 'property.procurement_tender_response',
    parentIdCol: 'tender_id', parentEntity: 'procurement_tender',
    label: 'Tender response', partLabel: 'Tender response',
    partNameExpr: `NULLIF(c.supplier_name, '')`,
  },
];

/** Every entity code that is a PART of something. */
export const PART_ENTITIES: string[] = FILE_PARTS.map((p) => p.childEntity);

const BY_CHILD = new Map(FILE_PARTS.map((p) => [p.childEntity, p]));

/** The parts that hang directly off one file or part. */
export function partsOf(entity: string): FilePart[] {
  const k = normaliseRegister(entity, '');
  return FILE_PARTS.filter((p) => p.parentEntity === k);
}

/** Is this entity code one this product will accept a document against? */
export function isPartEntity(entity: string): boolean {
  return BY_CHILD.has(String(entity ?? '').trim().toLowerCase());
}

/**
 * THE TYPESCRIPT HALF OF `records.file_of` — the REGISTER a part's documents
 * belong to, without touching the database.
 *
 * The SQL function has to read rows because it resolves a particular record's
 * parent ID. Naming the register needs no rows at all: `parentEntity` is static,
 * so walking it is a lookup in this list. That matters at the one point where
 * there is no id to walk yet — describing a document AS IT IS UPLOADED
 * (attachments.service.ts). A referral response captured under a register
 * literally called 'da_referral' would be described, counted and exported in a
 * register no council has ever been offered a mapping for.
 *
 * Bounded by the same eight hops as `records.file_of`, and for the same reason:
 * a cycle in this list must stop rather than spin, and reaching the bound means
 * the list is wrong.
 */
export function fileRegisterOf(entity: string): string {
  let cur = normaliseRegister(entity, '');
  for (let hops = 0; hops < 8; hops++) {
    const part = BY_CHILD.get(cur);
    if (!part) break;
    cur = normaliseRegister(part.parentEntity, part.parentEntity);
  }
  return cur;
}

/**
 * EVERY ENTITY A DOCUMENT CAN BE ATTACHED TO, and what it resolves to.
 *
 * The completeness set. `KNOWN_REGISTERS` is every register a document can land
 * in; `PART_ENTITIES` is every sub-object one can be raised on. Each entry says
 * whether it IS a file (`isFile`) or resolves to one, and which.
 *
 * db/recordfiletest.js walks this and fails if any entry resolves to something
 * that is not a records register — which is the state where a document exists,
 * is stored, is encrypted, is described, and is on no file anybody can open.
 */
export const ATTACHABLE_ENTITIES: Array<{ entity: string; isFile: boolean; file: string }> = [
  ...KNOWN_REGISTERS.map((r) => ({ entity: r, isFile: true, file: r })),
  ...PART_ENTITIES.map((e) => ({ entity: e, isFile: false, file: fileRegisterOf(e) })),
];

/** Parts whose walk does not end at a records register — empty, and meant to
 *  stay empty, for the same reason UNDECIDED_COLUMNS is. The alternative to an
 *  empty list of orphaned parts is an invisible one. */
export const UNFILED_PART_ENTITIES: string[] =
  ATTACHABLE_ENTITIES.filter((e) => !KNOWN_REGISTERS.includes(e.file)).map((e) => e.entity);

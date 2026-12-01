import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Post, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import { RecordViewsService } from '../record-views/record-views.service';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, hasPermission, RequirePermission } from '../auth/auth.decorators';
import { AttachmentsService } from './attachments.service';
import { TenantService } from '../database/tenant.service';
import { fileRegisterOf, isPartEntity } from '../records/file-parts';
import { moduleForRegister } from '../disposal/type-registry';
import { governanceReadReach } from '../governance/report-read-permissions';
import {
  HARDSHIP_ASSESS, HARDSHIP_CIRCUMSTANCES,
  HARDSHIP_REFUSAL_ATTACH, HARDSHIP_REFUSAL_DOCUMENTS,
} from '../rates/hardship-access';
import { inertFileHeaders } from '../common/upload-types';
import { sendInertFileStream } from '../common/file-response';

/**
 * Generic file attachments against any record via (entity_code, record_id).
 *
 * There is deliberately NO `@PermModule` on the class, because one endpoint
 * serves many entity types (hardship applications, permits, …). Instead each
 * request is authorised against the OWNING entity's permission module: reading /
 * downloading needs `<module>.view`, uploading / deleting needs `<module>.edit`.
 * Entity codes that aren't mapped fail closed (403) so a new entity can't be
 * wired up without an explicit access decision.
 *
 * ---- Parts of a file --------------------------------------------------------
 * The map below names RECORDS. It cannot name the things raised ON one — the
 * referral, the submission, the inspection, the rates notice — without going
 * short the first time somebody adds a part and forgets, and a part missing from
 * here is not a locked door: it is a document that cannot be filed where it
 * belongs and therefore gets filed on the application in a way nobody can
 * unpick. So a part is authorised AS ITS FILE, derived from the one containment
 * registry (records/file-parts.ts): whoever may change a development application
 * may attach its referral response. Adding a part is one entry there, and it is
 * attachable and authorised the same day.
 *
 * The derivation runs only for entity codes the registry recognises as parts.
 * Everything else still has to be in the map, and still fails closed.
 *
 * ===========================================================================
 *  A MODULE PERMISSION IS NOT ALWAYS THE WHOLE RULE. WHAT WAS REACHABLE.
 * ===========================================================================
 *
 * Until migration 0275 this map held entity code -> module and nothing else, and
 * the module permission was the entire authorisation for every entity in it. For
 * nine of the eleven entities that is not merely adequate, it is EXACTLY RIGHT,
 * and it was checked entity by entity rather than assumed — see the per-entity
 * notes below. The generic route must be exactly as strong as the record it serves
 * documents for, and no stronger: a rule here that the owning module does not have
 * would make an ordinary officer unable to open an ordinary document, which is
 * worse than the gap it closed.
 *
 * TWO ENTITIES ARE NOT GOVERNED BY THEIR MODULE PERMISSION ALONE, and they are not
 * the same shape of exception, which is the thing to read before adding a third:
 *
 *   `gov_report`            a RECORD-LEVEL RULE, because whether a report may be
 *                           read depends on the row (who wrote it, who was invited,
 *                           whether it is confidential). A SQL predicate, asked.
 *   `hardship_application`  a NAMED PERMISSION, because every row is sensitive in
 *                           the same way and there is nothing to ask about the row.
 *                           A permission test, costing no query.
 *
 * Both are recorded below with what was reachable before them and by which shipped
 * role. `EntityPermission` explains the second shape; the paragraphs below explain
 * the first.
 *
 * `gov_report` is the exception, and it was a live disclosure. Governance is the
 * one module with a confidentiality permission of its own and a RECORD-LEVEL
 * read rule to go with it: ReportService.accessFor opens nothing on
 * governance.view alone. Measured on a freshly seeded DEMO council with an
 * account holding governance.view and nothing else in the module:
 *
 *   GET /api/governance/reports/<RPT-00010>                          403
 *   GET /api/attachments?entityCode=gov_report&recordId=<RPT-00010>  200
 *   GET /api/attachments/<id>/download                               200
 *        -> the schedule of tendered rates behind a confidential tender report,
 *           with the dollar figures in it.
 *
 * The same account plus governance.edit could ATTACH to that report: file a
 * document into a closed-session business paper it could not read.
 *
 * ---- HOW IT IS CLOSED, AND WHAT WAS GIVEN UP ------------------------------
 *
 * Three fixes were available. This is the third, and the two that were not taken
 * are named because the objection to each one is the reason:
 *
 *   A. The controller consults the owning module's own service
 *      (ReportService.accessFor). Rejected. It is acyclic today — nothing imports
 *      AttachmentsModule but app.module — so it would have WORKED, and the
 *      compile-time coupling would even have caught a signature change. But the
 *      cost is wrong twice over. A generic route that serves a dozen modules
 *      cannot reasonably grow a constructor argument for each one, and accessFor
 *      needs a loaded report and a resolved staff profile, which is four round
 *      trips (an employee lookup, a seven-join report load, contributors,
 *      approvals) on every download of every file in the council.
 *
 *   B. The rule becomes a SQL function and this route asks it. TAKEN, and it is
 *      where the rule now lives: property.gov_report_may_read, migration 0275.
 *      ReportService.accessFor asks the same function as its own gate, so there is
 *      one statement of "who may read this report" and not two. ONE extra round
 *      trip on a download, measured at 0.36 ms median and 0.45 ms at the 95th
 *      percentile on the demonstration data — the same order as the disclosure
 *      predicate this route already asks, and it buys back a statement inside
 *      accessFor, which now refuses in one query where it used to take two.
 *
 *   C. A per-entity authoriser on the map itself. ALSO TAKEN, and it is the shape
 *      below: the map already knew which module owns an entity, and it now knows
 *      which record-level rule to run, with `MODULE_IS_THE_WHOLE_RULE` for the
 *      entities where there genuinely is none. That is what scales to twenty-odd
 *      entities without twenty imports, and — this is the part that matters more
 *      than the wiring — it turns "this entity has no record-level rule" from an
 *      ABSENCE into a DECISION somebody wrote down with a reason.
 *
 * WHAT WAS GIVEN UP by taking B over A. A SQL function called by name is not
 * type-checked: rename or re-sign property.gov_report_may_read and this file
 * still compiles, where a ReportService method would not have. The guard against
 * that is db/governancetest.js, which drives the refusal from the outside — the
 * function is asked by both callers, so a broken signature fails both. And a
 * guard query is DISCIPLINE, not a guarantee, in the way that a predicate the
 * planner inlines into the read itself would be: the only true guarantee would be
 * row-level security on property.attachment, which is a different and much larger
 * change than this, and the reason this map exists at all is that the same table
 * serves a dozen modules with a dozen different answers.
 */

/** Reading or changing. The two acts this route authorises, named. */
type AttachmentAct = 'view' | 'edit';

/** Everything a record-level rule is allowed to know about a request. */
type RecordCheck = {
  council: string;
  /** The signed-in staff user, as AuthGuard attached it. */
  user: any;
  entityCode: string;
  /** The OWNING record. Always a validated UUID by the time a rule sees it. */
  recordId: string;
  act: AttachmentAct;
  tenant: TenantService;
};

/**
 * A record-level rule. It returns for a request that may proceed and throws with
 * a sentence naming what is needed and why for one that may not.
 *
 * It runs AFTER the module permission, never instead of it, so a rule can only
 * ever narrow what `<module>.view` / `<module>.edit` already allowed. That
 * ordering is what makes it safe to add one: it cannot open a door.
 */
type RecordRule = (ctx: RecordCheck) => Promise<void>;

/**
 * "The module permission is the whole rule here."
 *
 * Named rather than left as an absent field, because the two are not the same
 * thing to read: an absent field is a question nobody asked, and this is an
 * answer. Every entry below carries one or the other.
 */
const MODULE_IS_THE_WHOLE_RULE: RecordRule | null = null;

/**
 * THE PERMISSION, WHERE IT IS NOT `<module>.view` / `<module>.edit`.
 *
 * The third shape this map can express, and it arrived for hardship. The other
 * two are "the module permission is the whole rule" and "the module permission
 * plus a record-level rule"; this one is "the module permission is the wrong
 * question, because every row of this entity is sensitive in the same way".
 *
 * It is NOT a record rule and deliberately not written as one. A record rule
 * exists to ask something about the ROW (is this report confidential, who wrote
 * it), and nothing about a hardship application depends on the row: there is no
 * such thing as a non-confidential hardship application. Lifting that into a SQL
 * predicate, as `gov_report` correctly did, would buy a round trip per read to
 * answer a question with the same answer every time.
 *
 * `alsoToView` and `insteadOfEdit` are asymmetric, which is a decision:
 *
 *   READING adds a permission to the module's own. `rates.view` stays required,
 *   because an officer with no business in the rates module has no business in
 *   its documents either, and the named permission is the extra thing.
 *
 *   CHANGING replaces it. It has to: the hardship application's OWN save, clone
 *   and decision routes ask for `rates.hardship` and not `rates.edit`, and the
 *   shipped Finance Officer role, which is the role that actually assesses
 *   hardship in a council, holds `rates.hardship` and does not hold `rates.edit`.
 *   Asking for `rates.edit` here meant the one role whose job this is could not
 *   file the Centrelink statement it assesses. Replacing makes this generic route
 *   ask for exactly what the record's own controller asks for, which is the
 *   property this whole file exists to hold.
 */
type EntityPermission = {
  /** Required IN ADDITION to `<module>.view` to read or download. */
  alsoToView?: string;
  /** Required INSTEAD of `<module>.edit` to attach or remove. */
  insteadOfEdit?: string;
  /** The refusal, per act. A sentence, never a bare permission name. */
  refuse: (act: AttachmentAct) => string;
};

type EntityAccess = {
  /** The permission module. `<module>.view` to read, `<module>.edit` to change. */
  module: string;
  /** The record-level rule, or MODULE_IS_THE_WHOLE_RULE. */
  record: RecordRule | null;
  /** A named permission where the module's own is not the right question. */
  permission?: EntityPermission;
  /**
   * Does ATTACHING need the record-level rule too, or only reading?
   *
   * Asked per entity rather than assumed, because they are genuinely different
   * acts: an officer may quite legitimately be able to file a document against a
   * record they cannot fully read. Ignored where `record` is
   * MODULE_IS_THE_WHOLE_RULE, since there is nothing to apply.
   */
  recordRuleAppliesToWrites?: boolean;
};

/* ---------------------------------------------------------------------------
 * A REPORT TO COUNCIL. The one entity here with a record-level rule.
 *
 * ONE STATEMENT, ASKED. property.gov_report_may_read (migration 0275) is the
 * rule: a relationship to the report (author, invited contributor, approver)
 * beats confidentiality; otherwise a wide governance permission opens a report
 * that is not confidential, and a confidential one additionally needs
 * governance.confidential; governance.view on its own opens nothing.
 * ReportService.accessFor asks the same function, which is the whole point —
 * a third copy of "who may read this report" written in this file is the option
 * that had to be avoided, because the thing it would drift about is whether a
 * personnel matter is handed to somebody who may not see it.
 *
 * The permission set is reduced to the two booleans the function takes by
 * governance/report-read-permissions.ts, which is the one place those permissions
 * are named. This file does not name them and must not learn to: a list of
 * governance permissions in an attachments controller is the same drift in a
 * smaller disguise.
 *
 * ATTACHING NEEDS THE SAME GATE AS READING (recordRuleAppliesToWrites), and that
 * is a decision, not symmetry for its own sake. Three reasons, in order of weight:
 * filing a document against a report you cannot open puts a file into a business
 * paper you cannot read, and the file's confidentiality is the REPORT's (an
 * attachment has no section on it, so one annexure decides where every file on
 * the report is printed — see `disclosure` below); an officer cannot judge what
 * they are adding to without being able to read it, and the sentence that tells
 * them lives behind the same gate; and the Documents panel is reached FROM the
 * report screen, which nobody gets to without passing this rule, so applying it
 * here makes the API agree with the product rather than quietly allow something no
 * screen offers. governance.edit still decides whether you may attach AT ALL, and
 * an officer with governance.view and confidential but no edit still cannot —
 * those remain two different answers.
 * ------------------------------------------------------------------------- */
const govReportRecordRule: RecordRule = async ({ council, user, recordId, act, tenant }) => {
  const reach = governanceReadReach(user?.permissions || []);
  const ok = (await tenant.query<any>(council,
    `SELECT property.gov_report_may_read($1,$2,$3,$4) AS ok`,
    [recordId, user?.id ?? null, reach.wide, reach.confidential]))[0]?.ok === true;
  if (ok) return;
  /* A refusal that says something useful. An officer who hits this holds a
     governance permission and has just been told no, and the failure they will
     otherwise assume is that the Documents panel is broken. So it names the rule,
     names the record as the thing the rule is about, and points at the report
     screen, where the identical refusal is already explained. */
  throw new ForbiddenException(act === 'view'
    ? 'These documents belong to a report that is not open to you. A report is readable by its author, '
      + 'by an officer invited to contribute to it, by an approver in its chain, or with one of the wider '
      + 'governance permissions — and a confidential report needs governance.confidential as well. '
      + 'governance.view lets you see that the report exists, not read it. Open the report itself: if it will '
      + 'not open, this is the same refusal and not a fault in the documents panel.'
    : 'You can attach documents in this module, but not to this report, because it is not open to you. Its '
      + 'files are printed in whichever business paper the report is printed in, so filing one here would put '
      + 'a document into a paper you cannot read. Ask the report’s author to invite you as a contributor.');
};

/* A purchasing card transaction's receipts (M10). Anybody with pcard.view may
   read them, which is how a supervisor checks a receipt before approving; only
   the cardholder or Finance (pcard.approve, finance.edit) may attach or remove
   one, so a receipt is the cardholder's evidence and nobody else's. */
const pcardRecordRule: RecordRule = async ({ council, user, recordId, act, tenant }) => {
  if (act === 'view') return;
  const perms: string[] = user?.permissions || [];
  if (perms.includes('*') || perms.includes('pcard.approve') || perms.includes('finance.edit') || perms.includes('finance.*')) return;
  const [r] = await tenant.query<any>(council, `SELECT c.holder_user_id FROM property.pcard_txn t JOIN property.pcard_card c ON c.id=t.card_id WHERE t.id=$1`, [recordId]);
  if (r && r.holder_user_id === user?.id) return;
  throw new ForbiddenException('Only the cardholder, or Finance, attaches or removes a receipt on a card transaction.');
};

/* A complaint's documents are exactly as readable as the complaint: a
   restricted one (staff conduct, privacy) only by a holder of
   complaints.restricted, the handling officer, or a named manager. The rule is
   the same SQL function the register asks (migration 0442). Writes too, so a
   restricted complaint cannot be added to by somebody who cannot read it. */
const complaintRecordRule: RecordRule = async ({ council, user, recordId, tenant }) => {
  const restricted = hasPermission(user?.permissions, 'complaints.restricted');
  const [r] = await tenant.query<any>(council, `SELECT property.complaint_can_read($1, $2, $3) AS ok`,
    [recordId, typeof user?.id === 'string' ? user.id : null, restricted]);
  if (r?.ok === true) return;
  throw new NotFoundException('Complaint not found');
};

const ENTITY_ACCESS: Record<string, EntityAccess> = {
  complaint: { module: 'complaints', record: complaintRecordRule, recordRuleAppliesToWrites: true },
  /* ---- RATES: A HARDSHIP APPLICATION ------------------------------------
   * THE QUESTION THIS ROW RECORDED IS NOW ANSWERED, AND IT WAS ANSWERED IN THE
   * RATES MODULE, WHICH IS WHERE IT BELONGED.
   *
   * What this comment used to say, kept because it is the measurement and it is
   * what stops anybody reopening it on the assumption that nobody looked: this
   * row was MODULE_IS_THE_WHOLE_RULE, and it was the worst case in the disclosure
   * report. GET /api/rates/hardship/:id was @PermModule('rates') with no
   * @RequirePermission of its own, so an account holding rates.view and nothing
   * else opened it at 200, with the applicant, the relief sought and the reason
   * for hardship in the resident's own words. There was no record-level rule
   * anywhere in the rates module to ask, not on the application and not on the
   * assessment. So the attachment route was exactly as strong as the record,
   * which is the property this file has to hold, and gating the DOCUMENT alone
   * was refused on the ground that it would leave the reason readable and lock
   * the scan of the same statement: a product that looks locked and is not.
   *
   * WHAT CHANGED. `rates.hardship_read` now expresses "may read a resident's
   * financial circumstances", and it is applied to the application, its reason
   * and its documents together. The whole argument, everything that was reachable
   * and by which shipped role, the two tiers, and the three existing permissions
   * that were considered and rejected, are in rates/hardship-access.ts, which is
   * the ONE place the permission is named. This file does not name it and must not
   * learn to, for the same reason it does not name the governance permissions:
   * a list of rates permissions in an attachments controller is drift in a smaller
   * disguise.
   *
   * IT IS A PERMISSION AND NOT A RECORD RULE, and that is the interesting part.
   * `gov_report` needed a SQL predicate because readability depends on the row.
   * Nothing about a hardship application depends on the row: every one of them is
   * a household's finances, so there is nothing to ask the database and a query
   * per download would be a round trip spent re-deriving a constant. Zero extra
   * queries on every path, which is what the shape of the rule buys.
   *
   * ATTACHING ASKS FOR `rates.hardship` RATHER THAN `rates.edit`, which fixed an
   * outage rather than creating one: the shipped Finance Officer role holds
   * rates.hardship and not rates.edit, so the one role whose job is assessing
   * hardship could not file the Centrelink statement it assesses. See
   * EntityPermission above for why reading adds a permission and changing replaces
   * one.
   *
   * WHAT IS DELIBERATELY NOT HERE. `rate_assessment` and `assessment` stay on
   * MODULE_IS_THE_WHOLE_RULE. A rates file is the notices, the objections, the
   * arrangement and the recovery steps, and it is ordinary rating correspondence;
   * a hardship application is its own register precisely so that a resident's
   * medical certificate is not on it (records/file-parts.ts argues that at length,
   * and property.attachment already marks a hardship document 'confidential' and a
   * rates one 'council' in storage/attachment-columns.ts). If hardship documents
   * were ever folded into the assessment's file, this permission would have to
   * follow them or it would be bypassed by one entity code.
   *
   * `assessment` is the same register as `rate_assessment` under its short name;
   * both are kept because both appear in the wild. */
  hardship_application: {
    module: 'rates',
    record: MODULE_IS_THE_WHOLE_RULE,
    permission: {
      alsoToView: HARDSHIP_CIRCUMSTANCES,
      insteadOfEdit: HARDSHIP_ASSESS,
      refuse: (act) => (act === 'view' ? HARDSHIP_REFUSAL_DOCUMENTS : HARDSHIP_REFUSAL_ATTACH),
    },
  },
  rate_assessment: { module: 'rates', record: MODULE_IS_THE_WHOLE_RULE },
  assessment: { module: 'rates', record: MODULE_IS_THE_WHOLE_RULE },

  /* ---- PROPERTY ----------------------------------------------------------
   * MODULE_IS_THE_WHOLE_RULE. property.view alone opens
   * GET /api/properties/:id, and a parcel and an improvement are parts of the
   * same file under the same permission. The rating record is public in NSW to
   * the extent the rate book is; nothing in the module restricts one property
   * against another. */
  property: { module: 'property', record: MODULE_IS_THE_WHOLE_RULE },
  parcel: { module: 'property', record: MODULE_IS_THE_WHOLE_RULE },
  improvement: { module: 'property', record: MODULE_IS_THE_WHOLE_RULE },

  /* ---- CUSTOMERS ---------------------------------------------------------
   * MODULE_IS_THE_WHOLE_RULE. customers.view alone opens GET /api/customers/:id.
   * The customers module DOES have a sharper rule, and it is worth naming so
   * nobody mistakes it for one: CustomersService.requireConfidentialGrant needs
   * governance.confidential to SET is_councillor on somebody in the elected
   * members register, because that flag is a grant of access to closed session
   * papers (migration 0271). It gates a WRITE to the flag, not a read of the
   * customer, and clearing the flag is deliberately not gated at all. There is no
   * record-level read rule on a customer to ask. */
  customer: { module: 'customers', record: MODULE_IS_THE_WHOLE_RULE },

  /* ---- PERMITS, PLANNING, REQUESTS, ASSETS -------------------------------
   * MODULE_IS_THE_WHOLE_RULE, all four, each confirmed against the module's own
   * detail route with an account holding only that module's view permission:
   * GET /api/permits/:id, /api/planning/applications/:id, /api/sr/requests/:id
   * and /api/assets/:id all answer 200. A development application is on public
   * exhibition by statute for part of its life and its file is ordinary council
   * business for the rest; a service request is de-identified for RESIDENTS
   * (SrService has the corroborated-request rules) and never for staff, which is
   * a different axis from this one.
   *
   * `da` and `development_application` are the same register as
   * `planning_application`; `request` the same as `service_request`. */
  permit: { module: 'permits', record: MODULE_IS_THE_WHOLE_RULE },
  /* A penalty notice's file. `infringements.view` alone opens
     GET /api/infringements/:id and nothing in the module restricts one notice
     against another, so the module permission is the whole of the read rule —
     the sharper rules in that module gate the DECISIONS (withdrawing a notice,
     deciding a review, referring one), which are writes, not reads. */
  infringement: { module: 'infringements', record: MODULE_IS_THE_WHOLE_RULE },
  /* An animal's file. `animals.view` alone opens
     GET /api/companion-animals/:id and nothing in the module restricts one
     animal against another; the sharper rules in that module gate DECLARING a
     dog dangerous and SEIZING an animal, which are writes, not reads. */
  animal: { module: 'animals', record: MODULE_IS_THE_WHOLE_RULE },
  /* A regulatory order's file. `orders.view` alone opens GET /api/orders/:id
     and nothing in the module restricts one order against another; the sharper
     rules in that module gate GIVING the order, recording the work the council
     carried out, and confirming the catalogue, all of which are writes. */
  order: { module: 'orders', record: MODULE_IS_THE_WHOLE_RULE },
  /* A regulated premises' file. `health.view` alone opens GET /api/health/:id
     and nothing in the module restricts one premises against another; the
     sharper rules in that module gate DECIDING a review of a score and moving
     the band thresholds, which are writes. */
  premises: { module: 'health', record: MODULE_IS_THE_WHOLE_RULE },
  /* A pool's file and a building's fire safety file. `poolfire.view` alone opens
     GET /api/pools/:id and GET /api/fire-safety/:id and nothing in the module
     restricts one against another; the sharper rules in that module gate
     ISSUING a certificate of compliance, ACCEPTING a statement, GRANTING an
     exemption and moving the settings, all of which are writes. */
  pool: { module: 'poolfire', record: MODULE_IS_THE_WHOLE_RULE },
  fire_safety_building: { module: 'poolfire', record: MODULE_IS_THE_WHOLE_RULE },
  planning_application: { module: 'planning', record: MODULE_IS_THE_WHOLE_RULE },
  development_application: { module: 'planning', record: MODULE_IS_THE_WHOLE_RULE },
  da: { module: 'planning', record: MODULE_IS_THE_WHOLE_RULE },
  service_request: { module: 'requests', record: MODULE_IS_THE_WHOLE_RULE },
  request: { module: 'requests', record: MODULE_IS_THE_WHOLE_RULE },
  asset: { module: 'assets', record: MODULE_IS_THE_WHOLE_RULE },

  /* ---- A REPORT TO COUNCIL ----------------------------------------------
   * The one entry with a record-level rule. See govReportRecordRule above for
   * what it asks, why attaching is gated with reading, and what was reachable
   * before it existed.
   *
   * `governance` remains the owning module and the permission still derives the
   * ordinary way — governance.view to list and download, governance.edit to
   * attach and remove. It is deliberately NOT governance.confidential: whether
   * the FILE is a closed-session document is a different question, answered for
   * the report as a whole by property.gov_report_attachments_are_public (see
   * `disclosure` below), and it is what decides whether a non-member councillor
   * and the public paper get the file — not whether this officer may work on the
   * report. */
  gov_report: { module: 'governance', record: govReportRecordRule, recordRuleAppliesToWrites: true },

  /* ---- FINANCE AND PROCUREMENT -------------------------------------------
   * MODULE_IS_THE_WHOLE_RULE, all seven, checked the same way as the four above
   * — against each module's own detail route with an account holding only that
   * module's view permission. GET /api/ar/invoices/:id, /api/ap/bills/:id,
   * /api/finance/journals/:id, /api/procurement/requisitions/:id,
   * /api/procurement/orders/:id, /api/procurement/tenders/:id and
   * /api/procurement/contracts/:id all answer on `finance.view` or
   * `procurement.view` alone, with no @RequirePermission of their own and no
   * record-level rule anywhere in either module to ask. So the attachment route
   * is exactly as strong as the record, which is the property this file exists
   * to hold.
   *
   * THE TENDER IS THE ONE WORTH LOOKING AT TWICE, and the answer is still the
   * module. A tender response is commercial-in-confidence, and before the award
   * it is the sharpest information in the procurement module; it is also already
   * on the tender screen, on `procurement.view`, with the supplier's name and the
   * amount in a table. Gating the DOCUMENTS harder than the record they belong to
   * would be the "looks locked and is not" failure the hardship note describes,
   * in reverse: an officer refused the PDF while reading the figure from it on the
   * screen behind. If procurement ever grows a probity permission, this is the
   * second door that has to be told, and records/register-record-rules.ts is
   * where it would be said once.
   *
   * A GOODS RECEIPT AND A TENDER RESPONSE ARE PARTS and are not listed: they
   * inherit the module, the rule and the permission of the file they are on
   * through entityAccess() below, which is the behaviour that stops one new
   * entity code being a way round all of this. */
  ar_invoice: { module: 'finance', record: MODULE_IS_THE_WHOLE_RULE },
  ap_invoice: { module: 'finance', record: MODULE_IS_THE_WHOLE_RULE },
  pcard_txn: { module: 'pcard', record: pcardRecordRule, recordRuleAppliesToWrites: true },
  /* A works job's file: the photographs and notes a crew takes in the field
     (M16 WP12.03). Anyone who can see jobs can see the file. */
  job: { module: 'jobs', record: MODULE_IS_THE_WHOLE_RULE },
  gl_journal: { module: 'finance', record: MODULE_IS_THE_WHOLE_RULE },
  purchase_requisition: { module: 'procurement', record: MODULE_IS_THE_WHOLE_RULE },
  purchase_order: { module: 'procurement', record: MODULE_IS_THE_WHOLE_RULE },
  procurement_tender: { module: 'procurement', record: MODULE_IS_THE_WHOLE_RULE },
  procurement_contract: { module: 'procurement', record: MODULE_IS_THE_WHOLE_RULE },

  /* ---- THE THREE REGISTERS, migration 0305 ------------------------------
   * All four belong to the `registers` module, and three of them are
   * MODULE_IS_THE_WHOLE_RULE because nothing in the registers module restricts
   * one grave, one lease or one right against another: registers.view opens the
   * register and the files on a record are exactly as strong as the record.
   *
   * THE LEGAL DOCUMENT IS THE EXCEPTION and names its own permission, because
   * the register itself does: every legal route, the READ included, requires
   * registers.legal. A deed under negotiation or a court order is not material
   * every officer who can look up a grave should read, and a file left on
   * registers.view would be the way round that. */
  cemetery_interment: { module: 'registers', record: MODULE_IS_THE_WHOLE_RULE },
  cemetery_right: { module: 'registers', record: MODULE_IS_THE_WHOLE_RULE },
  lease_agreement: { module: 'registers', record: MODULE_IS_THE_WHOLE_RULE },
  /* Developer contributions (0461). planning.view opens every planning
     agreement and every security, and nothing in the module restricts one
     against another, so the module is the whole rule; writing is planning.edit. */
  planning_agreement: { module: 'planning', record: MODULE_IS_THE_WHOLE_RULE },
  contribution_security: { module: 'planning', record: MODULE_IS_THE_WHOLE_RULE },
  /* Community grants (0504). community.view opens every application file; an assessor reads the
     documents of an application given to them through My Workspace, not through this route. */
  grant_application: { module: 'community', record: MODULE_IS_THE_WHOLE_RULE },
  /* Sportsground seasonal allocation (0505): venue.view opens every club's application. */
  sg_application: { module: 'venue', record: MODULE_IS_THE_WHOLE_RULE },
  legal_document: {
    module: 'registers', record: MODULE_IS_THE_WHOLE_RULE,
    permission: {
      alsoToView: 'registers.legal',
      insteadOfEdit: 'registers.legal',
      refuse: (act) => act === 'edit'
        ? 'Filing a document against the legal document register needs the registers.legal permission, which is the same permission the register itself requires.'
        : 'The legal document register is readable only by a user holding the registers.legal permission. A deed under negotiation or a court order is not material every officer who can look up a grave should read.',
    },
  },
};

/**
 * The access decision for an entity code, or null to fail closed.
 *
 * A PART OF A FILE inherits its file's module and — necessarily — its file's
 * record rule, because the derivation goes through the containment registry to a
 * REGISTER and a register is what the module map keys on. No part resolves to
 * `gov_report` today (governance raises nothing on a report; a report's documents
 * are the report's), so no part inherits a record rule. If one ever does, it
 * inherits the right one rather than none, which is the safe direction for a
 * derivation to fail in.
 *
 * IT INHERITS THE NAMED PERMISSION FOR THE SAME REASON, and this one is not
 * hypothetical for long. `hardship_application` is its own FILE today and nothing
 * is raised on it, so nothing inherits from it yet; the day somebody models a
 * hardship review, or a request for further information, as a part of the
 * application, the part must carry `rates.hardship_read` or one new entity code
 * would be a way round the whole of this. Inheriting it here means that happens by
 * default and a decision to the contrary has to be written down, which is the
 * right way round.
 */
function entityAccess(entityCode: string): EntityAccess | null {
  const key = String(entityCode || '').trim().toLowerCase();
  if (ENTITY_ACCESS[key]) return ENTITY_ACCESS[key];
  // A part of a file is its file's business — and only a part: an unknown entity
  // code still falls through to the prefix rules and then to null (403).
  if (isPartEntity(key)) {
    const mod = moduleForRegister(fileRegisterOf(key));
    if (!mod) return null;
    const file = ENTITY_ACCESS[fileRegisterOf(key)];
    return {
      module: mod,
      record: file?.record ?? MODULE_IS_THE_WHOLE_RULE,
      permission: file?.permission,
      recordRuleAppliesToWrites: file?.recordRuleAppliesToWrites,
    };
  }
  const prefix = key.startsWith('permit') ? 'permits' : key.startsWith('planning') ? 'planning' : '';
  return prefix ? { module: prefix, record: MODULE_IS_THE_WHOLE_RULE } : null;
}

/**
 * WHAT HAPPENS TO THESE FILES WHEN THE COUNCIL PUBLISHES, per entity type.
 *
 * Only `gov_report` has an answer, and the answer is not this file's to work out:
 * property.gov_report_attachments_are_public (migration 0274) is the one rule,
 * with three callers — the councillor's pack, the councillor download, and the
 * PUBLIC business paper's attachment list. This endpoint is a fourth CALLER of
 * it, not a fourth statement of it, which is the whole point: the officer's
 * screen has to be able to say whether the file they are about to add is a
 * closed-session document, and the only honest way to say that is to ask the
 * function that decides it.
 *
 * The WORDS live here, beside the boolean, rather than in the browser, so a
 * screen cannot end up describing one rule while the server applies another.
 * They say what the predicate does, including the part an officer would never
 * guess: the answer is per REPORT and not per file, because an attachment has no
 * section on it, so writing anything into a confidential-only section of this
 * report turns EVERY file on it into closed-session material.
 */
const DISCLOSURE_ENTITY = 'gov_report';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller('api/attachments')
export class AttachmentsController {
  constructor(private readonly svc: AttachmentsService, private readonly tenant: TenantService, private readonly views: RecordViewsService) {}

  /**
   * The one authorisation path for every route on this controller.
   *
   * Three steps, in this order, and the order is load-bearing:
   *
   *   1. THE MODULE PERMISSION. Unchanged, and still what decides whether this
   *      officer has any business in the owning module at all. An unmapped entity
   *      code fails closed here, before anything reads a record. Where the entity
   *      names a permission of its own for CHANGING (`insteadOfEdit`), that one is
   *      asked here in place of `<module>.edit`, because the record's own
   *      controller asks for it in place of `<module>.edit` too.
   *   2. THE NAMED PERMISSION, where the entity has one (`alsoToView`). It is
   *      asked ON TOP of step 1 for a read, so it can only narrow.
   *   3. THE RECORD-LEVEL RULE, where the owning module has one. It can only
   *      narrow steps 1 and 2, never widen them.
   *
   * Steps 1 and 2 are both permission tests on a set AuthGuard has already
   * attached, so neither costs a query. Step 3 needs the owning record, so a route
   * that cannot name one cannot pass it: `recordId` is required and must be a UUID
   * BEFORE a rule runs. That check sits after the permission checks rather than
   * before them, so an officer with no business in the module is told that and not
   * told about the shape of the id.
   */
  private async authorise(council: string, user: any, entityCode: string, recordId: string | null | undefined, act: AttachmentAct) {
    const access = entityAccess(entityCode);
    if (!access) throw new ForbiddenException('Attachments are not available for this record type');
    /* Step 1. The named write permission REPLACES `<module>.edit` where the entity
       has one; nothing replaces `<module>.view`, which stays the floor for reads. */
    const gate = act === 'edit'
      ? (access.permission?.insteadOfEdit || `${access.module}.edit`)
      : `${access.module}.${act}`;
    if (!hasPermission(user?.permissions, gate)) {
      throw new ForbiddenException(access.permission && gate === access.permission.insteadOfEdit
        ? access.permission.refuse(act)
        : `You don't have permission to ${act === 'view' ? 'view' : 'change'} these documents (${gate} required)`);
    }
    /* Step 2. The named read permission is ADDITIONAL, and only for reads: an
       officer may quite legitimately be able to file a document against a record
       they cannot fully read, which is the same distinction
       `recordRuleAppliesToWrites` makes for the record-level rules. Here the write
       side is already covered by step 1 asking for the sharper permission. */
    if (act === 'view' && access.permission?.alsoToView
        && !hasPermission(user?.permissions, access.permission.alsoToView)) {
      throw new ForbiddenException(access.permission.refuse(act));
    }
    if (!access.record) return;
    if (act === 'edit' && !access.recordRuleAppliesToWrites) return;
    const id = String(recordId || '');
    if (!UUID.test(id)) throw new BadRequestException('A recordId is required, and it has to be the id of the record these documents belong to.');
    await access.record({ council, user, entityCode: String(entityCode), recordId: id, act, tenant: this.tenant });
  }

  /**
   * Are the files attached to this record published, or are they closed session?
   *
   * `known: false` is the honest answer for every entity type that has no
   * publication rule, and a screen that gets it says nothing about publication
   * rather than guessing. `isPublic` is never null when `known` is true.
   *
   * Authorised for VIEW on the owning module AND, for a report, on the report
   * itself — so this cannot be used to probe the existence of a report in a
   * module the caller has no business in, and cannot be used to learn which paper
   * a report the caller may not read is printed in. That second half matters more
   * than it looks: the note below names the report's confidentiality in words.
   */
  @Get('disclosure')
  async disclosure(@Council() c: string, @CurrentUser() user: any,
                   @Query('entityCode') entityCode: string, @Query('recordId') recordId: string) {
    await this.authorise(c, user, entityCode, recordId, 'view');
    if (!recordId || !UUID.test(String(recordId))) throw new BadRequestException('A recordId is required.');
    if (String(entityCode || '').trim().toLowerCase() !== DISCLOSURE_ENTITY) {
      return { known: false, isPublic: null, headline: null, note: null };
    }
    const r = (await this.tenant.query<any>(c,
      `SELECT property.gov_report_attachments_are_public($1) AS "isPublic"`, [recordId]))[0];
    const isPublic = r?.isPublic === true;
    return {
      known: true,
      isPublic,
      headline: isPublic
        ? 'Anything you attach here goes out with the PUBLIC business paper'
        : 'Anything you attach here is a CLOSED SESSION document',
      note: isPublic
        ? 'This report is on an agenda, every listing of it is public, and no confidential-only section of it has '
          + 'anything written in it — so its files are published with the public business paper, which names each one '
          + 'and is served to anyone, and they are served to every serving councillor. Do not attach a tender price, a '
          + 'legal advice or anything naming a person here while it says this.'
        : 'Its files go in the confidential business paper only. They are served to the councillors entitled to this '
          + 'meeting’s pack, the public paper does not even name them, and a councillor who is not a member of the '
          + 'committee is told the documents are not shown rather than being shown a list.',
      /* The sentence an officer cannot infer from anything on the screen, and the
         one that changes what they do next. It is the third condition of the
         predicate, stated as the consequence it has. */
      spread: 'A file is attached to the REPORT and not to a section, so nothing in the data says which attachment an '
        + 'annexure is talking about. Writing anything into a confidential-only section of this report therefore makes '
        + 'EVERY file on it closed session, and emptying that section makes them all public again — adding one '
        + 'annexure changes where this report’s other attachments are printed.',
    };
  }

  @Get() async list(@Council() c: string, @CurrentUser() user: any, @Query('entityCode') entityCode: string, @Query('recordId') recordId: string) {
    await this.authorise(c, user, entityCode, recordId, 'view');
    return this.svc.list(c, entityCode, recordId);
  }
  /** File again in SharePoint every document it did not take (WP17.15). */
  @Post('sharepoint-retry') @RequirePermission('admin.config')
  retrySharePoint(@Council() c: string, @ActingUser() u: string | null) { return this.svc.retrySharePoint(c, u || null); }
  @Post() async upload(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() user: any, @Body() b: any) {
    await this.authorise(c, user, b?.entityCode, b?.recordId, 'edit');
    return this.svc.upload(c, u || null, b);
  }
  @Delete(':id') async remove(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() user: any, @Param('id') id: string) {
    // The OWNING RECORD, not merely its type: removing a document from a report
    // this officer cannot open is the same act as filing one into it.
    const owner = await this.svc.ownerOf(c, id);
    await this.authorise(c, user, owner?.entityCode || '', owner?.recordId, 'edit');
    return this.svc.remove(c, u || null, id);
  }
  @Get(':id/download') async download(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string, @Res() res: Response) {
    // Metadata first, WITHOUT the bytes — so nothing is read from the share, the
    // bucket or the bytea column until the requester has been authorised for the
    // owning record's module AND, where the module has one, for the record. The
    // bytes arrive only from `body()` below.
    const a = await this.svc.open(c, id);
    await this.authorise(c, user, a.entityCode, a.recordId, 'view');
    void this.views.record(c, { user, headers: {} }, 'attachment', id);
    const body = await a.body();
    // Hardened delivery: never render inline (defeats stored-XSS via a crafted
    // file), never let the browser sniff a different type, and sandbox the
    // response so any active content is inert even if opened directly. These are
    // the same five headers this endpoint has always set; they now come from the
    // one definition of them in common/upload-types.ts rather than a local copy,
    // so the streaming path and the buffered path cannot drift apart.
    if (body.kind === 'stream') {
      /* `body.size` is the length the store itself reported — stat() on the share
       * or the bucket's own Content-Length — so it describes the bytes about to be
       * piped, and it is null when the store would not say. Passing it gives the
       * officer the file size and a progress bar on a large scanned document, and
       * gives the browser its backstop against a truncated download; the buffered
       * branch below has always had both, implicitly, from res.send(). It is NOT
       * a.byteSize: that is a number the DATABASE ROW remembers from upload time,
       * and a length declared from it would be a claim about a file nobody has
       * measured. body.size comes from the store that is about to hand over the
       * bytes, which is the only source that can be right. */
      await sendInertFileStream(res, a.contentType, a.fileName, body.stream, `attachment ${id}`, body.size);
      return;
    }
    res.set(inertFileHeaders(a.contentType, a.fileName));
    res.send(body.data);
  }
}

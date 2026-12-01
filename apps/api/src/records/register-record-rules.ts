import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { isPartEntity, fileRegisterOf } from './file-parts';
import { normaliseRegister } from './record-registers';
import { governanceReadReach } from '../governance/report-read-permissions';
import {
  HARDSHIP_CIRCUMSTANCES, HARDSHIP_REFUSAL_DOCUMENTS, mayReadHardshipCircumstances,
} from '../rates/hardship-access';

/* =============================================================================
 * A MODULE PERMISSION IS NOT ALWAYS THE WHOLE RULE, FOR THE RECORDS MACHINERY
 * TOO.
 *
 * ========================= WHAT THIS EXISTS TO STOP ==========================
 *
 * `gov_report` became a records register in this delivery, because a report to
 * Council can carry documents and until now those documents were described,
 * counted and exported under a register no mapping screen offered and nothing
 * could sentence. That is the right fix and it has a consequence that has to be
 * handled in the same breath: the records machinery now has TWO more ways to ask
 * about a report's documents.
 *
 *     GET /api/records/file/gov_report/<id>        the file, with every document
 *                                                  on it by name, date and size
 *     GET /api/disposal/record/gov_report/<id>     the Records panel, the same
 *                                                  documents with their sentence
 *
 * Both of those authorise on the owning module's view permission or on
 * `disposal.view`, which for every other register in the product is exactly the
 * whole rule. Governance was the first module where it is not, and rates is now
 * the second (see hardshipCircumstancesRule below). ReportService
 * .accessFor opens nothing on `governance.view` alone, and a CONFIDENTIAL report
 * needs `governance.confidential` on top of a wide governance permission. Left
 * ungated, an officer holding `governance.view` (or a records officer holding
 * `disposal.view` and no governance permission whatever) could have read
 *
 *     "T26-14 tender evaluation - schedule of rates.csv"
 *
 * off the file of a confidential tender report they are refused on the report
 * screen and refused on /api/attachments. THE FILE NAME IS THE DISCLOSURE, and
 * that is not an opinion formed here: migration 0274 closed the same hole in the
 * PUBLIC business paper, where it says that the first council to attach a
 * tendered rates spreadsheet to a report with a confidential annexure "would have
 * published its file name to the world". Making a register visible must not make
 * its contents list visible to somebody the register's own module refuses.
 *
 * The bytes were never reachable this way. A download goes through
 * /api/attachments/:id/download, which has asked property.gov_report_may_read
 * since migration 0275, so what these two routes leak is the LIST. A list of the
 * documents on a closed-session report is the thing a person actually wants when
 * they cannot have the documents.
 *
 * ===================== WHY IT IS A TABLE AND NOT AN `IF` =====================
 *
 * The shape is copied deliberately from `ENTITY_ACCESS` in
 * attachments/attachments.controller.ts, which was rebuilt to carry, for each
 * entity, the owning module, whether a record-level rule applies, and a written
 * reason per row, precisely so that "there is no record rule here" is a decision
 * somebody wrote down rather than an absence nobody noticed. Every register
 * LGERP knows about is listed below with one or the other, so the next register to
 * arrive is a row somebody has to fill in.
 *
 * A rule can only ever NARROW what the module permission already allowed. It runs
 * after it, never instead of it, which is what makes adding one safe: it cannot
 * open a door.
 *
 * ---- Two maps of one fact, which is how one of them drifts ------------------
 *
 * This is the SECOND table of "which register has a record-level read rule", and
 * that is not ideal. The first is `ENTITY_ACCESS`, which keys on an
 * ATTACHMENT'S entity code rather than on a register, and which this delivery
 * was not permitted to edit. The two cannot silently disagree about the RULE,
 * because both ask the one SQL statement of it (property.gov_report_may_read,
 * migration 0275) rather than keeping a predicate of their own. They can
 * disagree about WHICH REGISTERS HAVE ONE, and that is the drift worth naming:
 * the right end state is one table, in this file, that the attachments controller
 * reads too. See the handover note for what that would take.
 * ===========================================================================*/

/** Everything a record-level rule is allowed to know about a request. */
export type RegisterReadCheck = {
  council: string;
  /** The signed-in staff user, as AuthGuard attached it. */
  user: any;
  /** The FILE's register, folded. Never a part's entity code. */
  register: string;
  /** The FILE's own record id. Always a validated UUID by the time a rule sees it. */
  recordId: string;
  tenant: TenantService;
};

/**
 * A record-level read rule. It returns for a request that may proceed, and throws
 * with a sentence naming what is needed and why for one that may not.
 */
export type RegisterReadRule = (ctx: RegisterReadCheck) => Promise<void>;

/**
 * "The module permission is the whole rule for this register."
 *
 * Named rather than left as an absent entry, because the two are not the same
 * thing to read: an absent entry is a question nobody asked, and this is an
 * answer.
 */
export const MODULE_IS_THE_WHOLE_RULE: RegisterReadRule | null = null;

/* ---------------------------------------------------------------------------
 * A REPORT TO COUNCIL. The first of the two registers here with a record-level
 * read rule, and the only one whose rule depends on the ROW.
 *
 * ONE STATEMENT, ASKED. property.gov_report_may_read (migration 0275) is the
 * rule: a relationship to the report (author, invited contributor, approver)
 * beats confidentiality; otherwise a wide governance permission opens a report
 * that is not confidential, and a confidential one additionally needs
 * governance.confidential; governance.view on its own opens nothing.
 * ReportService.accessFor asks that function and so does /api/attachments, which
 * is the whole point: a fourth copy of "who may read this report" written in the
 * records module is the option that had to be avoided, because the thing it
 * would drift about is whether a personnel matter is handed to somebody who may
 * not see it.
 *
 * The permission set is reduced to the two booleans the function takes by
 * governance/report-read-permissions.ts, which is the one place those permissions
 * are named. This file does not name them and must not learn to.
 *
 * `disposal.view` DOES NOT BYPASS IT, and that is the decision in this rule
 * rather than a side effect. A records officer may read every file in the council
 * in order to sentence it, and that is the right default for a rate assessment,
 * a personnel file and a WHS incident, all of which they must be able to see to
 * do their job. A closed-session report is the one case where the product already
 * says otherwise in three other places, and a records officer does not need the
 * contents list of a confidential tender report in order to sentence it: the
 * sentencing pass, the disposal run, the register counts and the EDRMS export all
 * read platform.record_metadata directly and are untouched by this rule. What is
 * gated is one OFFICER opening one REPORT'S file on a screen. A council whose
 * records officer genuinely needs to read closed-session business papers grants
 * them governance.confidential, which is what that permission is for.
 * ------------------------------------------------------------------------- */
const govReportReadRule: RegisterReadRule = async ({ council, user, recordId, tenant }) => {
  const reach = governanceReadReach(user?.permissions || []);
  /* AN ID THAT NAMES NO REPORT IS NOT A REPORT THIS RULE CAN REFUSE.
   *
   * property.gov_report_may_read answers false for a report id that does not
   * exist, deliberately and correctly: it is a gate on reading a report, and there
   * is nothing there to read. But these two routes are also the product's answer
   * to "what WOULD a document filed here be sentenced as", which every screen asks
   * with a record that may not exist yet and which db/registercoveragetest.js
   * asserts every register answers in the same words. Refusing that for this one
   * register would break the standing rule the whole mapping design rests on, that
   * the way you map to a disposal class reads the same wherever you are in the
   * system, and it would buy nothing: there are no documents on a record that does
   * not exist, so there is nothing to withhold.
   *
   * It is one statement rather than two round trips, and the existence test is NOT
   * a second copy of the rule: the rule is still the function, and this only asks
   * whether there is a record for it to be about.
   *
   * WHAT IT CONCEDES, STATED. A caller can now tell a uuid that names a report
   * from one that does not, by a 200 against a 403. That a report EXISTS is not
   * withheld anywhere in this product on purpose: migration 0275 records that the
   * register returns a confidential report's ROW to everybody while withholding
   * its content, "so a refusal here admits nothing that the list did not already
   * show". What must never be conceded is the report's CONTENT or the NAMES of its
   * documents, and neither is: a 403 carries the rule and no file name, and a 200
   * on a non-existent id carries no documents because there are none. */
  const ok = (await tenant.query<any>(council,
    `SELECT NOT EXISTS (SELECT 1 FROM property.gov_report r WHERE r.id = $1)
            OR property.gov_report_may_read($1,$2,$3,$4) AS ok`,
    [recordId, user?.id ?? null, reach.wide, reach.confidential]))[0]?.ok === true;
  if (ok) return;
  /* A refusal that says something useful. Whoever hits this holds a real
     permission and has just been told no, and the failure they will otherwise
     assume is that the screen is broken. So it names the rule, names the report
     as the thing the rule is about, and points at the report screen, where the
     identical refusal is already explained in the same words. */
  throw new ForbiddenException(
    'This file belongs to a report that is not open to you. A report is readable by its author, by an officer '
    + 'invited to contribute to it, by an approver in its chain, or with one of the wider governance permissions, '
    + 'and a confidential report needs governance.confidential as well. governance.view lets you see that the '
    + 'report exists, not read it, and disposal.view does not open a closed session business paper either. Its '
    + 'documents are sentenced and exported with everything else; what is withheld here is the list of them. Open '
    + 'the report itself: if it will not open, this is the same refusal and not a fault in this screen.');
};

/* ---------------------------------------------------------------------------
 * A RATES HARDSHIP APPLICATION. The second register where the module permission
 * is not the whole rule, and the one where the FILE NAME is the entire
 * disclosure rather than merely part of it.
 *
 * ---- WHAT WAS REACHABLE, AND HOW ----------------------------------------
 *
 * `rates.hardship_read` (rates/hardship-access.ts) was added because `rates.view`
 * reached a resident's financial circumstances: the reason for hardship in their
 * own words, the household means test, the pension type and Centrelink reference,
 * and the supporting documents. Every door was closed in that pass — the register,
 * the application, /api/attachments and its download, the low-code runner — except
 * the two this file governs:
 *
 *     GET /api/records/file/hardship_application/<id>   the file, every document
 *                                                       on it by name, date, size
 *     GET /api/disposal/record/hardship_application/<id>  the Records panel, the
 *                                                       same documents sentenced
 *
 * Both authorise on the owning module's view permission (`rates.view`, from
 * REGISTER_MODULES in disposal/type-registry.ts) or on `disposal.view`, and this
 * entry said MODULE_IS_THE_WHOLE_RULE, which had been true of this register up to
 * the moment the split was made and was false the moment after.
 *
 * What an officer with nothing but `rates.view` — the shipped `read_only` role,
 * which is what a council gives a counter or enquiries officer on their first day
 * — could still read there is a list like this, against a named ratepayer at a
 * named address:
 *
 *     Centrelink income statement.pdf
 *     Bank statements Oct-Dec.pdf
 *     Medical certificate.pdf
 *
 * The bytes were never reachable this way: a download goes through
 * /api/attachments/:id/download, which has asked for this permission since the
 * split. So what these two routes leak is the LIST, and on THIS register the list
 * is worse than it is on a closed-session report. "Centrelink income statement"
 * on a named resident's file does not merely hint at the content of a document:
 * it IS the disclosure, complete, without anybody opening anything. The file name
 * is the fact that this household is on a pension, and the medical certificate
 * beside it is the reason. The same sentence this file already applies to a
 * tendered rates spreadsheet applies here with nothing left to infer.
 *
 * ---- WHY THIS RULE IS A PERMISSION TEST AND NOT A PREDICATE --------------
 *
 * Because nothing about which hardship application it is changes the answer.
 * rates/hardship-access.ts states that at length and it is worth repeating here
 * in one line: there is no such thing as a non-confidential hardship
 * application — every one of them is a household's finances — so, unlike
 * `gov_report`, there is no row to ask about and no SQL statement to ask. The
 * rule is therefore a call into the one file that names the permission, and this
 * file does not name it and must not learn to: `HARDSHIP_CIRCUMSTANCES` and the
 * refusal below are both imported.
 *
 * COST: zero queries. The gov_report rule spends one round trip; this one spends
 * a string comparison over the permission array the guard already attached, on a
 * path that is about to read a file's worth of documents anyway. Nothing was
 * added to any read path that a council can measure.
 *
 * AN ID THAT NAMES NO APPLICATION IS REFUSED TOO, and that is the opposite of
 * the carve-out the gov_report rule makes, deliberately. That carve-out exists
 * because `gov_report_may_read` answers false for a report that does not exist,
 * which would have broken the standing rule that "what WOULD a document filed
 * here be sentenced as" reads the same on every register — a question every
 * mapping screen asks with a record that may not exist yet. It costs nothing
 * there because a 403 on a real report and a 200 on a non-existent id disclose
 * the same thing: that reports exist, which the register already shows. Here
 * there is nothing to carve out: an officer without the permission may not read
 * the answer for ANY hardship application, existing or not, so the rule does not
 * have to look at the row and does not. db/registercoveragetest.js walks every
 * register with an id that names nothing, and it walks it as an administrator,
 * who holds '*' and therefore holds this.
 *
 * ---- `disposal.view` DOES NOT BYPASS IT. THE DECISION, AND ITS LIMITS ----
 *
 * A records officer holding `disposal.view` and no rates permission whatever
 * reaches this route today, and the previous pass established the principle this
 * turns on: SENTENCING IS NOT GATED, ONE OFFICER OPENING ONE FILE IS. Applied
 * here, that means the following are untouched and go on working for somebody who
 * holds only the records permissions, exactly as they do for every other
 * register:
 *
 *   • the sentencing pass, the resentencing pass and the disposal run — they read
 *     platform.record_metadata and disposal.record_sentence directly and never
 *     come through this rule;
 *   • the register counts, the mapping overview and the "documents that resolve
 *     to nothing" figure — same tables, same answer;
 *   • the EDRMS export, which hands the corpus to the council's records system
 *     with its titles and classifications;
 *   • the whole of the hardship register at `rates.view`: THAT an application
 *     exists, on which assessment, at which address, what relief was sought, what
 *     stage it is at and what was decided. That tier is exactly what a counter
 *     needs and it is unchanged.
 *
 * What is gated is ONE OFFICER OPENING ONE RESIDENT'S HARDSHIP FILE ON A SCREEN
 * and reading the names of the documents on it. A records officer does not need
 * that in order to sentence hardship documents: the sentence is a property of the
 * REGISTER (this register has no record type, so one mapping covers all of it),
 * and nothing in the mapping decision depends on what any one applicant sent in.
 *
 * WHERE THAT DIFFERS FROM THE REPORT, AND WHY THE ANSWER IS THE SAME. For a
 * confidential report the product could point at three other places that already
 * said no, and at `governance.confidential` as the permission a council grants
 * when its records officer genuinely needs closed-session papers. Here there is
 * exactly one such place — the hardship module itself — and the permission a
 * council grants is `rates.hardship_read`. That is a DIFFERENT balance to strike,
 * because a records officer who is refused a report can still read the report's
 * title in the business paper, and a records officer refused here sees the file
 * as empty of names. It is struck the same way for the reason the split was made
 * at all: the reach measured was every household's finances readable by every
 * role a council hands out on somebody's first day, and a records officer is one
 * of those roles — the shipped `records_officer` role holds `rates.view` and
 * `lowcode.*` and nothing that says a council decided they should assess
 * hardship. A council that wants its records officer to read these files grants
 * them the permission, in one place, on purpose; that is what the permission is
 * for and the refusal says so.
 *
 * THIS IS THE OWNER'S CALL TO REVERSE IF SHE WANTS IT REVERSED, and it is the
 * only way the two registers could be made to disagree: letting `disposal.view`
 * through here would mean a records officer sees "Centrelink income statement" on
 * a named resident's file with no rates permission at all, which is the exact
 * sentence the split was written to stop, arriving through a different screen.
 * ------------------------------------------------------------------------- */
const hardshipCircumstancesRule: RegisterReadRule = async ({ user }) => {
  if (mayReadHardshipCircumstances(user?.permissions || [])) return;
  /* The refusal is the module's own words about DOCUMENTS — the same sentence
     /api/attachments throws when it refuses the list on the record's own screen,
     so an officer who meets it twice meets it once. Two sentences are added here
     and nowhere else, because they are about THIS door: that `disposal.view` does
     not open it either, and that the documents are still described, sentenced and
     exported, which is the thing a records officer is about to assume has broken. */
  throw new ForbiddenException(
    `${HARDSHIP_REFUSAL_DOCUMENTS} The file name is the whole of the disclosure here — "Centrelink income statement" `
    + 'on a named resident\'s file says what is in it without anybody opening it — so this list is refused and not '
    + 'merely the documents. disposal.view does not open it either: a hardship application is sentenced as a '
    + 'register and needs no reading of anybody\'s file to sentence, so the sentencing pass, the disposal run, the '
    + 'register counts and the EDRMS export are untouched and still see every document. If reading these files is '
    + `part of your job, an administrator can grant ${HARDSHIP_CIRCUMSTANCES} in Administration → Users & Roles.`);
};

/**
 * EVERY REGISTER, AND WHETHER READING ITS FILE NEEDS MORE THAN THE MODULE.
 *
 * A register missing from this map is treated as MODULE_IS_THE_WHOLE_RULE, which
 * is the same answer every register gave before this file existed and therefore
 * changes nothing that was working. It is listed explicitly all the same, with
 * the reason beside it, so that a new register is a row to fill in rather than a
 * silence.
 *
 * The per-entity notes in `ENTITY_ACCESS` (attachments/attachments.controller.ts)
 * are the long form of every `MODULE_IS_THE_WHOLE_RULE` below, and they were
 * checked module by module against each module's own detail route rather than
 * assumed: property.view alone opens a property, customers.view alone opens a
 * customer, and so on. They are not repeated here.
 *
 * ONE OF THOSE NOTES HAS BEEN OVERTAKEN, AND SAYING SO IS THE POINT OF THIS
 * PARAGRAPH. It read "rates.view alone opens a hardship application", which was
 * true when it was written and stopped being true the day rates/hardship-access.ts
 * split the FACT of an application from the CIRCUMSTANCES behind it. That is what
 * the second rule below is, and it is the shape every future one will have: a
 * module tightens its own door and this table is the other two doors that have to
 * be told. The right end state remains one table, in this file, that the
 * attachments controller reads too.
 */
const REGISTER_READ_RULES: Record<string, RegisterReadRule | null> = {
  property: MODULE_IS_THE_WHOLE_RULE,
  parcel: MODULE_IS_THE_WHOLE_RULE,
  improvement: MODULE_IS_THE_WHOLE_RULE,
  rate_assessment: MODULE_IS_THE_WHOLE_RULE,
  // The second exception. See hardshipCircumstancesRule above: rates.view opens
  // the FACT of an application and rates.hardship_read opens the circumstances,
  // and on this register the names of the documents ARE the circumstances.
  hardship_application: hardshipCircumstancesRule,
  customer: MODULE_IS_THE_WHOLE_RULE,
  permit: MODULE_IS_THE_WHOLE_RULE,
  planning_application: MODULE_IS_THE_WHOLE_RULE,
  asset: MODULE_IS_THE_WHOLE_RULE,
  service_request: MODULE_IS_THE_WHOLE_RULE,
  waste_booking: MODULE_IS_THE_WHOLE_RULE,
  venue_booking: MODULE_IS_THE_WHOLE_RULE,
  knowledge_base: MODULE_IS_THE_WHOLE_RULE,
  hr_position: MODULE_IS_THE_WHOLE_RULE,
  hr_employee: MODULE_IS_THE_WHOLE_RULE,
  hr_approval: MODULE_IS_THE_WHOLE_RULE,
  whs_incident: MODULE_IS_THE_WHOLE_RULE,
  timesheet: MODULE_IS_THE_WHOLE_RULE,
  /* Finance and procurement. MODULE_IS_THE_WHOLE_RULE, seven times, and the one
     to watch is `procurement_tender`: a tender response is
     commercial-in-confidence, and the day procurement grows a probity permission
     this is the row that changes, here, once, for all three doors. */
  ar_invoice: MODULE_IS_THE_WHOLE_RULE,
  ap_invoice: MODULE_IS_THE_WHOLE_RULE,
  pcard_txn: MODULE_IS_THE_WHOLE_RULE,
  job: MODULE_IS_THE_WHOLE_RULE,
  gl_journal: MODULE_IS_THE_WHOLE_RULE,
  purchase_requisition: MODULE_IS_THE_WHOLE_RULE,
  purchase_order: MODULE_IS_THE_WHOLE_RULE,
  procurement_tender: MODULE_IS_THE_WHOLE_RULE,
  procurement_contract: MODULE_IS_THE_WHOLE_RULE,
  planning_agreement: MODULE_IS_THE_WHOLE_RULE,
  contribution_security: MODULE_IS_THE_WHOLE_RULE,
  grant_application: MODULE_IS_THE_WHOLE_RULE,
  sg_application: MODULE_IS_THE_WHOLE_RULE,
  // The one exception. See govReportReadRule above.
  gov_report: govReportReadRule,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The record-level read rule for a register, or null where there is none. */
export function registerReadRule(register: string): RegisterReadRule | null {
  return REGISTER_READ_RULES[normaliseRegister(register, '')] ?? MODULE_IS_THE_WHOLE_RULE;
}

/** Does any register carry a record-level read rule at all? Used by the tests. */
export const REGISTERS_WITH_A_RECORD_RULE: string[] =
  Object.keys(REGISTER_READ_RULES).filter((r) => !!REGISTER_READ_RULES[r]);

/**
 * APPLY THE RECORD-LEVEL RULE FOR WHAT IS BEING ASKED ABOUT, IF THERE IS ONE.
 *
 * `entityRaw` is what the caller asked for, which may be a register code or the
 * entity code of a PART raised on one. The rule is keyed on the FILE's register,
 * because that is what owns the documents.
 *
 * A PART OF A FILE WHOSE REGISTER CARRIES A RULE IS REFUSED rather than checked.
 * A rule takes the id of the record it is about, and for a part the caller has
 * given the PART's id, which names a row in a different table: asking
 * property.gov_report_may_read about a referral's uuid would answer false today
 * and could answer anything at all if two registers ever shared an id space. No
 * part resolves to `gov_report` (governance raises nothing on a report; a
 * report's documents are the report's), so this refuses nothing that exists.
 * Resolving the part up to its file first is one query and the right fix the day
 * a part does resolve there; failing closed until then is the safe direction for
 * a derivation to fail in, and the day it stops being hypothetical somebody gets
 * a 403 and reads this paragraph instead of getting an answer built on the wrong
 * uuid.
 */
export async function applyRegisterReadRule(ctx: {
  council: string; user: any; entityRaw: string; recordId: string; tenant: TenantService;
}): Promise<void> {
  const asked = normaliseRegister(ctx.entityRaw, '');
  const register = fileRegisterOf(asked);
  const rule = registerReadRule(register);
  if (!rule) return;
  if (isPartEntity(asked)) {
    throw new ForbiddenException(
      `Documents raised on a ${asked} are governed by the rule on the ${register} they belong to, and that rule `
      + 'is about the record itself rather than the part. Open the record and read its file there.');
  }
  const id = String(ctx.recordId ?? '');
  if (!UUID.test(id)) {
    throw new BadRequestException('A file of this kind is identified by the record id of the record it belongs to.');
  }
  await rule({ council: ctx.council, user: ctx.user, register, recordId: id, tenant: ctx.tenant });
}

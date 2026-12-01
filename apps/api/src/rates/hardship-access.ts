import { ForbiddenException } from '@nestjs/common';
import { hasPermission } from '../auth/auth.decorators';

/* =============================================================================
 * WHO MAY READ A RESIDENT'S FINANCIAL CIRCUMSTANCES.
 *
 * The one place the hardship permissions are named, for the same reason
 * governance/report-read-permissions.ts is the one place the governance ones are:
 * a hardship application is reached through four different doors (the rates
 * register, the application itself, the generic attachments route, the low-code
 * query runner) and a permission string written out four times is a rule that
 * drifts in three of them. Import from here; do not re-type the string.
 *
 * ===========================================================================
 *  WHAT WAS REACHABLE, AND BY WHOM. MEASURED, NOT ARGUED.
 * ===========================================================================
 *
 * Until this file existed, `rates.view` was the whole of the authorisation on a
 * hardship application. Measured on a freshly seeded DEMO council against the
 * SHIPPED `read_only` role (customers.view, property.view, rates.view,
 * lowcode.run and eleven other module views, which is the role a council gives a
 * counter or enquiries officer on their first day):
 *
 *   GET /api/rates/hardship                                        200
 *        -> every application in the council, each with the reason for hardship
 *           in the resident's own words, the hardship category, their annual
 *           income and the rates-to-income ratio.
 *   GET /api/rates/hardship/:id                                    200
 *        -> and on one application: the household's income, expenses, assets and
 *           liabilities line by line, the pension type, the PENSIONER CONCESSION
 *           CARD NUMBER and the CENTRELINK REFERENCE, the officer's assessment
 *           notes, and the applicant's home phone, email and postal address.
 *   GET /api/attachments?entityCode=hardship_application&recordId=:id   200
 *   GET /api/attachments/:id/download                              200
 *        -> the Centrelink income statement itself.
 *   GET /api/meta/runtime/queries/<any query over table:hardship_application>  200
 *        -> the same, for every resident at once, as a list that can be exported.
 *
 * The shipped `records_officer` role is worse again: it holds `rates.view` AND
 * `lowcode.*`, so it can BUILD that query as well as run one somebody else built.
 *
 * None of this was an oversight in one place. It was the absence of a rule: the
 * rates module had no record-level rule anywhere in it, and the generic
 * attachments route is deliberately exactly as strong as the record it serves
 * documents for, so the documents were reachable because the application was.
 * That is why gating the attachment alone was refused when it was first reported:
 * it would have produced a product that looks locked and is not, with the reason
 * readable on the record and the scan of the same statement refused.
 *
 * ===========================================================================
 *  THE SPLIT: "AN ARRANGEMENT EXISTS" IS NOT "HERE IS WHY"
 * ===========================================================================
 *
 * A rates officer taking a payment at the counter needs to know that an
 * arrangement is in place, or that an application is in flight, so that they do
 * not start recovery against somebody the council has already agreed terms with.
 * They do not need to read that the applicant lost their job. Those are two
 * different disclosures with two different audiences, so they are two tiers and
 * not one gate:
 *
 *   `rates.view`               THAT there is an application, on which assessment,
 *                              at which address, what relief was sought, what
 *                              stage it is at, for how much, when it was lodged
 *                              and when it was decided. `redactHardshipRow`
 *                              below is that tier, exactly.
 *
 *   + HARDSHIP_CIRCUMSTANCES   WHY: the reason in the resident's words, the
 *                              hardship category, the means test, the household
 *                              finances, the pension and Centrelink identifiers,
 *                              the officer's assessment notes, and every document
 *                              on the file.
 *
 * Four things stay on `rates.view` on purpose, and each is on the "arrangement
 * exists" side of that line rather than an oversight:
 *
 *   • `GET /api/rates/assessments/:id` returns the latest application as relief
 *     type, status, amount and applied date. No reason, no means. It is the flag
 *     the counter needs and it is the one AssessmentView renders.
 *   • `GET /api/customers/:id/applications` lists the same four fields plus the
 *     assessment number, and counts them for the 360 view's badge.
 *   • The ledger line an approval posts is `method='hardship'`, reason
 *     "Interest remission (hardship)" or "Write-off (hardship)". A write-off
 *     against an assessment is a financial record a rates officer must be able to
 *     read, and it carries no circumstances.
 *   • `property.payment_arrangement` is the arrangement, not the application.
 *
 * ===========================================================================
 *  WHY A NEW PERMISSION AND NOT AN EXISTING ONE
 * ===========================================================================
 *
 * Three existing permissions were considered and each was rejected for a reason,
 * because a new permission is one no role holds until somebody grants it and that
 * is a real cost:
 *
 *   `rates.hardship` (the permission that logs and decides an application).
 *     Nearly right, and rejected because it collapses two axes that must stay
 *     apart. Approving a write-off or an interest remission posts a credit to the
 *     ledger, so `rates.hardship` is a MONEY authority. Reusing it for reading
 *     would mean a council could not let anybody read a hardship application
 *     without also letting them reduce a debt: no team leader taking the phone
 *     call, no community support officer, no internal auditor, without handing out
 *     the power to write money off. It would also have made the READ permission
 *     something a council must think twice about granting, which is the opposite
 *     of what this change wants.
 *
 *   `governance.confidential`. This is what was reused last round, and rightly:
 *     the record in question there WAS a governance record, and that permission is
 *     the governance module's own statement of "may read closed session material".
 *     A hardship application is not a governance record. Reusing it here would
 *     mean a rates officer had to be handed every closed session business paper in
 *     the council, including personnel matters and legal advice, in order to read
 *     a Centrelink statement. That is not least privilege, it is the opposite.
 *
 *   `privacy.view` (the privacy module). It is the data protection officer's
 *     permission: the personal data register, the erasure queue, the retention
 *     census. It says "this person administers the council's privacy obligations",
 *     not "this person assesses hardship applications". The two populations barely
 *     overlap.
 *
 * ===========================================================================
 *  WHAT A COUNCIL UPGRADING SEES
 * ===========================================================================
 *
 * Nothing breaks for the people who do this work, and that is arranged rather
 * than hoped for. `hasPermission` honours `*` and `<module>.*`, so:
 *
 *   administrator   ('*')          holds it already.
 *   rates_officer   ('rates.*')    holds it already.
 *   finance_officer (an explicit list including 'rates.hardship' and NOT
 *                    'rates.edit') is the role that actually assesses hardship in
 *                    a council, and it is granted the new permission by
 *                    db/seed/0125, which grants it to EVERY role that already
 *                    holds `rates.hardship` explicitly. A council's own
 *                    hand-made roles are therefore covered too, because a council
 *                    that already decided who assesses hardship has already made
 *                    this decision.
 *   records_officer ('rates.view', 'lowcode.*')  loses the reason and keeps the
 *   read_only       ('rates.view', 'lowcode.run') fact of the application. This
 *                    is the change, and it is the point of it.
 *
 * ONE OUTAGE WAS FOUND AND FIXED RATHER THAN CREATED. `finance_officer` holds
 * `rates.hardship` and not `rates.edit`, and the attachments route asked for
 * `rates.edit` to file a document. So the one shipped role whose job is to assess
 * hardship could not attach the Centrelink statement it assesses. Writes on a
 * hardship application's documents now ask for `rates.hardship`, the same
 * permission the application's own save and decision routes ask for, which fixes
 * that and makes the generic route agree with the record's own controller.
 *
 * ===========================================================================
 *  WHY THIS IS NOT A RECORD-LEVEL RULE IN SQL
 * ===========================================================================
 *
 * `gov_report` needed one (property.gov_report_may_read, migration 0275) because
 * whether a report may be read depends on the ROW: who wrote it, who was invited
 * to contribute, whether it is confidential. Nothing about a hardship application
 * depends on the row. There is no such thing as a non-confidential hardship
 * application: every one of them is a household's finances. So the rule is a
 * permission test and not a predicate, and lifting it into the database would buy
 * a round trip per read to answer a question that has the same answer for every
 * row. The "one capability in one place" property is held the other way, the way
 * governance/report-read-permissions.ts holds it: this file is that one place,
 * and the four callers import it.
 *
 * Cost, therefore: zero extra queries on any path. Measured in db/ratestest.js.
 * ===========================================================================*/

/**
 * May read a resident's financial circumstances: the reason for hardship, the
 * means test behind it, and the documents supporting it.
 *
 * Enforced in code rather than by `@RequirePermission`, deliberately and for the
 * same reason `governance.confidential` is (governance.controller.ts
 * requireConfidential) and `admin.config` is on the records export
 * (records-export.controller.ts requireConfig): AuthGuard's refusal is
 * "You don't have permission to do this (x required)", and an officer who reads
 * that about a hardship application concludes the product is broken. The sentence
 * below is the whole point of the gate, so the gate has to be where the sentence
 * can be thrown. `rates.view` is still enforced by the guard underneath it, from
 * the @PermModule('rates') on RatesController, so this is an additional
 * permission and never an alternative to being in the module at all.
 */
export const HARDSHIP_CIRCUMSTANCES = 'rates.hardship_read';

/**
 * May log, edit, clone and decide a hardship application, and may file or remove
 * a document on one. It already existed and is unchanged; it is named here so
 * that the attachments route can ask for the same permission the application's
 * own routes ask for instead of inventing `rates.edit`.
 */
export const HARDSHIP_ASSESS = 'rates.hardship';

export function mayReadHardshipCircumstances(permissions: string[] | undefined): boolean {
  return hasPermission(permissions, HARDSHIP_CIRCUMSTANCES);
}

/**
 * The refusal, in the style of the existing ones: what is needed, why it is
 * needed, what the officer CAN still see, and the fact that this is a decision
 * somebody made and not a fault. Three of them, because the three doors an
 * officer arrives at are genuinely different acts and a sentence about documents
 * read on the record's own screen would be wrong.
 */
export const HARDSHIP_REFUSAL_RECORD =
  'A hardship application is a resident’s financial circumstances, so reading one needs the '
  + `${HARDSHIP_CIRCUMSTANCES} permission as well as rates.view. What is on it is the household’s income and `
  + 'expenses line by line, the pension type and Centrelink reference, and the reason for hardship in the '
  + 'resident’s own words. That is why rates.view shows you THAT an application exists, on which assessment, '
  + 'what relief was sought and what was decided, and not why it was made: a rates officer taking a payment needs '
  + 'to know an arrangement is in place, which the register and the assessment still tell you. Nothing is broken. '
  + `If assessing hardship is part of your job, an administrator can grant ${HARDSHIP_CIRCUMSTANCES} in `
  + 'Administration → Users & Roles.';

export const HARDSHIP_REFUSAL_DOCUMENTS =
  'These documents belong to a hardship application, so they are a resident’s financial circumstances: a '
  + 'Centrelink income statement, three months of bank statements, a medical certificate. Reading them needs the '
  + `${HARDSHIP_CIRCUMSTANCES} permission as well as rates.view, which is the same permission the application `
  + 'itself needs, because the scan of the statement and the reason typed above it are one disclosure and not two. '
  + 'rates.view lets you see that an application exists on this assessment and what was decided on it. Open the '
  + 'application itself: if it will not open, this is the same refusal and not a fault in the documents panel.';

export const HARDSHIP_REFUSAL_ATTACH =
  `Filing or removing a document on a hardship application needs the ${HARDSHIP_ASSESS} permission, the one that `
  + 'logs and decides an application, rather than rates.edit. Everything on this file is a resident’s financial '
  + 'evidence collected for one decision, so the officer who puts it there is the officer who assesses it. This is '
  + 'the same permission the application’s own save and decision routes ask for, so a screen that let you log the '
  + 'application will let you attach to it.';

/** Throws the sentence above unless this permission set may read circumstances. */
export function assertMayReadHardshipCircumstances(permissions: string[] | undefined): void {
  if (mayReadHardshipCircumstances(permissions)) return;
  throw new ForbiddenException(HARDSHIP_REFUSAL_RECORD);
}

/**
 * The register row an officer with `rates.view` and nothing more is entitled to:
 * THAT an application exists, and everything needed to act on that fact at a
 * counter. It is an allow-list and not a delete-list, deliberately, so that a
 * column added to `listHardship` tomorrow is hidden until somebody decides it is
 * safe rather than exposed until somebody notices.
 *
 * `applicant` survives on purpose. The row already names the assessment and the
 * property address, the ratepayer's name is one click away under customers.view,
 * and a hardship register at a counter that cannot say whose account it is about
 * is a register nobody can use. The name is not the secret here; the reason is.
 *
 * `circumstancesRedacted` rides on the row rather than wrapping the array,
 * because the response shape is an array that five suites and the register screen
 * already depend on. It is what lets the Hardship screen drop the columns it
 * cannot fill and put an explanation where they were, instead of drawing a table
 * of em dashes.
 */
const ARRANGEMENT_EXISTS_FIELDS = [
  'id', 'assessmentId', 'assessmentNumber', 'address', 'applicant',
  'reliefType', 'status', 'amount', 'balance',
  'appliedDate', 'decisionDate', 'reviewDate', 'decidedBy',
];

export function redactHardshipRow(row: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const k of ARRANGEMENT_EXISTS_FIELDS) if (k in row) out[k] = row[k];
  out.circumstancesRedacted = true;
  return out;
}

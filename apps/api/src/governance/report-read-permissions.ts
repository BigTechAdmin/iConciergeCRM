import { hasPermission } from '../auth/auth.decorators';

/* =============================================================================
 * THE PERMISSION HALF OF "WHO MAY READ A REPORT", NAMED ONCE.
 *
 * property.gov_report_may_read (migration 0275) owns the rule: a relationship to
 * the report, or a wide governance permission, and governance.confidential on top
 * where the report is confidential. It deliberately does not know the permission
 * NAMES, because the wildcard rules ('*', 'governance.*') live in exactly one
 * function — hasPermission() — and a second copy of those in SQL would be a
 * second permission engine to keep in step.
 *
 * So the predicate takes two booleans, and this file is the one place that
 * decides what they mean. It exists as its own file rather than as an export from
 * report.service.ts because its second caller is the GENERIC attachment route,
 * which must be able to reduce a permission set to those two booleans without
 * importing a governance service, a governance module or anything that needs
 * dependency injection. A pure function with one import is the whole of the
 * coupling that fix is allowed to cost.
 * ===========================================================================*/

/**
 * The governance permissions that reach a report WITHOUT any relationship to it.
 *
 * These are the people whose work is the meeting cycle rather than any one
 * report: the governance officer, the minute taker, the publisher, the reviewer
 * and the authoriser. Read it as "this officer works on meetings", not as "this
 * officer may read everything" — confidentiality is applied on top, and
 * governance.meeting does not open a confidential report.
 *
 * governance.view is NOT in this list and must not be added to it. It is
 * permission to ASK — to open the register, to see that a report exists, to reach
 * the routes at all. It has never been permission to read a particular report's
 * content, which is what let the register return a confidential report's row to
 * everybody and withhold what is in it.
 *
 * governance.edit is not here either: being able to write in this module is not
 * being able to read somebody else's report.
 */
export const GOVERNANCE_WIDE_READ = [
  'governance.confidential', 'governance.meeting', 'governance.publish', 'governance.review', 'governance.authorise',
];

/** What property.gov_report_may_read needs to know about a permission set. */
export type GovernanceReadReach = {
  /** Holds a permission that opens a report this officer has no relationship to. */
  wide: boolean;
  /** Holds governance.confidential — the sharpest permission in the module. */
  confidential: boolean;
};

/**
 * Reduce a permission set to the two booleans the predicate takes.
 *
 * '*' is answered explicitly as well as through hasPermission, so an
 * administrator is never refused a report because a wildcard was expanded
 * differently in two places.
 */
export function governanceReadReach(permissions: string[] | undefined): GovernanceReadReach {
  const perms = permissions || [];
  const star = perms.includes('*');
  return {
    wide: star || GOVERNANCE_WIDE_READ.some((p) => hasPermission(perms, p)),
    confidential: star || hasPermission(perms, 'governance.confidential'),
  };
}

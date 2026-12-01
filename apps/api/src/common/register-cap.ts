/**
 * WHAT A CAPPED REGISTER OWES THE OFFICER.
 *
 * About forty read endpoints in this API return the first 200, 300 or 500 rows
 * of a register and stop. The staff grid then filters, sorts and pages THOSE
 * ROWS IN THE BROWSER. On the demo dataset that is invisible, because no table
 * in it reaches five hundred rows. On a council with a real history it is the
 * most damaging defect in the product: an officer opens a register, types a
 * filter, is told "Page 1 of 1, 3 records", and concludes the record does not
 * exist. It does. It was row 900 of a register that was cut off at 500 before
 * the filter ever ran. A register that hides records while presenting itself as
 * complete costs more trust than a slow one ever could.
 *
 * Two endpoints were fixed first and set the house pattern: the service request
 * register (sr.service.ts) and the rates arrears list (rates.service.ts). This
 * module is that pattern written down once so the remaining registers do not
 * each invent their own.
 *
 * THE SHAPE. A register that cannot be trusted to be complete must return three
 * facts and not two: how many rows it is showing, how many there really are, and
 * the cap it applied. `truncated` is derived rather than guessed, because
 * "the row count is exactly the cap" is an inference and a register that happens
 * to hold exactly five hundred rows makes it a wrong one.
 *
 * WHERE THE TOTAL COMES FROM. Always the database, over the WHOLE predicate,
 * never a reduce over the rows that came back. A count of the page is not a
 * total; it is the cap wearing a total's clothes. That distinction matters most
 * where the number is money: an officer can accept seeing 500 of 900 rows, but a
 * TOTAL that silently adds up only 500 of them is a wrong number on a report.
 *
 * WHY THE COUNT IS A SEPARATE CALL. The owner has said this deployment may carry
 * very high concurrency and cannot accept degradation, so a COUNT(*) bolted onto
 * every register load would be a self-inflicted wound worse than the bug. The
 * list read is the hot path and is left exactly as it was; the count is its own
 * endpoint, issued once when the screen opens rather than on every keystroke,
 * and it is a bare count over the same predicate so it never builds the row
 * payload. Measured on the 40,000-property / 250,000-request scale database:
 * counting determined development applications is 4.7 ms, and the heaviest one
 * added here (properties with no active assessment, an anti-join across 40,000
 * properties and 40,000 assessments) is 43 ms on a screen that is opened
 * deliberately rather than all day.
 *
 * WHAT THIS IS NOT. It is not server-side paging. Paging is the proper answer
 * and is a much larger change, and a half-migrated register is worse than an
 * honest capped one. This is the part that cannot wait: the register stops
 * claiming to be the whole register.
 */

/**
 * What a register's count endpoint returns.
 *
 * `total` is the true number of rows matching the filters, counted in the
 * database. `cap` is the ceiling the list read applies, so the screen can decide
 * for itself whether to say anything at all: when `total <= cap` nothing is
 * hidden and the officer should not be warned about a problem they do not have.
 */
export interface RegisterCount {
  total: number;
  cap: number;
}

/**
 * How many rows a capped register is hiding, for a screen that already holds
 * both numbers. Returns zero when nothing is hidden, so the caller can treat it
 * as a plain truthiness test.
 */
export function hiddenRows(count: RegisterCount | null | undefined, shown: number): number {
  if (!count) return 0;
  return Math.max(0, Number(count.total || 0) - shown);
}

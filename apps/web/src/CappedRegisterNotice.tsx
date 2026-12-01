import { MUT } from './ui';
import './styles/screens/batch2.css';

/* =============================================================================
 * A REGISTER THAT IS NOT SHOWING EVERYTHING HAS TO SAY SO.
 *
 * About forty read endpoints in this product return the first 200, 300 or 500
 * rows of a register and stop, and the grid below then filters, sorts and pages
 * THOSE ROWS IN THE BROWSER. Three screens told the officer that was happening.
 * A hundred and one did not.
 *
 * So on a council with real data an officer opens a register, types a filter
 * into a column, is told "Page 1 of 1, 3 records", and concludes THE RECORD DOES
 * NOT EXIST. It does. It was row 900 of a register that was cut off at 500
 * before the filter ever ran. Nothing on the screen was untrue in isolation;
 * the register simply presented a page as a whole, and the officer believed it.
 *
 * Every test passed, because no table in the demo dataset reaches five hundred
 * rows. The defect only exists at the size where it does the damage.
 *
 * This is the wording the service request register and the rates arrears list
 * settled on, in one place so that the remaining registers do not each invent
 * their own phrasing for the same admission. Three things have to be said and
 * the third is the one that is usually left out:
 *
 *   1. how many rows are on the screen, against how many there really are;
 *   2. that the column filters and the search box below look ONLY at what is on
 *      the screen, so typing into them will not find the missing record;
 *   3. WHAT TO DO INSTEAD. A warning with no next step just tells an officer
 *      their tool is broken. The caller supplies this, because the way to narrow
 *      a rates receipt register (a date range) is not the way to narrow a
 *      permits register (a status), and a vague "try narrowing it" helps nobody.
 *
 * It is deliberately NOT an error style. Nothing has gone wrong, and dressing a
 * cap as a failure trains officers to ignore the red boxes that do matter. It is
 * role="status" in the brand wash, the same as the two registers that already
 * carried it.
 *
 * This is not server-side paging. Paging is the proper answer and is a far
 * larger change, and a half-migrated register is worse than an honest capped
 * one. This is the part that could not wait.
 *
 * ---- WHY THERE IS NOW A THIRD STATE ----------------------------------------
 * THE DEFECT THIS FILE HAD. Eighteen registers were given a `/count` endpoint
 * and this notice, and every one of them called the count as
 *
 *     api.thingCount().then(setCount).catch(() => setCount(null))
 *
 * while `isCapped(null)` was false. So A FAILED COUNT REMOVED THE NOTICE
 * ENTIRELY and the register went straight back to presenting 500 of 40,000 rows
 * as though that were the whole register. The original defect, restored in full
 * by any count failure, in seventeen of the eighteen places it had been fixed.
 *
 * That matters more than it looks, because the count is the SECOND request the
 * screen makes. Whatever refuses or breaks one request — an expired session, a
 * permission the role does not carry, a proxy in front of the API, the network
 * going away mid-load — tends to affect both, so the most likely moment for the
 * count to fail is the moment the officer most needs telling that the register
 * in front of them is short. Several of those counts also carry the money
 * aggregates (total outstanding, total arrears, fees raised), and a money total
 * that silently disappears, or reads as zero, is worse than one that says it
 * could not be read.
 *
 * So a screen's knowledge of its own size is THREE states, not two, and
 * `RegisterSize` below names all three:
 *
 *   • a RegisterCount           the count answered: "showing 500 of 41,203".
 *   • countUnavailable()        the count refused or broke: the register is
 *                               still capped, because the cap is a property of
 *                               the ENDPOINT and is certain whether or not the
 *                               count answered. Only the total is missing.
 *   • null                      not asked yet, or in flight. Say nothing: a
 *                               notice that flickers on every load teaches the
 *                               officer to look past it.
 *
 * WHY THE UNKNOWN-TOTAL STATE IS STILL role="status" AND STILL THE BRAND WASH,
 * not an error box. Two reasons. Nothing the officer did has failed and nothing
 * on the screen is wrong: the rows loaded, and the sentence they need — this is
 * not the whole register, here is how to reach the rest — is word for word the
 * advice they need when the count DID answer. The only difference is that one
 * number is missing from it. And a register whose read genuinely failed already
 * has a red box: DataGrid's `error` prop, which every one of the 104 register
 * sites passes. Painting a cap red as well would put two reds on one screen for
 * two quite different situations, which is how officers learn to ignore both.
 * ========================================================================== */

/** What a register's count endpoint returns: the true total, and the cap the
 *  list read applied. `truncated`, where an endpoint derives it, is the cheapest
 *  and surest signal of all — the endpoint asked for `cap + 1` rows and got
 *  them, so it KNOWS it is short without inferring it from a row count. */
export interface RegisterCount {
  total: number;
  cap: number;
  truncated?: boolean;
}

/** The count endpoint refused or broke, so the total is not known. `cap` is kept
 *  optional because most screens do not know the endpoint's ceiling without
 *  duplicating a server constant in the browser, and a second copy of a number
 *  like that drifts silently. The notice reads correctly either way. */
export interface CountUnavailable {
  total: null;
  cap?: number | null;
}

/** What a screen holds about the size of a register it displays. `T` carries
 *  whatever aggregates ride on that register's count — `totalOutstanding`,
 *  `totalArrears`, `overdue` — so a screen keeps them typed. */
export type CountState<T = unknown> = (RegisterCount & T) | CountUnavailable | null | undefined;

/** Any of the three, with no aggregates. */
export type RegisterSize = CountState;

/**
 * Use this in a count's catch, in place of `setCount(null)`:
 *
 *     api.thingCount().then(setCount).catch(() => setCount(countUnavailable()))
 *
 * `setCount(null)` means "not asked yet" and silences the notice, which is
 * exactly the defect described above. This says "asked, and could not be told",
 * which keeps the notice on screen with the one number it cannot print left out.
 */
export function countUnavailable(cap?: number): CountUnavailable {
  return { total: null, cap: cap ?? null };
}

/**
 * The count's figures, or null when they are not there to be had. Written as a
 * narrowing helper rather than `count && count.total != null` at each call site
 * because the aggregates hang off the same object: a screen that has a
 * `countRead(count)` in hand can print `totalOutstanding` without a non-null
 * assertion, and a screen that has null must decide what to say instead.
 */
export function countRead<T>(size: CountState<T>): (RegisterCount & T) | null {
  return size && size.total != null ? (size as RegisterCount & T) : null;
}

/** True when the count was asked for and did not answer. */
export function countFailed(size: RegisterSize): boolean {
  return !!size && size.total == null;
}

/** What to print in place of a figure that rode on a count which did not answer.
 *  A money total that quietly becomes nothing, or reads as $0.00, is worse than
 *  one that says this. */
export const COUNT_UNREAD = 'could not be read';

/**
 * Whether a register needs to apologise at all. Kept as a function rather than
 * left to each caller so that the "nothing is hidden, say nothing" case is
 * decided identically everywhere: an officer whose register fits inside the cap
 * must not be warned about a problem they do not have.
 *
 * It no longer decides this from the total ALONE, which was the other half of
 * the defect above. In order of how much the screen actually knows:
 *
 *   • `truncated` from the endpoint: it asked for one row more than its cap and
 *     got it, so it is short as a fact rather than as an inference.
 *   • the count failed: the cap is a property of the endpoint and still applies,
 *     so the register is still capped. Only the total is unknown.
 *   • the count answered: `total > cap` is the precise answer.
 *   • more rows came back than the cap: the count is stale (it was taken for a
 *     different filter, or rows have been added since), and the rows win.
 */
export function isCapped(size: RegisterSize, shown?: number): boolean {
  if (!size) return false;                                     // not asked yet / in flight
  const cap = size.cap == null ? 0 : Number(size.cap);
  if ((size as RegisterCount).truncated) return true;
  if (size.total == null) return true;                         // asked, and could not be told
  if (Number(size.total) > cap) return true;
  return cap > 0 && shown != null && shown > cap;
}

const n = (v: number) => Number(v || 0).toLocaleString('en-AU');

export function CappedRegisterNotice({ shown, count, noun, advice, filters = 'columns' }: {
  /** How many rows are actually rendered below, after the cap. */
  shown: number;
  /** What the screen knows about the register's size: the count's figures,
   *  `countUnavailable()` when the count did not answer, or null before it has
   *  been asked. */
  count: RegisterSize;
  /** What the rows are, plural and lower case: "receipts", "permits", "assets". */
  noun: string;
  /**
   * What the officer should do instead, as a sentence. Register-specific on
   * purpose; a generic "narrow your search" is not advice, it is a shrug.
   */
  advice: React.ReactNode;
  /**
   * WHETHER THERE IS A COLUMN-FILTER ROW UNDERNEATH THIS.
   *
   * The middle of the three things a capped register owes the officer is that the
   * filters below look only at the rows on the page. On the hundred-odd DataGrid
   * registers that is exactly right and it is the default. A few of the lists that
   * needed this notice are NOT grids — a moderation queue drawn as cards, a
   * chase-up list, a work list inside a panel — and telling an officer that the
   * column filters below are limited, on a screen with no column filters, is
   * advice about a control that is not there. Worse, it is the kind of wrongness
   * that teaches somebody to stop reading the notice.
   *
   * So the sentence has two forms and the shape of the list picks one. It is NOT a
   * second wording of the admission: the first and third sentences, which carry
   * the numbers and the way out, are identical either way.
   */
  filters?: 'columns' | 'none';
}) {
  const read = countRead(count);
  const cap = count && count.cap != null && Number(count.cap) > 0 ? Number(count.cap) : null;
  /* "a asset", "a action", "a article", "a appointment" — the singular is derived
     from the plural the caller passes, and the article was a hard-coded "a", so
     four of the eighteen registers said this wrong. */
  const one = noun.replace(/s$/, '');
  const anOne = `${/^[aeiou]/i.test(one) ? 'an' : 'a'} ${one}`;
  /* The live region is mounted whether or not there is anything in it. A
     role="status" inserted together with its own text announces nothing on
     several screen readers, because a live region only announces a CHANGE to
     something already in the accessibility tree — so the MESSAGE is what is
     conditional here, never the region. This notice used to `return null`, which
     meant the officer who most needed it (the one whose register grew past the
     cap while the screen was open) was the one it was silent for. */
  return (
    <div role="status" aria-live="polite">
      {isCapped(count, shown) ? (
        <div
          className="lg-banner lg-mb-3 lg-fs-md lg-capped-register-notice__panel"
        >
          {read ? (
            <><b>This register is showing {n(shown)} of {n(read.total)} {noun}.</b>{' '}</>
          ) : (
            <>
              <b>
                This register shows {cap ? <>at most the most recent {n(cap)} {noun}</> : <>only the most recent {noun}</>},
                and the true number could not be read.
              </b>{' '}
              So the {n(shown)} below may not be all of them.{' '}
            </>
          )}
          {filters === 'columns'
            ? <>The filters and the search on the columns below look only at these, so {anOne} that
              is not on this page will not be found by typing into them.</>
            : <>Everything below is drawn from these rows alone, so {anOne} that is not on this page is
              not reachable from this screen.</>}{' '}{advice}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The one-line count that sits above a register, next to the grid controls.
 * Says "showing X of Y" when the register is capped and the plain count when it
 * is not, so the number an officer glances at is never a page pretending to be
 * a total.
 *
 * It had the same defect as the notice: with a failed count it fell through to
 * the plain count and printed "500 permits", which is a page wearing a total's
 * clothes and is the most believable wrong number on the screen. There is no
 * honest short form of "500 of an unknown number", so it says so.
 */
export function RegisterCountLine({ shown, count, noun }: { shown: number; count: RegisterSize; noun: string }) {
  const read = countRead(count);
  const capped = isCapped(count, shown);
  return (
    <span className="lg-fs-md lg-text-muted">
      {capped
        ? (read
          ? `Showing ${n(shown)} of ${n(read.total)} ${noun}`
          : `Showing ${n(shown)} ${noun}; the total ${COUNT_UNREAD}`)
        : `${n(shown)} ${shown === 1 ? noun.replace(/s$/, '') : noun}`}
    </span>
  );
}

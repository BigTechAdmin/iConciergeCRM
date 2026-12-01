/** Small display helpers shared across screens. */

/**
 * A database status code, said the way a person would say it:
 * `under_review` → "Under review", `pending` → "Pending", `fortnightly` →
 * "Fortnightly".
 *
 * This exists because several screens were putting raw column values straight
 * on the page. Some fell through a lookup table to `{ label: s }` and printed
 * the code itself; one did `String(status).replace('_', ' ')`, which replaces
 * only the FIRST underscore, so `awaiting_council_review` reached the resident
 * as "awaiting council_review". A resident is not reading a database, and a
 * screen should never be where the schema leaks out.
 *
 * It is a FALLBACK, not a substitute for real wording: where a screen knows the
 * proper label for a status it keeps using it. This is for the codes nobody has
 * written a label for yet, so that the worst case still reads as English.
 */
export function prettyStatus(v: string | null | undefined): string {
  const words = String(v ?? '').replace(/[_-]+/g, ' ').trim();
  if (!words) return '—';
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

/**
 * THE ONE MONEY FORMATTER IN THIS APP.
 *
 * There were seven. The one in util/venue.ts was
 * `Number(n).toLocaleString(undefined, ...)` - and an UNDEFINED locale is the
 * DEVICE's locale. Home and My Properties used this one; Pay Rates, Rates
 * History, Hardship and every venue screen used that one. So on a phone set to a
 * European locale, which is common enough in a NSW council area, the home tile
 * said "$1,234.56 outstanding" and the Pay Rates screen said "$1.234,56" for the
 * same balance, on a button that read "Pay $1.234,56".
 *
 * `null` is a dash, not `$0.00`. "We have no balance recorded for you" and "you
 * owe nothing" are different sentences, and on a rates screen the difference
 * matters to the person reading it.
 */
export function money(v: number | string | null | undefined): string {
  if (v == null || v === '') return '—';
  const n = typeof v === 'string' ? parseFloat(v) : v;
  if (!Number.isFinite(n as number)) return '—';
  const num = n as number;
  // The sign goes before the dollar: -$12.50, not $-12.50.
  const body = Math.abs(num).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${num < 0 ? '-' : ''}$${body}`;
}

export function shortDate(v: string | null | undefined): string {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function relativeDate(v: string | null | undefined): string {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '';
  const days = Math.round((Date.now() - d.getTime()) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return shortDate(v);
}

/**
 * Like relativeDate, but for things that arrive through the day — a notification
 * inbox, where "Today" on four items in a row tells the reader nothing about
 * which is the new one. Resolves down to minutes and hours, then falls back to
 * days and finally to a plain date, because "37 days ago" is arithmetic the
 * reader has to do themselves.
 *
 * Calendar days are compared rather than 24-hour blocks: something sent at 11pm
 * last night is "Yesterday" at 8am, not "9 hours ago".
 */
export function relativeTime(v: string | null | undefined): string {
  if (!v) return '';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '';
  const secs = Math.round((Date.now() - d.getTime()) / 1000);
  // A clock skew between the phone and the server can put a just-sent item a few
  // seconds in the future; "in -3 seconds" would be alarming for no reason.
  if (secs < 60) return 'Just now';
  const mins = Math.round(secs / 60);
  if (mins < 60) return mins === 1 ? '1 minute ago' : `${mins} minutes ago`;
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  if (d.getTime() >= midnight.getTime()) {
    const hrs = Math.round(mins / 60);
    return hrs <= 1 ? '1 hour ago' : `${hrs} hours ago`;
  }
  const sentDay = new Date(d);
  sentDay.setHours(0, 0, 0, 0);
  const daysBack = Math.round((midnight.getTime() - sentDay.getTime()) / 86_400_000);
  if (daysBack <= 1) return 'Yesterday';
  if (daysBack < 7) return `${daysBack} days ago`;
  return shortDate(v);
}

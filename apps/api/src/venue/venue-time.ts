/* =============================================================================
 * THE COUNCIL'S CLOCK, NOT THE SERVER'S (crm-2026-11-05d)
 *
 * Venue hire is a wall-clock business: a hall is open 08:00 to 20:00 in the
 * council's own time, a resident books 16:30, a series repeats every Tuesday.
 * The venue code read all of that off the SERVER's local clock (getHours,
 * setHours, `new Date('2026-11-13T16:30:00')`). On a workstation in Sydney that
 * is the council's clock and everything looked right. On a server kept in UTC,
 * which is how the live server runs, it is eleven hours out:
 *
 *   - a 16:30 start was stored as 16:30 UTC and came back as 03:30 am,
 *   - a booking inside opening hours was refused as "outside those hours",
 *   - editing only the start time moved the booking to another day,
 *   - a Tuesday series could land on Wednesdays.
 *
 * Every wall-clock question in the venue module now goes through these helpers,
 * which answer it in VENUE_TZ (Australia/Sydney unless the council sets it),
 * whatever the server's own time zone happens to be.
 * ========================================================================== */

export const VENUE_TZ = process.env.VENUE_TZ || 'Australia/Sydney';

export interface ZParts { y: number; mo: number; d: number; wd: number; hh: number; mi: number; ymd: string; minutes: number }

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
    });
    fmtCache.set(tz, f);
  }
  return f;
}
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** The council-time calendar parts of an instant. */
export function zParts(at: Date | string | number, tz = VENUE_TZ): ZParts {
  const d = at instanceof Date ? at : new Date(at);
  const p: Record<string, string> = {};
  for (const x of fmt(tz).formatToParts(d)) p[x.type] = x.value;
  const y = Number(p.year), mo = Number(p.month), day = Number(p.day);
  const hh = Number(p.hour) % 24, mi = Number(p.minute);
  return { y, mo, d: day, wd: WD[p.weekday] ?? 0, hh, mi, minutes: hh * 60 + mi, ymd: `${p.year}-${p.month}-${p.day}` };
}

/** Milliseconds the zone is ahead of UTC at an instant. */
function offsetAt(t: number, tz: string): number {
  const p: Record<string, string> = {};
  for (const x of fmt(tz).formatToParts(new Date(t))) p[x.type] = x.value;
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second));
  return asUtc - Math.floor(t / 1000) * 1000;
}

/** The instant a council-time wall clock shows `hm` on `ymd`. `hm` may run past
 *  24:00 (a booking ending after midnight), which rolls into the next day. */
export function zInstant(ymd: string, hm: string | number, tz = VENUE_TZ): Date {
  const [y, mo, d] = String(ymd).slice(0, 10).split('-').map(Number);
  const mins = typeof hm === 'number' ? hm : (() => { const [h, m] = String(hm).split(':').map(Number); return (h || 0) * 60 + (m || 0); })();
  const guess = Date.UTC(y, mo - 1, d, 0, 0, 0) + mins * 60000;
  // Two passes settle the offset across a daylight-saving change.
  let t = guess - offsetAt(guess, tz);
  t = guess - offsetAt(t, tz);
  return new Date(t);
}

/** A council-time date moved by whole days. */
export function zAddDays(ymd: string, n: number): string {
  const [y, mo, d] = String(ymd).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d + n)).toISOString().slice(0, 10);
}

/** Day of the week (0 Sunday) of a council-time date. */
export function zDow(ymd: string): number {
  const [y, mo, d] = String(ymd).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

/** Today's date on the council's clock. */
export function zToday(tz = VENUE_TZ): string { return zParts(new Date(), tz).ymd; }

/** A council-time date as a word: "Tuesday". */
export function zWeekdayName(ymd: string): string {
  return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][zDow(ymd)];
}

/** A council-time date as "13 Nov 2026". */
export function zShortDate(at: Date | string | number, tz = VENUE_TZ): string {
  return new Date(at).toLocaleDateString('en-AU', { timeZone: tz, day: '2-digit', month: 'short', year: 'numeric' });
}

/** Whole calendar days between two council-time dates. */
export function zDayDiff(fromYmd: string, toYmd: string): number {
  const a = Date.UTC(...(String(fromYmd).split('-').map(Number).map((v, i) => (i === 1 ? v - 1 : v)) as [number, number, number]));
  const b = Date.UTC(...(String(toYmd).split('-').map(Number).map((v, i) => (i === 1 ? v - 1 : v)) as [number, number, number]));
  return Math.round((b - a) / 86400000);
}

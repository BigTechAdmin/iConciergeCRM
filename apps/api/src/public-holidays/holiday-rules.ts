/* =============================================================================
 * AUSTRALIAN PUBLIC HOLIDAYS — THE RULES, AS CODE.
 *
 * ---- Why this is computed and not downloaded --------------------------------
 * A council installs LGERP from a zip, onto its own machine, sometimes with no
 * general internet access at all. So "automatically sync public holidays" cannot
 * mean "call somebody's API": the councils that most need this are exactly the
 * ones that could not reach it, and a payroll engine that silently pays ordinary
 * time on Christmas Day because a fetch failed is worse than no feature.
 *
 * Australian public holidays are very largely STATUTORY and therefore rule-based:
 * a fixed date, an Easter offset, or the n-th weekday of a month. Those are
 * computable exactly, forever, offline, from Node's standard library. That is
 * what this file does, and it is the only mechanism the correctness of a pay run
 * depends on. Everything else — the optional data.gov.au import, the manual add —
 * sits on top and can be absent without anything being wrong.
 *
 * ---- What is NOT computable, and is therefore deliberately absent ------------
 * Some Australian public holidays are proclaimed rather than legislated, and no
 * amount of arithmetic will produce them:
 *
 *   • Show days — the Royal Queensland Show (Ekka, Brisbane only), the Perth
 *     Royal Show, the Royal Adelaide Show, and Tasmania's eleven district show
 *     days, regattas and cups. Gazetted per district, per year.
 *   • Local holidays proclaimed for one LGA.
 *   • One-off proclamations. Victoria's National Day of Mourning on Thursday
 *     22 September 2022 is the worked example: a real public holiday, paid at
 *     2.5x under the Local Government (State) Award, that no rule predicts.
 *   • The Friday before the AFL Grand Final in Victoria — the AFL fixture, not
 *     the calendar, decides it.
 *   • WA's King's Birthday. It looks like "the last Monday in September" and
 *     usually is, but it is proclaimed annually by the Governor and in 2024 it
 *     was Monday 23 September when the last Monday was the 30th. It is generated
 *     here with `needsConfirmation` set, so the register can say out loud that
 *     the date is a pattern and not a law.
 *
 * Those arrive by import or by hand. They are never invented here.
 *
 * ---- Sources -----------------------------------------------------------------
 * Every rule below carries the jurisdiction's own citation. The dates were
 * checked against the published lists on the state's own site, not against each
 * other — see the per-state blocks, and db/holidaytest.js, which asserts a spread
 * of real years against those published lists.
 *
 * The three things that most often go wrong, and where they were checked:
 *
 *  1. WHETHER A WEEKEND HOLIDAY IS *ADDED TO* OR *REPLACED BY* THE MONDAY. This
 *     differs BETWEEN states and, in NSW, BETWEEN HOLIDAYS IN THE SAME STATE:
 *     nsw.gov.au says of Australia Day "when [it] falls on a Saturday or Sunday,
 *     there will be no public holiday on that day as the following Monday will be
 *     declared a public holiday" (a REPLACEMENT), and of New Year's/Christmas/
 *     Boxing Day "there is to be an ADDITIONAL public holiday on the following
 *     Monday or Tuesday". Both the Saturday and the Monday are then public
 *     holidays, and a Saturday shift is paid at the public-holiday rate.
 *
 *  2. ANZAC DAY. Four different rules across eight jurisdictions:
 *       NSW, WA, ACT  — 25 April always, PLUS the following Monday on a weekend.
 *       QLD, NT       — replaced by Monday 26 April when 25 April is a SUNDAY;
 *                       a Saturday Anzac Day gets no Monday at all.
 *       VIC, SA, TAS  — no substitution ever.
 *
 *  3. EASTER. Not every state keeps every Easter day: WA has no Easter Saturday,
 *     Tasmania has neither Easter Saturday nor Easter Sunday but does have Easter
 *     TUESDAY, and NSW gazettes Easter Sunday where several states do not.
 *
 * Dependencies: none. Node standard library only, deliberately — see above.
 * ===========================================================================*/

/** The eight jurisdictions. `platform.council.jurisdiction` holds one of these. */
export const STATES = ['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT'] as const;
export type StateCode = (typeof STATES)[number];

export const STATE_NAMES: Record<StateCode, string> = {
  NSW: 'New South Wales', VIC: 'Victoria', QLD: 'Queensland', SA: 'South Australia',
  WA: 'Western Australia', TAS: 'Tasmania', NT: 'Northern Territory', ACT: 'Australian Capital Territory',
};

/**
 * What kind of day this is, because payroll must treat them differently.
 *
 *   public   — a full public holiday. THIS is what the award's public-holiday
 *              multiplier applies to.
 *   bank     — a bank/restricted holiday (the NSW and ACT August bank holiday;
 *              Tasmania's Easter Tuesday, which binds the State Service and some
 *              awards but not local government generally). Recorded because staff
 *              ask about it, and deliberately NOT paid at the public-holiday rate.
 *   part_day — a part-day public holiday (SA and NT from 7pm, QLD from 6pm, on
 *              Christmas Eve and New Year's Eve). Real, and recorded with its
 *              start time, but the award interpreter works in whole days, so
 *              treating one as a full public holiday would pay 2.5x for the
 *              morning as well. Excluded from the multiplier until the engine
 *              can split a shift, which is the honest limitation.
 *   regional — a district or LGA holiday (Tasmania's show days, the Ekka, NT show
 *              days). Never computed; only ever imported or entered.
 */
export type HolidayKind = 'public' | 'bank' | 'part_day' | 'regional';

export interface ComputedHoliday {
  /** YYYY-MM-DD. */
  date: string;
  name: string;
  kind: HolidayKind;
  /**
   * Stable identity of the RULE that produced this row — not of the date. It is
   * half the uniqueness key in the database, so re-running the engine updates the
   * row it produced last time instead of adding a second one, and a rule whose
   * date moves (a fix, a different year) leaves no orphan behind.
   */
  ruleCode: string;
  /** Part-day holidays only: when the holiday starts, e.g. '19:00'. */
  startsAtTime?: string;
  /** True where the date is a PATTERN rather than a statute — see WA above. */
  needsConfirmation?: boolean;
  /** Shown on the register beside the row; explains the rule in one line. */
  note?: string;
}

/* ===========================================================================
 * DATE ARITHMETIC — all in UTC.
 *
 * A public holiday is a CALENDAR date, not an instant. Building it with the
 * local-time Date constructor on a server in Australia/Sydney and then
 * serialising it gives 24 December, which is the class of bug this codebase
 * already fixed once by making pg return DATE columns as strings (see the type
 * parser at the top of tenant.service.ts). Everything here is UTC and comes out
 * as a 'YYYY-MM-DD' string; nothing ever converts through a timezone.
 * ========================================================================= */

const DAY_MS = 86_400_000;
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY_MS);
/** 0 = Sunday … 6 = Saturday. */
const dow = (d: Date) => d.getUTCDay();
const isWeekend = (d: Date) => dow(d) === 0 || dow(d) === 6;

/**
 * Easter Sunday, by the Anonymous Gregorian computus (Meeus/Jones/Butcher).
 * Exact for every year in the Gregorian calendar, which is the entire point:
 * Good Friday, Easter Saturday, Easter Monday and Tasmania's Easter Tuesday are
 * all offsets from it, and getting it wrong by a day moves four public holidays.
 * db/holidaytest.js checks it against the published Easter dates 2020–2035.
 */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(year, month, day);
}

/** The n-th `weekday` of a month; n = -1 means the LAST one. */
function nthWeekday(year: number, month: number, weekday: number, n: number): Date {
  if (n < 0) {
    const last = new Date(Date.UTC(year, month, 0));      // day 0 of next month
    return addDays(last, -(((dow(last) - weekday) + 7) % 7));
  }
  const first = utc(year, month, 1);
  return addDays(first, (((weekday - dow(first)) + 7) % 7) + (n - 1) * 7);
}

/** The first `weekday` falling on or after a date. */
function weekdayOnOrAfter(from: Date, weekday: number): Date {
  return addDays(from, ((weekday - dow(from)) + 7) % 7);
}

/**
 * Where a substituted or additional day actually lands: the next day that is
 * neither a weekend nor already a holiday in this jurisdiction.
 *
 * The statutes phrase this several ways — NSW's "the following Monday or
 * Tuesday", WA's "when Boxing Day falls on a Sunday OR MONDAY the next following
 * Tuesday is also a public holiday" — and this one rule reproduces every
 * published result checked, including the awkward ones:
 *
 *   NSW/VIC/QLD/SA/WA/NT/ACT 2027: Christmas Sat 25 Dec -> Mon 27; then Boxing
 *   Day Sun 26 Dec -> Mon 27 is taken -> Tue 28.
 *   VIC/WA 2022: Christmas Sun 25 Dec -> Mon 26 is Boxing Day -> Tue 27.
 *   Everyone 2026: Boxing Day Sat 26 Dec -> Sun 27 is a weekend -> Mon 28.
 */
function nextFreeWeekday(from: Date, taken: Set<string>): Date {
  let d = addDays(from, 1);
  for (let guard = 0; guard < 14; guard++) {
    if (!isWeekend(d) && !taken.has(ymd(d))) return d;
    d = addDays(d, 1);
  }
  return d;
}

/* ===========================================================================
 * THE DECLARATIVE RULE TABLE
 * ========================================================================= */

/** How a jurisdiction handles this holiday falling on a weekend. */
type Substitution =
  | { when: 'never' }
  /** The weekend day stays a public holiday AND a weekday is added. */
  | { when: 'weekend'; mode: 'additional' }
  /** The weekend day is NOT a public holiday; a weekday takes its place. */
  | { when: 'weekend'; mode: 'replace' }
  /** Sunday only, and the Sunday is NOT a public holiday (QLD/NT Anzac Day). */
  | { when: 'sunday'; mode: 'replace' };

const NEVER: Substitution = { when: 'never' };
const ADD_ON_WEEKEND: Substitution = { when: 'weekend', mode: 'additional' };
const REPLACE_ON_WEEKEND: Substitution = { when: 'weekend', mode: 'replace' };
const REPLACE_ON_SUNDAY: Substitution = { when: 'sunday', mode: 'replace' };

type Rule = {
  /** Stable, jurisdiction-qualified at build time — e.g. `nsw.boxing_day`. */
  code: string;
  name: string;
  kind?: HolidayKind;
  /** How the date is found. */
  on:
    | { fixed: [month: number, day: number] }
    /** Days either side of Easter Sunday: -2 = Good Friday, +1 = Easter Monday. */
    | { easter: number }
    /** n-th weekday of a month; n = -1 for the last. */
    | { nth: [month: number, weekday: number, n: number] }
    /** First `weekday` on or after a fixed date (ACT's Reconciliation Day). */
    | { onOrAfter: [month: number, day: number, weekday: number] };
  substitution?: Substitution;
  startsAtTime?: string;
  needsConfirmation?: boolean;
  note?: string;
};

const MON = 1, TUE = 2;

/* --- The days every jurisdiction shares, so the eight tables below say only
 *     what is DIFFERENT about each state. --------------------------------- */
const newYear = (s: Substitution): Rule =>
  ({ code: 'new_year', name: "New Year's Day", on: { fixed: [1, 1] }, substitution: s });
const australiaDay = (s: Substitution): Rule =>
  ({ code: 'australia_day', name: 'Australia Day', on: { fixed: [1, 26] }, substitution: s });
const goodFriday: Rule = { code: 'good_friday', name: 'Good Friday', on: { easter: -2 } };
const easterSaturday = (name = 'Easter Saturday'): Rule =>
  ({ code: 'easter_saturday', name, on: { easter: -1 } });
const easterSundayRule: Rule = { code: 'easter_sunday', name: 'Easter Sunday', on: { easter: 0 } };
const easterMonday: Rule = { code: 'easter_monday', name: 'Easter Monday', on: { easter: 1 } };
const anzacDay = (s: Substitution): Rule =>
  ({ code: 'anzac_day', name: 'Anzac Day', on: { fixed: [4, 25] }, substitution: s });
const christmasDay = (s: Substitution): Rule =>
  ({ code: 'christmas_day', name: 'Christmas Day', on: { fixed: [12, 25] }, substitution: s });
const boxingDay = (s: Substitution, name = 'Boxing Day'): Rule =>
  ({ code: 'boxing_day', name, on: { fixed: [12, 26] }, substitution: s });
const kingsBirthdayJune: Rule =
  { code: 'kings_birthday', name: "King's Birthday", on: { nth: [6, MON, 2] } };

/**
 * THE EIGHT JURISDICTIONS.
 *
 * Each block cites the Act it comes from and the government page the dates were
 * verified against. Anyone changing a rule should re-check it against that page,
 * because a wrong rule here is a wrong pay run — the Local Government (State)
 * Award pays 2.5x for work on a public holiday (`award_rule.public_holiday`,
 * cl. 22), so a missing holiday underpays and an invented one overpays.
 */
const RULES: Record<StateCode, Rule[]> = {
  /* -------------------------------------------------------------------------
   * NEW SOUTH WALES — Public Holidays Act 2010 (NSW).
   * Verified against nsw.gov.au/about-nsw/public-holidays (2026, 2027) and
   * NSW Health Information Bulletin IB2026_012.
   *
   * The two NSW-specific traps:
   *   • Australia Day REPLACES (nsw.gov.au: "there will be no public holiday on
   *     that day"), while New Year's/Christmas/Boxing Day ADD. Same statute,
   *     opposite treatment, and only Australia Day loses the weekend day.
   *   • Anzac Day is "always recognised and observed on the 25 April every year.
   *     This includes when it falls on a weekend" — AND a Monday is added.
   *     2026: Sat 25 April + Mon 27 April. 2027: Sun 25 April + Mon 26 April.
   *     Getting this wrong costs an outdoor crew a 2.5x Saturday.
   * ---------------------------------------------------------------------- */
  NSW: [
    newYear(ADD_ON_WEEKEND),
    australiaDay(REPLACE_ON_WEEKEND),
    goodFriday, easterSaturday(), easterSundayRule, easterMonday,
    anzacDay(ADD_ON_WEEKEND),
    kingsBirthdayJune,
    { code: 'bank_holiday', name: 'Bank Holiday', kind: 'bank', on: { nth: [8, MON, 1] },
      note: 'Banks and some financial institutions only — not a public holiday for council staff, and not paid at the public-holiday rate.' },
    { code: 'labour_day', name: 'Labour Day', on: { nth: [10, MON, 1] } },
    christmasDay(ADD_ON_WEEKEND),
    boxingDay(ADD_ON_WEEKEND),
  ],

  /* -------------------------------------------------------------------------
   * VICTORIA — Public Holidays Act 1993 (Vic).
   * Verified against business.vic.gov.au/business-information/public-holidays
   * for 2022, 2025, 2026, 2027 and 2028.
   *
   *   • Anzac Day is NOT substituted: "There is no replacement holiday when
   *     ANZAC Day falls on a weekend" (2026, where 25 April is a Saturday).
   *   • Australia Day REPLACES ("As Australia Day falls on a Sunday, the public
   *     holiday is on the following Monday" — 2025 lists only Monday 27 January),
   *     while New Year's Day ADDS (2022 lists BOTH Sat 1 and Mon 3 January).
   *   • The Friday before the AFL Grand Final is a real Victorian public holiday
   *     and is deliberately absent: the AFL fixture decides it, so it must be
   *     imported or entered by hand each year.
   * ---------------------------------------------------------------------- */
  VIC: [
    newYear(ADD_ON_WEEKEND),
    australiaDay(REPLACE_ON_WEEKEND),
    { code: 'labour_day', name: 'Labour Day', on: { nth: [3, MON, 2] } },
    goodFriday, easterSaturday('Saturday before Easter Sunday'), easterSundayRule, easterMonday,
    anzacDay(NEVER),
    kingsBirthdayJune,
    { code: 'melbourne_cup', name: 'Melbourne Cup Day', on: { nth: [11, TUE, 1] },
      note: 'Statewide, except where a non-metropolitan council has arranged an alternative local holiday.' },
    christmasDay(ADD_ON_WEEKEND),
    boxingDay(ADD_ON_WEEKEND),
  ],

  /* -------------------------------------------------------------------------
   * QUEENSLAND — Holidays Act 1983 (Qld).
   * Verified against qld.gov.au/recreation/travel/holidays/public (2026, 2027).
   *
   *   • Anzac Day is replaced by Monday 26 April ONLY when 25 April is a SUNDAY
   *     (2027 lists "Monday 26 April" and not the Sunday). A SATURDAY Anzac Day
   *     stands alone with no Monday (2026 lists "Saturday 25 April").
   *   • Labour Day is the FIRST Monday in MAY, not October.
   *   • The King's Birthday is the FIRST Monday in OCTOBER, not June. Queensland
   *     is the state most often got wrong by code written for NSW.
   *   • The Royal Queensland Show (Ekka) is Brisbane-only and gazetted annually,
   *     so it is not computed.
   * ---------------------------------------------------------------------- */
  QLD: [
    newYear(ADD_ON_WEEKEND),
    australiaDay(REPLACE_ON_WEEKEND),
    goodFriday, easterSaturday('The day after Good Friday'), easterSundayRule, easterMonday,
    anzacDay(REPLACE_ON_SUNDAY),
    { code: 'labour_day', name: 'Labour Day', on: { nth: [5, MON, 1] } },
    { code: 'kings_birthday', name: "King's Birthday", on: { nth: [10, MON, 1] } },
    { code: 'christmas_eve', name: 'Christmas Eve (part day)', kind: 'part_day',
      on: { fixed: [12, 24] }, startsAtTime: '18:00',
      note: 'Part-day public holiday from 6pm. Recorded for rostering; the award interpreter works in whole days, so it is not paid at the public-holiday rate.' },
    christmasDay(ADD_ON_WEEKEND),
    boxingDay(ADD_ON_WEEKEND),
  ],

  /* -------------------------------------------------------------------------
   * SOUTH AUSTRALIA — Holidays Act 1910 (SA).
   * Verified against safework.sa.gov.au "Public Holidays 2025-2028".
   *
   *   • 26 December is PROCLAMATION DAY in South Australia, not Boxing Day.
   *   • Anzac Day is never substituted (2026 Saturday and 2027 Sunday both stand
   *     alone in the published table).
   *   • Two part-day holidays, 7pm to midnight, on Christmas Eve and New Year's
   *     Eve.
   * ---------------------------------------------------------------------- */
  SA: [
    newYear(ADD_ON_WEEKEND),
    australiaDay(REPLACE_ON_WEEKEND),
    { code: 'adelaide_cup', name: 'Adelaide Cup Day', on: { nth: [3, MON, 2] } },
    goodFriday, easterSaturday(), easterSundayRule, easterMonday,
    anzacDay(NEVER),
    kingsBirthdayJune,
    { code: 'labour_day', name: 'Labour Day', on: { nth: [10, MON, 1] } },
    { code: 'christmas_eve', name: 'Christmas Eve (part day)', kind: 'part_day',
      on: { fixed: [12, 24] }, startsAtTime: '19:00',
      note: 'Part-day public holiday from 7pm. Recorded for rostering; not paid at the whole-day public-holiday rate.' },
    christmasDay(ADD_ON_WEEKEND),
    boxingDay(ADD_ON_WEEKEND, 'Proclamation Day'),
    { code: 'new_year_eve', name: "New Year's Eve (part day)", kind: 'part_day',
      on: { fixed: [12, 31] }, startsAtTime: '19:00',
      note: 'Part-day public holiday from 7pm. Recorded for rostering; not paid at the whole-day public-holiday rate.' },
  ],

  /* -------------------------------------------------------------------------
   * WESTERN AUSTRALIA — Public and Bank Holidays Act 1972 (WA).
   * Verified against wa.gov.au/service/employment/workplace-arrangements/
   * public-holidays-western-australia (2026, 2027).
   *
   *   • WA has NO Easter Saturday. Good Friday, Easter Sunday and Easter Monday
   *     only — the published list has three Easter days where NSW has four.
   *   • Anzac Day ADDS a Monday on either weekend day: 2026 lists "Saturday,
   *     25 April & Monday, 27 April"; 2027 "Sunday, 25 April & Monday, 26 April".
   *   • Labour Day is the FIRST Monday in MARCH.
   *   • Western Australia Day is the first Monday in June, in place of a June
   *     King's Birthday.
   *   • THE KING'S BIRTHDAY IS PROCLAIMED, NOT COMPUTED. It has usually been the
   *     last Monday in September (2026: 28 Sept, 2027: 27 Sept, both confirmed on
   *     wa.gov.au) but in 2024 it was Monday 23 September when the last Monday
   *     was the 30th. It is generated with needsConfirmation so the register asks
   *     somebody to check the Gazette rather than quietly asserting a date.
   * ---------------------------------------------------------------------- */
  WA: [
    newYear(ADD_ON_WEEKEND),
    australiaDay(REPLACE_ON_WEEKEND),
    { code: 'labour_day', name: 'Labour Day', on: { nth: [3, MON, 1] } },
    goodFriday, easterSundayRule, easterMonday,
    anzacDay(ADD_ON_WEEKEND),
    { code: 'wa_day', name: 'Western Australia Day', on: { nth: [6, MON, 1] } },
    { code: 'kings_birthday', name: "King's Birthday", on: { nth: [9, MON, -1] }, needsConfirmation: true,
      note: "Proclaimed annually by the Governor, not fixed by statute. Usually the last Monday in September, but in 2024 it was 23 September. Confirm against the WA Government Gazette before the roster is published." },
    christmasDay(ADD_ON_WEEKEND),
    boxingDay(ADD_ON_WEEKEND),
  ],

  /* -------------------------------------------------------------------------
   * TASMANIA — Statutory Holidays Act 2000 (Tas).
   * Verified against the published Tasmanian statewide list for 2026.
   *
   *   • NO Easter Saturday and NO Easter Sunday — but Easter TUESDAY, which no
   *     other jurisdiction has. It binds State Service employees and some awards
   *     rather than everyone, so it is recorded as a restricted ('bank') day and
   *     is NOT paid at the public-holiday rate without somebody deciding it
   *     applies to this council.
   *   • Anzac Day is never substituted.
   *   • Eight Hours Day, second Monday in March, in place of Labour Day.
   *   • The eleven district holidays — Hobart Regatta, Launceston Cup, Devonport
   *     Cup, AGFEST, the show days, and Recreation Day in the north — are
   *     regional and gazetted, so they are not computed.
   * ---------------------------------------------------------------------- */
  TAS: [
    newYear(ADD_ON_WEEKEND),
    australiaDay(REPLACE_ON_WEEKEND),
    { code: 'eight_hours_day', name: 'Eight Hours Day', on: { nth: [3, MON, 2] } },
    goodFriday, easterMonday,
    { code: 'easter_tuesday', name: 'Easter Tuesday', kind: 'bank', on: { easter: 2 },
      note: 'State Service employees and some awards only. Not a general public holiday, so it is not paid at the public-holiday rate unless the council decides its award applies.' },
    anzacDay(NEVER),
    kingsBirthdayJune,
    christmasDay(ADD_ON_WEEKEND),
    boxingDay(ADD_ON_WEEKEND),
  ],

  /* -------------------------------------------------------------------------
   * NORTHERN TERRITORY — Public Holidays Act 1981 (NT).
   * Verified against nt.gov.au/nt-public-holidays (2026, 2027).
   *
   *   • Anzac Day follows the Queensland shape: replaced by Monday 26 April when
   *     25 April is a Sunday (2027), untouched on a Saturday (2026).
   *   • May Day, first Monday in May; Picnic Day, first Monday in August.
   *   • Part-day holidays from 7pm on Christmas Eve and New Year's Eve.
   *   • The five show days (Alice Springs, Tennant Creek, Katherine, Darwin,
   *     Borroloola) are regional and gazetted, so they are not computed.
   * ---------------------------------------------------------------------- */
  NT: [
    newYear(ADD_ON_WEEKEND),
    australiaDay(REPLACE_ON_WEEKEND),
    goodFriday, easterSaturday(), easterSundayRule, easterMonday,
    anzacDay(REPLACE_ON_SUNDAY),
    { code: 'may_day', name: 'May Day', on: { nth: [5, MON, 1] } },
    kingsBirthdayJune,
    { code: 'picnic_day', name: 'Picnic Day', on: { nth: [8, MON, 1] } },
    { code: 'christmas_eve', name: 'Christmas Eve (part day)', kind: 'part_day',
      on: { fixed: [12, 24] }, startsAtTime: '19:00',
      note: 'Part-day public holiday from 7pm. Recorded for rostering; not paid at the whole-day public-holiday rate.' },
    christmasDay(ADD_ON_WEEKEND),
    boxingDay(ADD_ON_WEEKEND),
    { code: 'new_year_eve', name: "New Year's Eve (part day)", kind: 'part_day',
      on: { fixed: [12, 31] }, startsAtTime: '19:00',
      note: 'Part-day public holiday from 7pm. Recorded for rostering; not paid at the whole-day public-holiday rate.' },
  ],

  /* -------------------------------------------------------------------------
   * AUSTRALIAN CAPITAL TERRITORY — Holidays Act 1958 (ACT).
   * Verified against the ACT Government's own "ACT PUBLIC HOLIDAYS" sheets for
   * 2026 and 2027.
   *
   *   • Anzac Day ADDS: the 2027 sheet says "An additional public holiday has
   *     been declared for the Sunday 25 April 2027", so both 25 and 26 April are
   *     public holidays. (Australia Day still replaces — the 2025 list shows only
   *     Monday 27 January.)
   *   • Reconciliation Day is the first Monday falling on or after 27 May —
   *     1 June in 2026, 31 May in 2027. It is not an n-th Monday.
   *   • Canberra Day, second Monday in March.
   * ---------------------------------------------------------------------- */
  ACT: [
    newYear(ADD_ON_WEEKEND),
    australiaDay(REPLACE_ON_WEEKEND),
    { code: 'canberra_day', name: 'Canberra Day', on: { nth: [3, MON, 2] } },
    goodFriday, easterSaturday(), easterSundayRule, easterMonday,
    anzacDay(ADD_ON_WEEKEND),
    { code: 'reconciliation_day', name: 'Reconciliation Day', on: { onOrAfter: [5, 27, MON] } },
    kingsBirthdayJune,
    { code: 'bank_holiday', name: 'Bank Holiday', kind: 'bank', on: { nth: [8, MON, 1] },
      note: 'Banks and some financial institutions only — not a public holiday for council staff, and not paid at the public-holiday rate.' },
    { code: 'labour_day', name: 'Labour Day', on: { nth: [10, MON, 1] } },
    christmasDay(ADD_ON_WEEKEND),
    boxingDay(ADD_ON_WEEKEND),
  ],
};

/* ===========================================================================
 * THE ENGINE
 * ========================================================================= */

function baseDate(rule: Rule, year: number, easter: Date): Date {
  if ('fixed' in rule.on) return utc(year, rule.on.fixed[0], rule.on.fixed[1]);
  if ('easter' in rule.on) return addDays(easter, rule.on.easter);
  if ('nth' in rule.on) return nthWeekday(year, rule.on.nth[0], rule.on.nth[1], rule.on.nth[2]);
  return weekdayOnOrAfter(utc(year, rule.on.onOrAfter[0], rule.on.onOrAfter[1]), rule.on.onOrAfter[2]);
}

export const isStateCode = (v: unknown): v is StateCode =>
  typeof v === 'string' && (STATES as readonly string[]).includes(v.toUpperCase());

/** Normalise whatever `platform.council.jurisdiction` holds into a state code. */
export function toStateCode(raw: string | null | undefined): StateCode | null {
  const v = (raw || '').trim().toUpperCase();
  if (!v) return null;
  if ((STATES as readonly string[]).includes(v)) return v as StateCode;
  const byName = (Object.entries(STATE_NAMES) as Array<[StateCode, string]>)
    .find(([, name]) => name.toUpperCase() === v);
  return byName ? byName[0] : null;
}

/**
 * Every statutory public holiday for one state in one year, in date order.
 *
 * Two passes, and the order is load-bearing. Every base day has to exist before
 * any substitute is placed, because a substitute lands on "the next weekday that
 * is not already a holiday" — Boxing Day's Monday has to know that Christmas
 * Day's Monday took the slot first. Within the second pass the rules run in the
 * order they are declared, which is calendar order, so December resolves
 * Christmas before Proclamation/Boxing Day exactly as the published lists do.
 */
export function holidaysFor(state: StateCode, year: number): ComputedHoliday[] {
  const rules = RULES[state];
  const easter = easterSunday(year);
  const out: ComputedHoliday[] = [];
  const taken = new Set<string>();
  const emit = (h: ComputedHoliday) => { out.push(h); taken.add(h.date); };

  // Pass 1 — the days that exist on their own terms. A rule that REPLACES on a
  // weekend contributes nothing here when it lands on one: in NSW an Australia
  // Day that falls on a Sunday is not a public holiday at all, and treating it as
  // one would pay a Sunday shift at 2.5x that the state says is ordinary Sunday
  // work.
  const deferred: Array<{ rule: Rule; on: Date }> = [];
  for (const rule of rules) {
    const d = baseDate(rule, year, easter);
    const sub = rule.substitution ?? NEVER;
    const replaces =
      (sub.when === 'weekend' && sub.mode === 'replace' && isWeekend(d)) ||
      (sub.when === 'sunday' && sub.mode === 'replace' && dow(d) === 0);
    if (replaces) { deferred.push({ rule, on: d }); continue; }
    emit({
      date: ymd(d), name: rule.name, kind: rule.kind ?? 'public',
      ruleCode: `${state.toLowerCase()}.${rule.code}`,
      ...(rule.startsAtTime ? { startsAtTime: rule.startsAtTime } : {}),
      ...(rule.needsConfirmation ? { needsConfirmation: true } : {}),
      ...(rule.note ? { note: rule.note } : {}),
    });
    if ((sub.when === 'weekend' && sub.mode === 'additional' && isWeekend(d))) {
      deferred.push({ rule, on: d });
    }
  }

  // Pass 2 — the substituted and additional days.
  for (const { rule, on } of deferred) {
    const sub = rule.substitution as Exclude<Substitution, { when: 'never' }>;
    const d = nextFreeWeekday(on, taken);
    const additional = sub.mode === 'additional';
    emit({
      date: ymd(d),
      name: additional ? `${rule.name} — additional day` : rule.name,
      kind: rule.kind ?? 'public',
      // A distinct rule code for the added day: it is a SECOND row for the same
      // rule in the same year, so it needs its own identity in the unique key.
      ruleCode: `${state.toLowerCase()}.${rule.code}${additional ? '.additional' : ''}`,
      note: additional
        ? `${rule.name} fell on a ${['Sunday', '', '', '', '', '', 'Saturday'][dow(on)]}, so this weekday is a public holiday as well.`
        : `${rule.name} fell on a ${['Sunday', '', '', '', '', '', 'Saturday'][dow(on)]} and is observed on this day instead.`,
    });
  }

  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.ruleCode.localeCompare(b.ruleCode)));
}

/**
 * HOW FAR AHEAD WE GENERATE, AND WHY.
 *
 * One year back, three years forward, inclusive of the current year — five years
 * in all.
 *
 *   • BACK ONE YEAR because payroll reaches backwards. An amended timesheet, a
 *     back-paid shift, a leave reconciliation or a corrected pay run in July can
 *     all interpret a date in the previous financial year, and the award rate for
 *     that date has to still be right. It costs nothing and closes the case where
 *     a council installs in January and its first correction is for December.
 *
 *   • FORWARD THREE YEARS because a council rosters and plans ahead. The concrete
 *     case is somebody building next year's roster in November, which needs at
 *     least +1; a Delivery Program and the leave planning that goes with it reach
 *     further. Three covers those without pretending to more certainty than we
 *     have — beyond about three years the proclaimed days (the AFL Grand Final
 *     Friday, WA's King's Birthday, every show day) and the occasional gazette
 *     variation mean a generated row starts to look authoritative while being a
 *     guess, and a wrong holiday sitting in the register for four years is worse
 *     than an absent one somebody has to add.
 *
 * The window slides: every recompute regenerates it against the current date, so
 * a council that leaves the system running never runs out.
 */
export const YEARS_BACK = 1;
export const YEARS_AHEAD = 3;

export function yearWindow(today = new Date()): number[] {
  const y = today.getUTCFullYear();
  const out: number[] = [];
  for (let i = y - YEARS_BACK; i <= y + YEARS_AHEAD; i++) out.push(i);
  return out;
}

# LGERP, the WA instalment fee and instalment interest

Requirements list v0.1, Release 2, M06 WP01.10. Delivered in build `m06-2026-11-01a`.

An instalment plan can carry an **administration fee** charged on each instalment after the first, and an **instalment interest rate** (up to 20 per cent a year; the Local Government (Financial Management) Regulations 1996 set the maximum each year, and the council enters its adopted rate).

**Raise instalment fees and interest** on the levy screen works out, for every assessment on such a plan:

- the fee on instalments two onwards;
- interest on what is left to pay once each earlier instalment falls due, for the days until the next one: for instalment *n*, the instalments still to come (from *n* onwards) times the rate times the days since instalment *n* minus one was due, over 365.

Both are raised as charges on the assessment, recording how much belongs to each instalment. The first instalment carries neither; each later instalment carries its own fee and interest, and the instalments add up to the levy plus the fees and interest. Running it again replaces what it raised before.

An arrangement that defaults is taken up by the recovery schedule at its next stage (see the recovery schedule guide).

## Where it lives

| | |
| --- | --- |
| Migration | `0362_wa_instalment_charges.sql` |
| API | `raiseInstalmentCharges` and the instalment generators in `rates/rates.service.ts` |
| Screens | Rates, Levy Run; Rates setup, instalment plans |
| Tests | `db/instalmentchargetest.js` |

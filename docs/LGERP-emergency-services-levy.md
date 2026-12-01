# LGERP, the Emergency Services Levy (WA)

Requirements list v0.1, Release 2, M06 WP01.07, WP01.19 and WP01.25. Delivered in build `m06-2026-11-01a`.

## Levying it (WP01.07)

Each property is in an **ESL category**, set by DFES by where it is. For each year and category the council enters DFES's figures: the rate in the dollar on GRV, its minimum and maximum, and the fixed charges for land rated on UV (rural, and mining where it differs). A property can be put in the mining UV class.

The levy raises the ESL on the **ESL charge** like any other line on the notice, wherever that charge is in a rating category's configuration for the year:

- **Rated on GRV**: the category's rate on the current valuation's annual value, lifted to the minimum or held at the maximum.
- **Rated on UV** (its ordinary rate is on UV): the category's fixed UV charge, or the mining charge for the mining class.
- **No category**: no ESL line. The categories screen counts these so none are missed.

The WA pensioner and seniors concession takes its ESL share with its own cap (see the WA rebates guide). ESL is paid in the same instalments as the rates.

## The levy report (WP01.25)

By category and basis: the properties, the total GRV, how many were held at the minimum and at the maximum, ESL raised, interim ESL, concessions and the net.

## Remitting to DFES and the ESL payable (WP01.19)

For each quarter of the financial year: the ESL raised (a levy raised in June for the year ahead belongs to the first quarter; interim lines by the day they were raised), the concessions, the amount payable, what was remitted and when, and the **ESL payable** carried. Recording a quarter's payment takes the payable amount or the amount actually paid, with DFES's reference. A quarter is remitted once.

## Where it lives

| | |
| --- | --- |
| Migration | `0359_emergency_services_levy.sql` |
| API | `rates/esl.service.ts`, `rates/esl.controller.ts`; the ESL branch of `computeChargeRows` in `rates/rates.service.ts` |
| Screen | Rates, Levy Run, Emergency Services Levy |
| Tests | `db/esltest.js` |

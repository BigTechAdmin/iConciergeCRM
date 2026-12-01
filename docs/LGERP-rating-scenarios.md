# LGERP, rating scenarios

Requirements list v0.1, Release 2, M06 WP01.05 and WP01.06. Delivered in build `m06-2026-11-01a`.

## A scenario

A scenario is a copy of a year's rating configuration that can be changed without touching billing: for each category (and zone) and charge, the valuation it is rated on, the rate in the dollar, the minimum, the base amount and the fixed charge. It also holds the assumptions a long-term plan reads: valuation growth, a yearly increase in the rate, growth in the number of assessments and the number of years to project. A scenario can start from any year's configuration (next year's usually starts from this year's) or as a copy of another scenario, assumptions included. As many as are wanted are kept.

## How it is worked out

Assessment by assessment, as the levy does it, in the database:

- Each rateable assessment takes the line for its category and charge, its zone's own line before the category-wide one.
- Its value is on that line's basis: **GRV** is the current valuation's annual value, **UV** its land value, and anything else the assessment's rateable value. Valuation growth is applied on top.
- The rate in the dollar plus the base amount, lifted to the minimum where that is higher; or the fixed charge.

The same calculation on the year's live configuration is the baseline. The results show, by category and charge, the assessments, how many are held at the minimum, the current and modelled yield and the change; the overall change in dollars and per cent; and how many ratepayers go down, stay the same, or rise by up to 5, 5 to 10 or more than 10 per cent.

**Sensitivity** shows the yield as the rate in the dollar, the minimums or valuations move by set steps (minus 10 to plus 10 per cent). **Years ahead** runs the yield forward on the scenario's increase and growth, which is the figure a long-term financial plan takes. **Compare** sets several scenarios side by side.

## Applying one to billing

**Apply** writes the scenario's lines into the year's rating configuration and marks the scenario applied, after which it is not changed in place. It is refused for a year that has already been levied, because a configuration changed under a raised levy would leave the notices and the ledger disagreeing.

## GRV and UV in the levy

The levy now rates on the same basis the scenario modelled: a line valued on GRV takes the current valuation's annual value, and on UV its land value. Every other basis is the assessment's rateable value, as before, so NSW configurations are unchanged.

## Where it lives

| | |
| --- | --- |
| Migration | `0358_rating_scenarios.sql` |
| API | `rates/rating-scenarios.service.ts`, `rates/rating-scenarios.controller.ts`; `computeChargeRows` in `rates/rates.service.ts` |
| Screen | Rates, Rate Modelling, Rating scenarios |
| Tests | `db/ratescenariotest.js` |

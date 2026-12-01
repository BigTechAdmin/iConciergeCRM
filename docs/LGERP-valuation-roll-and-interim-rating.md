# LGERP, the Landgate valuation roll and interim rating

Requirements list v0.1, Release 2, M06 WP01.15, WP01.24, WP01.16 and WP01.09. Delivered in build `m06-2026-11-01a`.

## The roll (WP01.15, WP01.24)

**Rates, Valuation Import, Landgate valuation roll** takes the roll as a delimited file with a header row. Columns are found by name: the valuation number (also read as `valuation_no`, `val_no`, `pin`, `land_id`), the assessment number where the roll has one, the address, the GRV and the UV. A line with both a GRV and a UV is two valuations. Each property can carry its Landgate valuation number.

**Staging changes nothing.** Each line is matched (by valuation number, then assessment number) and compared with the property's current valuation:

- **Changed**, with the old and new value and the change in per cent;
- **Unchanged**;
- **First valuation**, where the property had none on that basis;
- **Not matched**, a line Landgate has that LGERP does not.

The **valuation change report** totals the old and new values by rating category and basis, and counts the changes over a threshold (10 per cent unless another is asked for). The lines can be read by status, largest change first.

**Applying** records each changed and first valuation as the property's current valuation from the date of valuation. With **interims**, every assessment whose value changed has its interim rate raised, and an interim notice issued.

## The interim rate and back-rating (WP01.09)

What the assessment would be charged for the whole year as it stands now, against what it has been charged (the levy plus every earlier interim), charge by charge. The difference runs from the effective date to the end of the year: an increase is an interim charge, a decrease an interim credit. Working it out again finds nothing more to raise.

When the effective date is in an earlier year, each year from then is worked out against its own configuration and the difference for each is **back-rated**: raised now, in the current year, saying which year it is for. A closed year's ledger is never written into.

## Valuation review (WP01.16)

A new value for one assessment, and a new rating category where it changes (rural land subdivided onto GRV, for example), from a date. The interim is raised on every charge that changes (a residential waste charge the farm did not pay, say) and an interim notice is issued. The **reviews report** lists each review, its categories and bases, and counts those from UV to GRV.

## Where it lives

| | |
| --- | --- |
| Migration | `0361_landgate_valuation_roll.sql` |
| API | `rates/valuation-roll.service.ts`, `rates/valuation-roll.controller.ts`; `interimRate` in `rates/rates.service.ts` |
| Screen | Rates, Valuation Import |
| Tests | `db/valuationtest.js` |

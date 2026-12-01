# LGERP, penalty interest by charge type

Requirements list v0.1, Release 2, M06 WP01.11. Delivered in build `m06-2026-11-01a`.

Penalty interest on overdue rates can now be treated differently by charge:

- **A charge can be exempt** (the domestic waste charge, a pool inspection fee), or carry **its own rate** in place of the year's (the ESL, say). Set on the charge, under Rates setup, Charges.
- **Legal and recovery fees**, and **interest already charged**, can each be left out of what interest is charged on. Set under Rates setup, Interest.

How the run works it out when any of these is set: the overdue amount (the balance less instalments not yet due) is taken oldest first (arrears and other amounts, then interest, then legal fees) and what is left overdue of this year's levy is shared across its charges by their net amount. Each part attracts its own rate: the year's, the charge's own, or none. With none of them set, interest is worked out exactly as before.

The instalment fee and instalment interest charges are exempt from penalty interest.

## Where it lives

| | |
| --- | --- |
| Migration | `0363_interest_by_charge_type.sql` |
| API | `runInterest`, `saveCharge`, `saveSettings` in `rates/rates.service.ts` |
| Screens | Rates setup, Charges and Interest; Rates, Interest Run |
| Tests | `db/interestbytypetest.js` |

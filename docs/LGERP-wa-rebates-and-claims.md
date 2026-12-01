# LGERP, WA pensioner and seniors rebates, and the claim to the State

Requirements list v0.1, Release 2, M06 WP01.03, WP01.04, WP01.08, WP01.18, WP01.22, WP01.23 and WP01.28, under the Rates and Charges (Rebates and Deferments) Act 1992 (WA). Delivered in build `m06-2026-11-01a`.

## The rebate

Two rebates ship, off until a WA council turns them on: **WA-PEN** (pensioner, 50 per cent) and **WA-SEN** (seniors, 25 per cent). Each has two pools:

- **Rates**: the percentage of the year's rebate-eligible rates, up to the rates cap.
- **Emergency Services Levy**: the percentage of the ESL, up to its own cap. A charge of the ESL kind, or marked as ESL, is the ESL.

Both run **pro rata** from the date the ratepayer became entitled. The State refunds a WA rebate in full, so it is recorded on the charges as wholly the government's share. The caps are set by the State each year and are entered on the two rebates before the levy.

A ratepayer's concession is recorded on the assessment: the rebate, the name on the card, the kind of card (Pensioner Concession, State Concession, WA Seniors, Commonwealth Seniors Health, DVA Gold or White), the card number as printed and the date of entitlement. Screens show the card masked to its last four characters; the claim file carries it in full for the State.

## The claim (WP01.03)

**Rates, Subsidy Claim, WA pensioner and seniors rebates**:

1. **Claim everyone not yet claimed** makes a claim batch (`WAR-<year>-001`) with one line per assessment: the card as it stood, the rates and ESL levied, and the rates and ESL rebate claimed. An assessment with a rebate but no card details is named and stops the claim until it is recorded.
2. **Lodge** marks the claim lodged, keeps a hash of the file and downloads it for the State. The file (proposed layout, to be confirmed against the Office of State Revenue's current specification) has a header row, one row per line and a total row.
3. **Response** reads the State's response (`line` or `assessment_number`, `status`, and optionally `reason_code`, `reason`, `amount_paid`) and marks each line accepted or rejected.

## Rejections and resubmission (WP01.04)

Rejected lines are listed with the State's reason. Each is either:

- **Corrected**: the right card number or name, which also fixes the assessment so next year's claim is right. **Resubmit the corrected lines** then makes a resubmission batch, recalculated, and each old line records the batch that took it.
- **Withdrawn**: the ratepayer was not entitled. The rebate comes off the assessment and the amount goes back on their account.

## The reconciliation

The panel reconciles the year: rebates granted on the levy, claimed, held back after rejection, not yet claimed, paid by the State and still owed by it.

## Deferments (WP01.08, WP01.18, WP01.22, WP01.23, WP01.28)

A ratepayer with the WA pensioner rebate on a pensioner, State concession or DVA card may **defer** their rates; a seniors card holder may not. What can be deferred is this year's rates after the rebate, less what is already deferred this year, and never more than the account owes.

- **Deferring** posts a credit adjustment to the rates account, so the amount attracts no penalty interest and no recovery action from that moment, and records it on the assessment's **deferred ledger** against the land.
- **Bringing it back**, on the sale of the land or when the entitlement ends, posts a debit adjustment back onto the rates account with the reason given, to be paid like any other rates. A deferred amount can also be **written off** without touching the rates account.
- The State claim carries each assessment's deferred rates for the year in their own column, beside the rebates.
- The **deferred rates report** gives each assessment's opening balance, deferred, brought back, written off and closing balance for the year, the totals, whether the movement reconciles to the closing balance, and how much of the year's deferrals has been claimed from the State.

## Privacy

On erasure the card holder's name and card number are cleared from the assessment and from claim lines; the claim amounts, dates and responses stay as the council's financial record.

## Where it lives

| | |
| --- | --- |
| Migrations | `0357_wa_rebates_and_claims.sql`, `0360_wa_rate_deferments.sql` |
| API | `rates/wa-rebates.service.ts`, `rates/wa-deferments.service.ts`, `rates/wa-rebates.controller.ts`, the WA path in `rates/rates.service.ts` (`applyWaRebate`) |
| Screen | Rates, Subsidy Claim |
| Tests | `db/warebatetest.js`, `db/wadefertest.js` |

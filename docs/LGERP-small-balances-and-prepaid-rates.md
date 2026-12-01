# Small balance write-offs and prepaid rates

Requirements list v0.1, Release 2, M06 WP01.29. Delivered in build `m06-2026-11-01b`.

## Small balance write-offs, with approval

Under **Rates > Write-Offs**, an officer with the write-off permission proposes a batch: every active assessment owing no more than a threshold they set (up to $100), with a reason. Nothing is written off yet. An assessment already waiting in a batch is not picked up by another.

Somebody else with the write-off permission approves it. Approval writes off each balance that is still exactly what it was when the batch was proposed, as a write-off transaction naming the batch. An assessment whose balance has moved since (a payment arrived, interest was charged) is left alone and the reason is recorded against it. A batch can be declined, with a reason, instead.

## Prepaid rates as a liability

Assessments in credit are money the council holds for ratepayers. **Post prepaid rates** (general ledger permission) moves the total of credit balances on the day out of the rates debtors control and into the liability the **prepaid** posting rule names: **2150 Rates Received in Advance** as shipped. The previous posting is reversed in the same step, so exactly one is ever live.

The rates debtors reconciliation counts that liability with the control account, so posting prepaid rates does not create a difference between the ledger and the assessment balances.

## Where it lives

| | |
| --- | --- |
| Migration | `0368_small_balances_and_prepaid.sql`; account 2150 and the prepaid rule in `seed/0022_rates_gl.sql` |
| API | `api/rates/small-balances` (`rates/small-balances.service.ts`, `.controller.ts`); `glReconciliation` in `rates/rates.service.ts` |
| Screens | Rates, Write-Offs: Small balance write-offs and Prepaid rates |
| Tests | `db/smallbaltest.js` |

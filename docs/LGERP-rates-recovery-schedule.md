# LGERP, debt recovery on a schedule

Requirements list v0.1, Release 2, M06 WP01.02. Delivered in build `m06-2026-11-01a`.

## The stages

| Stage | Starting rule | What it does |
| --- | --- | --- |
| Reminder | 14 days overdue, balance $10 or more | Reminder notice |
| Overdue notice | 35 days overdue, 21 days after the reminder, $10 or more | Overdue notice |
| Final notice | 56 days overdue, 21 days after the overdue notice, $50 or more | Final notice |
| Legal referral | Off to start; 90 days overdue, 28 days after the final notice, $250 or more | Recorded for referral, no notice |

Every figure is the council's to change, and each stage can carry a fee, charged to the account as a recovery charge when the stage is taken. Fees start at nothing: what is charged at each stage is the council's own adopted fee.

## How a run decides

- **Overdue since** the oldest unpaid due date: arrears carried forward, or the first instalment this year that this year's payments have not covered.
- **Stages are counted for this debt only.** Actions before it became overdue, or before an officer last marked it resolved, belong to an earlier debt.
- **One stage per account per run**, the first enabled stage not yet taken, once its days overdue, its gap and its minimum balance are all met.
- **Left alone:** an active payment arrangement; a hardship application waiting for a decision; an approved payment plan or extension. **Taken up again:** an arrangement that defaults.

Each run is logged with its date, who ran it (or that the daily schedule did), how many accounts it considered and moved on, the fees charged, why the rest were left alone and any that failed. Each action records its run and its fee transaction.

## The daily run

With **Run this every day by itself** on, the maintenance run makes the day's run once per calendar day.

## Where it lives

| | |
| --- | --- |
| Migration | `0356_rates_recovery_schedule.sql` |
| API | `rates/recovery-schedule.service.ts`, `rates/recovery-schedule.controller.ts` |
| Screen | Rates, Debt Recovery, Recovery schedule |
| Tests | `db/ratesrecoverytest.js` |

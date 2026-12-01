# Debt recovery letters from the council's templates

Requirements list v0.1, Release 2, M06 WP01.30. Delivered in build `m06-2026-11-01b`.

Each debt recovery stage (reminder, overdue notice, final notice, legal referral) has a letter the council words. When a recovery action is taken, whether by an officer or by the scheduled recovery run, the letter for its stage is produced from the template and kept with the action. The letter on file is the letter that was sent: changing the template later does not change it.

## The templates

Under **Rates > Debt Recovery**, **Recovery letters**, someone with rates configuration edits each stage's letter: its name, subject, wording, the number of days the ratepayer is given to pay, and whether it is produced at all. The wording is plain text with merge fields:

| Field | What it becomes |
| --- | --- |
| `{{ratepayer_name}}` | The ratepayer on the assessment |
| `{{assessment_number}}`, `{{property_address}}` | The assessment and its property |
| `{{amount_owing}}` | The balance when the letter is produced, including any fee charged at the stage |
| `{{fee}}`, `{{fee_sentence}}` | The stage fee, and a phrase naming it when there is one |
| `{{pay_by}}`, `{{date}}` | The date to pay by (the action date plus the days to pay) and the action date |
| `{{council_name}}` | The council |

A merge field that does not exist is refused, by name. The four letters ship as proposed wording, marked unconfirmed, for the council to confirm.

## Printing and mailing

A recovery run's letters print together, a page each, for the mail house or the office printer, as a page or a PDF. One letter can also be printed from its recovery action. On erasure of a ratepayer, the letters are swept with the recovery notes.

## Where it lives

| | |
| --- | --- |
| Migration | `0369_recovery_letters.sql` |
| API | `api/rates/recovery-letters` (`rates/recovery-letters.service.ts`, `.controller.ts`); the letter is written in `rates/recovery-letters.ts`, called from `recordRecoveryAction` and the scheduled run |
| Screens | Rates, Debt Recovery: Recovery letters |
| Tests | `db/recoverylettertest.js` |

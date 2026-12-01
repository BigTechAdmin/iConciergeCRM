# What a council owes, holds and pays on the day it goes live

Loaders: `apps/api/src/migration/loaders.go-live.ts`. Test: `db/golivetest.js`. Screen: **Set Up Your Council**, where each appears as a step with a template to download.

On 2 November 2026 every table in the database was checked against every loader, rather than every module against a loader or a written reason. Eight datasets a council certainly holds in its old system could only be keyed by hand. They now load like every other step: download the template, fill it, check it, load it, and revert it if it was wrong.

| Step | What it loads | Load first |
| --- | --- | --- |
| Bonds and Deposits Held | Every bond, deposit, retention or security still held for somebody else | Opening trial balance, customers |
| Asset Components | The seal, pavement, roof or structure an asset is depreciated by | Fixed-asset register |
| Employee Pay, Tax and Super Details | Pay group, how they are paid, tax scale, TFN, bank account, super fund, cost centre, work location, date of birth, home address | Employees |
| Leave Balances | Hours owed by kind of leave, as at the last pay run in the old system | Employees |
| Standing Allowances | Allowances paid every pay without a claim | Employees |
| Standing Deductions | Salary sacrifice, novated leases, union fees, child support and other deductions paid on to somebody | Employees |
| Risk Register | The register reported to the Audit, Risk and Improvement Committee | Organisation units, staff sign-ins |
| Contract Securities and Retentions | Bank guarantees, retentions and deposits held against live contracts | Contracts |

## Nothing here posts to the ledger

The opening trial balance already carries the trust liability, the retentions held and the leave provision. A bond loaded with a receipt would put the same money into the ledger twice, so bonds load as historical with no receipt journal and securities load with no journal. Refunding or releasing one later posts normally.

## What each load tells you

- **Bonds and deposits:** the total still held, and each trust liability account against what is held in it. A difference means a bond is missing from the file or the opening balance is wrong.
- **Asset components:** any asset whose components add up to more or less than its fair value.
- **Pay details:** every current employee the first pay run would refuse because something it checks is missing, and every employee who cannot go in a super contribution file yet.
- **Leave balances:** hours owed by leave type, to compare with the old system's leave liability report, and a warning when balances are as at more than one date.
- **Risks:** risks with no owner, and risks already due for review.
- **Contract securities:** the total held, and guarantees expired or expiring within 90 days.

## What is refused

- A bond of nothing, or one held for nobody in particular.
- A component depreciated by more than it cost.
- A tax file number that fails the ATO check digit, a tax scale the ATO does not have, or an employee number that is not loaded (this step never creates an employee).
- A negative leave balance for leave that cannot be taken in advance, or a balance with no as at date.
- A deduction given as both an amount and a percentage, or a child support deduction with no Registrar reference.
- A likelihood or consequence off the 1 to 5 matrix.
- A bank guarantee with no expiry date and no note saying it does not expire.

## Privacy

The pay details file holds tax file numbers and bank accounts. Move it the way the council moves payroll files. The migration ledger is cleared after thirty days, and a blank cell never wipes a detail already held.

## Still set up on a screen, and why

Some datasets are deliberately not loaded, each for a reason recorded in `setup-coverage.ts`: companion animal registrations (the NSW register is the Office of Local Government's), outstanding infringements (held by Revenue NSW), consultation submissions and consent (a person gave them, and importing one asserts that they did), and anything that is a log of what the old system did rather than a record the council holds.

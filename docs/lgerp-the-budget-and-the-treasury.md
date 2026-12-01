# The budget and the treasury

Build `the-budget-and-the-treasury-2026-10-07b`

Budgets, then reserves, investments, borrowings and grants, in the order you
gave. Five datasets, and they go together because they share one rule and
because they are all the same kind of gap: a screen that was correct and empty.

## The gap they close

**The adopted budget.** Every budget-vs-actual figure, every quarterly budget
review statement and every variance report in the product reads
`property.gl_budget`, and the only way to fill it was to type it in one account
at a time. An operational plan has several hundred lines. So on the first day
after cutover a council's actuals were real and every budget beside them was
zero, which does not read as "the budget has not been loaded yet". It reads as
every single account being catastrophically over, on every screen, with nothing
saying why.

**Restricted reserves.** A council's cash is mostly restricted: developer
contributions held for the works they were levied for, unexpended grants,
domestic waste management funds, the leave entitlements reserve. The figure
anybody actually quotes is the *unrestricted* remainder, and without this
register it cannot be worked out, so the council looks a great deal richer than
it is.

**Investments.** Reported to every ordinary meeting of council under clause 212
of the Local Government (General) Regulation, with a statement that every
holding complies with the Minister's Investment Order. An empty register means
that report comes out of a spreadsheet in the month everybody is watching.

**Borrowings.** Every loan at cutover is part-repaid.

**Grants.** Unexpended grant funds is the first figure an auditor asks for, and
it is received minus spent across every open grant. It is also externally
restricted money, so it comes off the unrestricted cash position too.

## The rule all five share: nothing posts a journal

The opening trial balance already carries the cash, the investments, the loan
liabilities, the restricted equity and the grant income. That is what the trial
balance loader exists for and it is why the sub-ledger loaders stopped posting
their own opening journals once a council loads one.

So a reserve load that posted a transfer would restrict the same money twice,
and worse, would put it in *this* year's "transfers to reserves", which is a line
in the income statement. A loan load that posted a drawdown would bring in cash
the council never received. The test suite asserts the general ledger does not
move at all across all five loads, and that cash at bank is exactly where the
trial balance left it.

For the same reason no reserve movement row is written for an opening balance: a
movement in this register can only be a transfer in or out, and a transfer dated
at cutover is a transaction that did not happen.

## Adopted and revised are two different numbers

This is the part of the budget loader that matters most.

`original_amount` is what council adopted and never changes. `amount` is the
revised budget: adopted plus every approved adjustment, which is what the
quarterly budget review reports against. The loader writes the adopted figure
and then adds any revote already on the record for that account and year —
exactly what the budget entry screen does, because a budget loaded through this
door and one keyed through that screen have to mean the same thing.

The consequence is the one you would want: **re-loading a corrected budget in
March does not wipe the adjustments council approved in December.** There is a
check for precisely that.

The summary states the operating result your file comes to, by year. That is the
number to check against what council adopted before committing, because an
expenditure column loaded into the income side turns a $1.2m deficit into a $90m
surplus and nothing else on the screen would look wrong.

Two more things the budget summary says rather than guessing at:

- **Lines against accounts the variance reports do not cover.** A capital program
  against an asset account, a transfer to reserves against equity — real in a
  council's budget, and invisible to budget-vs-actual and the QBRS, which cover
  income and expenditure. They load, and the count is named.
- **Monthly phasing, and whether it adds up.** Every report reads the annual row,
  so a file of nothing but twelve months would load perfectly and leave every
  variance report at zero. The annual total is now worked out from the months
  where the file did not supply one, and where it supplied both, the difference
  is reported per account rather than silently preferred one way.

## The borrowing schedule has to start in the right place

The register builds an amortising schedule from the original terms, which is
right — it is how the loan actually works — and it means a loan loaded at cutover
arrives showing the full amount drawn with a first repayment dated years ago.

So the file carries the outstanding balance from the lender's own statement, and
the loader marks the schedule paid row by row from the first until the closing
balance comes down to it. The forward schedule then starts where the loan
actually is. The historical rows get no invented payment date and no journal:
those repayments were made, and they were made in the council's old system.

**It will not land exactly, and that is reported rather than hidden.** An
equal-instalment schedule rebuilt from the original terms cannot reproduce a loan
that has had an interest rate reset, a repayment holiday or an early repayment.
The outstanding figure held against the loan is the council's, from their
statement; the difference is in how the remaining repayments are shaped. The
summary names it per loan, in dollars, and says what causes it, so the council
decides whether to correct the terms or accept the shape.

## Grants are stored as transactions, not as columns

The received and spent position goes in as one transaction each against the
grant, rather than as a pair of numbers on it. That is not tidiness: received and
spent are derived from the transactions everywhere else in the product, so a
grant whose position was held in columns of its own would read correctly on the
day it was loaded and then stop moving the first time somebody receipted a
claim. Re-running the file corrects the position rather than receipting every
claim a second time, and it never touches a transaction recorded in this product,
which has a journal behind it.

## A counter that could not be pushed past

Migration 0293 is a small fix with a wide reach. The migration seam keeps a
council's own identifier and then pushes the counter past it, so a record created
after go-live cannot collide with one already printed on a notice. That worked
for the counters that live in `meta.sequence_generator` and raised an error for
the other kind — a plain Postgres sequence read through `meta.next_ref`.

Borrowings are the second kind. So the first loader to keep a council's own loan
reference would have failed the whole batch at the very end of an otherwise good
load. The function now handles both kinds, forward only, with a value that does
not match the counter's shape leaving it alone. That also closes the same latent
hole for every future loader against a register numbered that way: permits,
approvals, certificates, leave.

## What each summary tells a council before they commit

- **Budget** — the operating result by year; lines the variance reports will not
  cover; whether the phasing adds up to the year.
- **Reserves** — how much of the council's cash this makes unavailable, split
  external and internal; reserves carried across in deficit, because restricted
  money that has been spent is a finding rather than a balance.
- **Investments** — the portfolio and the largest counterparty as a share of it,
  because that share is what the Investment Order caps; holdings nobody has
  assessed for compliance, counted rather than reported as compliant; holdings
  that genuinely do not comply, which load because a grandfathered deposit has to
  be reported as what it is; term deposits with no maturity date, which will
  appear on no maturity report; and rates below 0.25%, which are almost always
  4.85 keyed as 0.0485 and are also exactly what an at-call account really paid
  in 2021, which is why they load rather than being refused.
- **Borrowings** — the debt this brings onto the books, and the per-loan
  difference between the rebuilt schedule and the statement.
- **Grants** — unexpended grant funds; grants spent ahead of the claim; grants
  received beyond the amount awarded; open grants already past their end date.

## Testing

A new suite, `db/treasuryloadtest.js`, at **72 checks**, covering all five
through the real batch door. Among them:

- Budget-vs-actual, which was showing every account at a zero budget, shows the
  loaded figure.
- A revote approved in the December quarter survives a corrected budget being
  re-adopted in March: adopted moves to $31.5m and revised to $31.75m.
- Twelve monthly figures with no annual row produce an annual total of $1.2m,
  and the summary says the phasing is held for the council rather than read by
  the reports.
- A 240-month quarterly loan arrives with 80 repayments, the historical ones
  marked paid with no invented date and no journal, the register's outstanding
  figure within one repayment of the $5.94m statement, and the next repayment due
  a future one.
- The loan counter — the plain-sequence kind — is pushed past the council's own
  references, and a loan raised in the product afterwards gets a reference of its
  own.
- The grants dashboard reads the loaded transactions, and re-running the file
  leaves six transactions rather than twelve.
- No journal is posted by any of the five, and cash at bank is untouched.
- Reverting the borrowings batch removes the loans and their schedules and leaves
  the other four registers where they were.

Every assertion counts a *delta* against the demonstration council's existing
registers rather than an absolute, so the suite does not quietly break the next
time a row is added to the seed.

`db/cutovertest.js` is at 163 and now probes the new loaders' lookups — the four
funds, the instrument types, the repayment frequencies, the grant vocabularies —
against the mapping screen in both directions, and holds all five shipped
templates to the rule that every lookup value in their own worked example must be
one the loader accepts.

`db/financetest.js` 128, `db/gpfstest.js` 42, `db/statutorytest.js` 24,
`db/migrationtest.js` 44, `db/custtest.js` 332 and the three coverage ratchets
all re-run green.

`MIGRATION.md` now says thirty datasets and lists them, with the no-journal rule
and the two things worth knowing about the budget and the loans written out for
whoever runs the cutover.

## Running it

Nothing changes. `Start.bat` for the API on port 3000 and the staff app on 5173,
`Start-Resident-App.bat` for the resident app on 8081. Close the old server
window fully before restarting, then check that
`http://localhost:3000/health` shows `the-budget-and-the-treasury-2026-10-07b`.

## What is next

That is the loader list you gave me finished. Still on the list from earlier: the
remaining heavy screens for the tab treatment — Community, Disposal Runs,
Encryption at Rest, User Admin, Privacy and Finance are the measured candidates.

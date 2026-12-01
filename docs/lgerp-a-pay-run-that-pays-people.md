# A pay run that pays people

Build `a-pay-run-that-pays-people-2026-10-06e`

This is the fourth of the four things you asked for in People and Payroll. The
first three went out in the last build: the establishment count, the leave
analysis report by organisation structure, and more than one organisation
structure. This one is "ability to properly run payroll", and it turned out to be
the largest of the four, because what was missing was not the arithmetic.

## What was already good, and what it stopped short of

The calculation was genuinely good. Real award interpretation against the Local
Government (State) Award with the clause number on every payslip line, the ATO's
own Schedule 1 coefficients for the tax, employer superannuation, an approval
gated on its own permission, and Single Touch Payroll prepared honestly.

Everything after the arithmetic was missing.

**Salaried staff could not be paid at all.** The run selected from the timesheet
table, so an employee with no timesheet in the period produced no payslip, and
there was no annual salary column anywhere in the schema. Every director, every
planner and most of the office is salaried. A council could not have run its
first pay.

**No pay run ever reached the general ledger.** Employee costs are the largest
line in a council's operating statement and the ledger had none of it.

**There was no bank file, and nowhere to hold an account.** There were no bank
fields on an employee at all, so there was nothing to pay anybody with.

**There was one deduction, PAYG.** No salary sacrifice, no union fees, no child
support, no additional tax.

**`paid` was a status nothing ever set.** The check constraint allowed it and no
code path wrote it, so every run in the system was approved for ever and the
product could not tell a pay that had gone out from one still waiting.

## What a pay run does now

A salaried officer appears in the run, paid their salary spread over the period
and pro-rata on the position's FTE. Pay basis is not a kind of employee: a
salaried officer who works a public holiday still gets the award penalty, from
the same engine. A salaried officer with a timesheet gets their salary and their
overtime.

Approving the run posts a journal: employee costs to expense, and PAYG,
superannuation, each deduction and net pay to their own liabilities. Four new
accounts exist so that this is a journal a payroll officer can reconcile rather
than one line against "provisions and accruals" — PAYG Withholding Payable,
Superannuation Payable, Net Wages Payable, Superannuation expense. Each is a
balance somebody checks against an external statement: the ATO portal, the super
fund, the bank.

A direct-entry (ABA) bank file can then be produced, which is how the money
actually moves. A run with anybody missing bank details is refused and the
refusal names them, because a file that silently leaves two people out is how
somebody is not paid, finds out on pay day, and nobody can say why.

Marking the run paid raises the second journal, clearing net wages payable to
cash at bank. Two journals rather than one, deliberately: approving a pay run and
paying it are two acts on two days, and a council's bank reconciliation depends
on the difference. Marking it twice is refused, because that would clear the bank
a second time.

## Deductions, and the order, which is the tax

Six kinds are set up and a council can hold more, because they are data rather
than something written into the engine. Each one says which side of the tax it
falls on, and that is the whole point of the field:

- **Before tax** — salary sacrifice. It reduces the earnings PAYG is worked out
  on, which is the only reason anybody sacrifices into superannuation at all.
  Taking it after tax overwithholds every affected person in every pay and they
  find out at the end of the financial year.
- **After tax** — union fees, social club, a novated lease's post-tax share. It
  comes off the net and changes no tax.
- **Extra tax** — additional withholding the employee has asked for, added to the
  PAYG rather than deducted beside it, because it is tax and it goes to the ATO
  with the rest.

A deduction is held against the person rather than keyed into each run, because a
union fee entered twenty-six times a year is one forgotten once and
double-entered once, and neither is noticed until somebody checks a payslip.

Child support under a section 72A notice is marked as a deduction the council is
directed to make. The screens say so, and ending one reminds whoever did it that
it is the notice that has to be withdrawn, not the line in the payroll system.

An ended deduction stays on the list with the date it stopped. The question a
payroll officer is asked is never "what comes off her pay now", it is "why did
this come off her pay in March", and a deduction that disappeared the moment it
stopped would leave an old payslip with a line nobody could account for.

## A council can now enter all of it itself

This is the part that mattered most and was easiest to miss. The salary column
and the three bank columns existed and **nothing in the product could write
them**. They appeared in the demonstration data and in the pay run and in no save
path anywhere, so the feature worked only on the seeded council. You could not
have put your own general manager on a salary, and you could not have given
anybody an account to be paid into.

The employee record now carries pay basis, annual salary, BSB, account name and
account number, under People then Employees, in a band marked "How this person is
paid" next to the superannuation fund. Each refusal names the consequence rather
than the rule:

- A BSB of five digits is refused, and the refusal says the bank rejects the
  whole file rather than the one line, so nobody in the run is paid.
- Putting somebody on a salary with no figure is refused, because they would
  simply not appear in a pay run and nothing on the screen would say why.
- A salary of $1,045,000 where $104,500 was meant is questioned rather than
  accepted.
- A save that does not mention the pay fields leaves every one of them alone, so
  a save meant to fix a misspelt surname cannot wipe somebody's salary. That is
  the same rule the superannuation fund already had.

**The account number is kept in full and never sent to a browser.** A payroll
system cannot pay anybody with a masked number, because the file the bank reads
needs the real one. So the column holds it, the file is built on the server, and
the API returns only the last three digits. The screen shows `•••829` and has two
separate controls — type a whole new number to replace what is on file, or tick a
box to remove it. Saving the hidden form back is refused by name, because it
would destroy the account it was hiding.

## Who could not be paid, said before pay day

The bank file refusal is right but it arrives at the worst possible moment: the
Thursday afternoon the money is due, with the bank cut-off coming. The same
question is now answered on the pay run screen while the run is still a draft, so
it is a five-minute fix instead of a person not being paid. The run also says
where it has got to in a sentence — not committed, approved and posted but not
yet paid, or paid on a date with net wages payable cleared to cash at bank.

## Three screens that existed only as an API

The establishment count, the leave analysis and the other organisation structures
went into the last build as working routes with a test suite and **no screen**.
That has been fixed, and each is its own tab of People rather than three more
panels of one screen, because a director, a payroll officer and whoever is
building a cost-centre structure arrive for one of them and never the other two.

**Establishment** is positions and FTE, funded against filled, as at a date you
choose, rolled up each part of the organisation to any depth. Funded and unfunded
vacancies are separate columns throughout, because a funded vacancy is a seat to
recruit to and an unfunded one is a seat held open against a saving, and reporting
them as one number tells a council to recruit to posts it has already decided not
to. The date matters because a position funded out of a one-year grant is
establishment this year and not next. Exports to CSV.

**Leave** is three tabs. The analysis report shows what is owed in hours and in
dollars, who is over the excessive-leave threshold (which you can set; it defaults
to 304 hours, eight weeks on a 38-hour week), and what was actually taken in a
period you choose — all by part of the organisation, using the same walk the
establishment uses so the two cannot disagree about who is where. Requests are
approved, declined or cancelled with the reason recorded, and the hours move as a
movement rather than an edit. Balances shows one person's figures and every
movement behind them, and runs the monthly accrual pro-rata on each position's
FTE, refusing to run the same month twice.

**Structures** lists the structures a council runs at once and places people into
the secondary ones, including a share of a person — 60/40 across two cost centres,
which is the thing a cost-centre structure exists to express and which a single
tree can never say. The operational structure cannot be placed into: somebody's
place in it comes from their position, which is what approvals and payroll route
through, and a second way of saying it would be a second answer to "who approves
this".

## Screens, not prompts

Everything new here uses the product's own dialog rather than the browser's
`prompt` and `confirm`. A browser prompt is an unstyled box outside the page that
cannot be validated and that a screen reader never meets, and two of the things
being collected are the reason a person is told their leave was refused and the
date a payment actually left the bank. Both now come with the consequence written
out before the button is pressed.

## Testing

`db/payruntest.js` is at **57 checks**, covering:

- A salaried officer paid pro-rata on FTE: $11,923.08 for a fortnight of a
  $310,000 salary, with no timesheet in the period at all.
- Salary sacrifice taken before tax: PAYG of $4,013 on $11,326.93 rather than on
  the full $11,923.08.
- An after-tax deduction coming off the net and leaving the tax alone.
- A statutory deduction saying on the payslip that it is required by notice.
- A deduction that is somehow both an amount and a percentage, refused.
- The deductions held against one person listed with the reference, the basis and
  whether it is statutory, including the ones that have stopped.
- Paid leave reaching a payslip, which Single Touch Payroll's year-to-date
  paid-leave figure was already reading from and finding nothing in.
- The approval journal balancing: Dr 5300 $75,230.78, Cr 2500 $21,260.00, Cr 2510
  $8,956.18, Cr 2520 $53,350.13.
- The bank file: a descriptive record, a detail record per person, a total record
  the bank can check the file against, offered as a download, and refused by name
  when anybody has no account.
- The paid step clearing 2520 to 1100, refusing a second time, and refusing a run
  nobody approved.
- A council entering a salary and a bank account itself, the BSB stored
  punctuated and the account digits only, the account read back as its last three
  digits and nowhere in the response in full, the hidden form refused on save, and
  a surname fix leaving every pay field alone.
- The run naming who has no bank account before anybody asks for a file, and
  going quiet once everybody has one.

`db/establishmenttest.js` stays at 60, `db/payrolltest.js` at 73,
`db/stptest.js` at 77, `db/custtest.js` at 332, `db/orgtest.js` at 90,
`db/selfservicetest.js` at 61, `db/securitytest.js` at 427 and
`db/staffnavtest.js` at 179 — the last of which is the ratchet that caught the
browser prompts and the dead Save buttons in the first draft of these screens.

Five new privacy-census entries were added for the leave, placement and deduction
tables: all staff records under the Fair Work Act employee-record retention, none
of them reachable by a resident erasure. A child-support deduction discloses a
family law matter and a union deduction discloses union membership, so each entry
says why rather than being filed with a shrug.

## Running it

Nothing changes. `Start.bat` for the API on port 3000 and the staff app on 5173,
`Start-Resident-App.bat` for the resident app on 8081. Close the old server
window fully before restarting, then check that
`http://localhost:3000/health` shows `a-pay-run-that-pays-people-2026-10-06e`.

## What is next

In your order: service request history, then budgets, then reserves, investments,
borrowings and grants. The remaining heavy screens are still on the list for the
tab treatment — Community, Disposal Runs, Encryption at Rest, User Admin, Privacy
and Finance are the measured candidates.

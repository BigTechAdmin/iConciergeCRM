# Job costing, and plant and fleet

Build `jobs-plant-2026-10-18a`

This is the second delivery of the six absent modules. It is two of them, in one
zip, and they are together because they cannot sensibly be apart: a machine's
cost is a job, and a charge-out is a cost coded to the job the machine worked on.
Building plant first would have given it nowhere to put either number.

In the register I sent you, job costing was 0 met, 0 partial, **32 absent** (26
functional, 6 non-functional). Plant management was 0 met, 0 partial, **32
absent** (27 functional, 5 non-functional). What was there, in both cases, was a
general ledger that could carry an account and a cost centre, and an asset
register that knows a grader is worth $240,000 and nothing about what a plant
officer does with it.

## The one decision that shaped both modules

**A job is a second dimension on the general ledger, not a side ledger.**

`property.gl_entry` now carries `job_id` beside `account_id` and
`cost_centre_id`. A cost on a job is a line in the general ledger with the job
written on it, which means "what did the Bellevue Road job cost" is a sum over
the ledger and reconciles to the financial statements by construction. There is
no job cost ledger of its own, because a second set of books is a second set of
books: it agrees on the day it is written and drifts from that afternoon on, and
the drift is always found in the worst week of the year.

The alternative was the usual one, and it is worth saying why it was not taken. A
job cost ledger is easier to build, faster to query, and can be reconciled with a
report. But "can be reconciled" means somebody has to, every month, for ever, and
the month nobody does it is the month the works programme is quietly wrong.
Putting the job on the ledger line costs one column and one index, and removes
the question.

Everything else in these two modules follows from it:

* A plant item gets a **maintenance job of its own** when it is created, so a
  repair, a part or a tank of fuel is an ordinary supplier bill coded to that
  job, and the machine's lifetime cost is the ledger's answer.
* A **plant recovery** debits the works job and credits the account the machine's
  own costs collected in, so the grader's fuel and tyres are carried out to the
  roads that used it instead of sitting in one lump nobody can attribute.
* A **private works recovery** and an **agency claim** are both computed from
  that same ledger, which is why neither can be argued with.

## What job costing does

**Three levels, and every figure rolls up.** A job is a piece of the works
programme, a work order is a crew's piece of that job, an activity is what was
done. One recursive query answers "this job and everything under it", and every
position, every claim and every recovery uses it. A figure that was right at the
activity and wrong at the job would be worse than no figure, because a manager
acts on it. The hierarchy is enforced by a database trigger as well as by the
service, because the tree is walked by recursive SQL and a cycle in it is a query
that never returns.

**Activity codes and cost elements are different questions.** An activity says
what was done (heavy patching, drainage, slashing, line marking); an element says
what it cost (labour, plant, materials, contractor, overhead). A job type decides
which activity codes a job may use, and the restriction is enforced **on save**
rather than hidden in the picker, because an officer with an old browser tab is
exactly the person who files a cost against the wrong activity. A type with no
restriction offers every active code, which is the right answer for a council
whose parks crews cost work to a wider spread than a vendor can guess.

**Budget, actual, committed, and a flag that does not lie.** The position on a
job is budget less actual less **open purchase commitments**, which is the same
arithmetic the procurement module already uses for an account. That matters: the
money is gone the moment a purchase order is approved, not when the bill arrives,
and a budget check that ignores commitments says there is room right up to the
invoice. Amber and red are set by the council. A job with **no budget** is
flagged `none` and drawn grey, not green: nothing has been measured against
anything, and painting it green would be the product asserting something nobody
said.

**A purchase order against a job warns the approver** when it would take the job
over, by job, with the figures in the sentence. It warns rather than refuses by
default, because a works manager committing the last of a budget on purpose is
the ordinary end of a financial year, and a council that wants it refused sets
the second flag. A job nobody has budgeted is never warned about, because it
cannot be exceeded and warning about it would teach approvers to dismiss the
warning that matters.

**Private works.** Costs on the job split into labour, plant, materials and
other, a margin on top, and a debtor invoice with **one line per element plus the
margin** rather than one line for the lot: a customer charged for private works
asks what the money was for, and "works" is not an answer anybody accepts. The
recovery is shown in full before anything is raised, with every blocker named at
once rather than one refusal per attempt. A second recovery takes only the costs
posted since the first one, which is what stops the same work being billed twice.

**Agency contract works.** An approved schedule of roads, chainages, activities
and unit rates, which is what a Road Maintenance Council Contract is actually
written in terms of. The claim converts cost into the schedule's own unit (square
metres of patching, kilometres of slashing) because that is what the agency's
form asks for, and a lump sum line carries **no** quantity rather than a quantity
of one, because "1 lump sum" is a number somebody will eventually try to
multiply. A line is capped at what is left of its own budget. Budget moves
between lines with a reason on it, and a reallocation that would raise the total
the agency approved, or strand a line below what has already been spent on it, is
refused. One claim per period per schedule, because two claims over one month is
how an agency gets billed twice. Submitting it raises the debtor invoice and the
claim stops being editable, because it is now the record of what went out.

**The cleanse archives and deletes nothing.** A job that has had a cent posted to
it is part of the ledger's own history. Archiving is a date and a name on the
row, it refuses while children are open or money is committed, and an archived
job is still searchable.

## What plant and fleet does

**The register holds hired plant too, and hired plant is never an asset.** A
hired excavator gets a plant number, a charge-out rate and a service regime, and
the asset link is refused by a database constraint rather than by a convention,
because the whole reason plant is its own register is that one of these two
things must never become the other. An asset record for a machine the council
does not own would depreciate it and would land in Special Schedule 7.

**Nothing is recovered at a guessed rate.** A machine with no charge-out rate
effective on the day it was used is **named** and its line is left unposted. That
is the single most important sentence in the module. The alternative is a
plausible wrong charge on a works job, and a wrong number nobody queries is worse
than a refusal somebody acts on. The dashboard leads with the count, and the
go-live checklist counts it as well, because a council otherwise finds out at the
end of the month when the works costs are short and nobody can say by how much.

**Rates are a history, not a column.** A new charge-out rate closes the current
one the day before it starts. A recovery posted last quarter has to stay
explainable at the rate it was charged, and an update in place silently restates
it. The same for the fuel tax credit rate, for a stronger reason: the ATO changes
it every February and every August, and the number goes onto a business activity
statement.

**A meter may not fall quietly.** A reading below the last one is refused unless
it is declared a correction or a replaced meter, with the previous reading and
its date in the refusal. An hour meter that goes backwards is either a fault or a
new meter, both need a person, and the service intervals are computed from these
numbers.

**The service forecast has three answers, not two.** Due, not due, and **cannot
be told**. A regime with no last service recorded cannot be computed, and
reporting it as not due would be the product asserting something nobody said, so
it is listed separately as work a plant officer has to go and do. A regime falls
due on **either** measure, which is how a manufacturer writes it: every 250 hours
or every six months, whichever comes first. A decommissioned or disposed machine
is not on the list at all.

**Utilisation comes off the timesheet, and a clocking splits.** The costing lines
are a child table of the timesheet entry rather than columns on it, so one day
can be split across several jobs and several machines. The hours are **not**
required to equal the clocking: an operator who worked eight hours and ran the
grader for six has six plant hours and eight labour hours, and a product that
insisted the two match would be wrong about one of them. What is reported is when
the costed hours do not add up to the clocked ones, because that is work nobody
has coded.

Posting a timesheet writes **two journals**, one sourced `plant` and one sourced
`labour`, because the source of a journal is what tells a job report which
element a cost is, and one journal cannot be both. The labour rate is the award
rate for the employee's own grade and step plus the council's on-cost
percentage: a second rate kept in this module would be a second answer to "what
does an hour of this person cost". Lines that cannot be costed are reported by
name and the rest still posts, because a run that fails on one line is a run
nobody can get through on a Monday morning.

**Costed when the timesheet is approved.** The moment a manager approves a
timesheet with job-coded hours, its labour (with the on-cost) and plant use are
costed to the jobs in the background, so nobody has to remember to post it
(migration 0404). A council that would rather cost by hand can switch this off
in the job costing settings. A timesheet that cannot be costed is left for the
manual action, and the approval stands.

**Fuel, and the credit the council can claim on it.** Litres by machine by
eligibility code, each valued at the rate that applied **on the day the fuel was
issued**, so a quarter straddling a rate change is claimed at both rates. Litres
with no eligibility code, and eligible litres with no published rate for the day,
are **named** rather than left out: a claim is only accurate if what it cannot
account for is said out loud, and this figure goes on an activity statement. A
fuel docket's meter reading is recorded as a meter reading as well, which is the
cheapest reading a council ever collects.

**Cost and recovery are two figures from two places, and are never added
together.** Cost is the general ledger on the machine's own maintenance job.
Recovery is the charge-out register. Reported side by side, per machine and
across the fleet, with cost per hour, recovery per hour and litres per hour,
because a machine recovering well under its cost is either charged out too
cheaply or not used enough and that is the argument a plant officer needs the
screen for.

**Decommissioning really stops things.** The charge-outs stop, the service
triggers stop, anything unposted against the machine is cancelled rather than
left to be posted later by mistake, and the council's own decommissioning
checklist is created against the record **once**, so changing the checklist in
settings does not rewrite one somebody is working through. Reactivation needs a
reason. A disposal records the sale and hands off to the asset register as a
**state** on the disposal row: `pending` where there is a fixed asset behind the
machine, and `not_applicable` where there is not, which is a different thing from
nobody having got to it yet. It does not write the asset off, because the asset
module posts the gain or loss on disposal and keeps Special Schedule 7 right, and
doing it from here would be a second implementation of a journal that exists.

## What separate duties mean on these two screens

The read, add and delete ladder cannot express the things that actually need
separating, so five permissions sit beside it.

| Permission | What it is for |
|---|---|
| `jobs.config` | The code catalogue, the job types and the budget thresholds. A council's control environment, not a works officer's preference. |
| `jobs.schedule` | The agency schedules, their activities and their reallocations. Their unit rates are what every claim is computed from. |
| `jobs.claim` | Raising a private works recovery, and submitting an agency claim. **Billing somebody is not an edit**, and deliberately not the same authority as setting the rate they are billed at. |
| `plant.rates` | Charge-out rates, fuel tax credit rates, and marking the asset register hand-off done. One is what every job in the council is billed at; the other goes onto an activity statement. |
| `plant.recover` | Posting a recovery, cancelling one, and lodging a tax credit claim. Every one of these **writes a journal**, which is not the same authority as entering the usage that will be posted. |

A works officer with read and edit can do the whole day's work without any of
them: open a job, add a work order, set a budget, read what it has cost. A plant
officer can read a meter, book a service, enter a tank of fuel, cost a timesheet
and enter the charge-out somebody else will post. Both are asserted in the test
suites, in both directions.

## Three defects found and fixed on the way

These were not in the new modules. They were found by reading the paths the new
modules depend on, and they are fixed in this build.

**1. A timesheet a manager declined was paid in full.** `property.timesheet`
allows four statuses and nothing in the product ever wrote `approved` or
`rejected`. The approval a submission raises was decided on its own row, the
timesheet stayed `submitted` whatever the manager said, and the pay run selects
`status IN ('submitted','approved')`. So a declined timesheet, with the reason
typed into the approval, was paid, and the only record that it had been refused
was on a row nothing joined to it. The decision now reaches the timesheet through
the link the timesheet already carried. Job costing also refuses to charge a
rejected timesheet's hours to a road, because the council has decided it is not
paying them.

**2. A reversal of a plant recovery came off the wrong element.** A reversal is
posted with the source `reversal`, and the job report derives an element from the
source. So cancelling a plant charge-out brought the job's **total** cost back
down correctly, and left its **plant** figure where it was for ever with an equal
negative sitting under "other". The total right and both halves of the split
wrong is the worst of the three outcomes, because nothing looks odd until
somebody adds the elements up. The source is now resolved through the reversal
link, in one place, for every subledger rather than the one that noticed.

**3. `node run.js reset --yes` stopped working on a default Postgres.** The
command dropped every schema in one statement, which takes a lock on every
object it drops and on everything that depends on one. With the thirty tables
these two modules add, `property` is now over fifteen hundred relations once
indexes and sequences are counted, and Postgres answered *out of shared memory,
you might need to increase max_locks_per_transaction*. Telling an operator to
tune `postgresql.conf` before they can rebuild a test database is the wrong
answer, so the tables are now dropped a hundred at a time, each batch its own
statement, and the empty schemas afterwards.

There is also a fourth thing worth knowing rather than fixing: the labour half of
a timesheet recovery had no guard against being posted twice. The plant half is
guarded by a unique index on the charge-out register, but labour writes no such
row, so recovering one timesheet twice posted the labour again at full value onto
the same job and both journals looked ordinary. The costing line now records the
journal that costed its hours, which is also the answer to the question an
officer actually asks when the figures look wrong: not "has this been done" but
"which journal".

## What a council has to set up, and what ships

Shipped as reference data, because an install that started with none of it would
refuse nothing and offer nothing either:

* **20 activity codes and 5 cost elements**, the activities nearly every NSW
  council's road and parks programme is built from, each with the unit an agency
  schedule claims it in.
* **8 job types**, including private works pointing at an income account and
  agency contract works.
* **5 plant groups** (heavy plant, trucks, light vehicles, small plant,
  attachments), with the charging basis each one implies.
* **5 ATO fuel tax credit eligibility codes**, including one that earns no credit
  at all, so "this machine earns nothing" is a decision recorded against the
  machine rather than a blank that looks like nobody got to it.
* **Three ledger accounts** an internal recovery needs and no chart of accounts
  has until it starts doing one: plant hire to others, plant operating costs
  recovered, and labour recovered to jobs. The last two are contra expense
  accounts on purpose: the cost was recognised once when the fuel was bought, and
  crediting it back out as it is charged to jobs is what stops it being counted
  twice. What is left in them at 30 June is the plant the council ran and did not
  charge to anything, which is a figure worth looking at.

**Not shipped, deliberately:**

* **No fuel tax credit rates.** The ATO's rate depends on the fuel and the use,
  changes with the consumer price index twice a year, and lands on a business
  activity statement. A tax rate shipped by a software vendor is a figure nobody
  checked, and it is wrong every February and every August. The claim names every
  litre it could not value, so a council that has not entered them gets a claim
  that says so rather than one that is quietly short.
* **No charge-out rates.** What a council charges its own jobs for a grader is
  the council's figure.
* **No labour on-cost percentage.** Superannuation, leave and workers
  compensation are usually between 25 and 45 per cent, and an invented figure
  would misstate every works job in the council by that much. It ships at zero,
  which is wrong in a knowable direction and obvious on the first job report,
  rather than wrong by an amount nobody can see.
* **No job types' default expense accounts**, except the plant one, where there
  is exactly one right answer. A guess sends real costs to an account somebody
  has to find and move.

The demonstration data adds a works programme an evaluator can open: a
three-level roads job with budgets, a private works job with a customer behind
it, an approved agency schedule with four activities and unit rates, seven
machines across four groups with rates, meters, services at three different
stages of falling due, tools, fuel, and two charge-outs left waiting so that
pressing Post produces a real journal. It writes **no** `gl_entry` against any of
it, and that is the point: an actual cost is a general ledger posting, and a seed
that invented one would be a journal no subledger raised.

## The go-live checklist gained three questions

* Are there any **job types** to code work to?
* Is there a **fleet in the register** at all?
* How many **active machines have no charge-out rate effective today**? Counted
  the other way round from every other item on that page, so zero is the good
  answer, and it is the one that silently shortens every works cost.

## What is new in the database

Thirty tables across two migrations, and one column on an existing one.

Migration `0301` adds the job dimension: `job_code`, `job_type`,
`job_type_code`, `job` (self-referencing, with a trigger that refuses a wrong
parent level and a cycle), `job_budget`, `job_recovery`, `contract_schedule`,
`contract_schedule_activity`, `contract_reallocation`, `contract_claim`,
`contract_claim_line`, `job_settings`, and `job_id` on `gl_entry`,
`gl_commitment`, `purchase_order_line` and `purchase_requisition_line`.

Migration `0302` adds the fleet: `plant_group`, `plant_ftc_code`,
`plant_ftc_rate`, `plant`, `plant_rate`, `plant_meter_reading`, `timesheet_cost`,
`plant_usage`, `plant_fuel`, `plant_ftc_claim`, `plant_service_regime`,
`plant_tool`, `plant_decommission_task`, `plant_disposal`, `plant_settings`.

Every one of them is audited, and the suites assert that no change to any of them
was recorded without the name of whoever made it.

## Privacy

Nothing in the plant module reaches a resident. A council's own grader working on
a council road involves no customer record at any point, which is why the
commissioning notice address is classified as the council's own inbox and the
charge-out register is classified as a **staff** record: the person named in it
is the operator, and a resident erasure must not touch the working behind a
posted journal.

Job costing does reach a resident, in exactly one place: a private works job
names the customer the work is being recovered from. `property.job` and
`property.job_recovery` are both in the erasure plan, and the suites assert that
no table in either module is left unclassified, which is a hard block on every
erasure in the council until somebody has decided about it.

## How this was proved

Two new suites, and the release gate is green.

* `db/jobcostingtest.js`, **137 checks** across 14 sections. The restriction
  that refuses a wrong activity code, the hierarchy and the two wrong ways round,
  "no budget" flagged grey, the roll-up over a subtree, a journal coded to a job
  and an unknown job refused, a purchase order committing at approval and warning
  the approver, a copy that carries no costs, an archive that refuses while money
  is committed, every private works blocker named at once, a second recovery that
  finds nothing left, a reallocation that cannot raise the approved total, a claim
  capped at its line's headroom, one claim per period, a submitted claim that
  cannot be edited, the three separated duties, the module switch, and the
  erasure classification.
* `db/planttest.js`, **166 checks** across 17 sections. Rates that supersede
  rather than overwrite, a maintenance job created with the machine, hired plant
  refused an asset, a meter that may not fall quietly, the forecast's third
  answer, the tools audit that needs a name on it, a timesheet costed across jobs
  and machines, two journals with two sources, the labour guard, the rejected
  timesheet, a charge-out refused where there is no rate, a cancellation that
  reverses rather than deletes, the tax credit valued at the rate of the day with
  everything it could not value named, decommissioning that really stops the
  charge-outs, the disposal hand-off as a state, the two separated duties, the
  module switch following job costing off, and the erasure classification.

The release gate runs **100 suites** and all of them pass.

## What is next

Four of the six absent modules remain: inventory management, contract management
beyond the register, and the cemetery, leases and licences, and legal matters
registers. Inventory is next, because stores issues are the one element of a
works cost that still has to be entered as a supplier bill.

## Pool vehicles booked from a workstation (WP10.22)

Migration 0433. Screens: My Workspace, Pool Vehicles; Plant and Fleet, Fleet Performance. Test: `db/selfservicetest.js` section 13.

- **Which vehicles.** On a vehicle's plant record, the fleet officer ticks "A pool vehicle that staff can book from My Workspace".
- **Booking.** Any member of staff chooses when they need a vehicle, from and until (up to fourteen days), and sees the pool vehicles free for that time. They book one with what it is for and where to. Two bookings of one vehicle can never overlap: the database refuses it, not only the screen, and the person is told the vehicle is already booked for some of that time.
- **Collecting and returning.** The odometer is recorded when the vehicle is collected and when it is returned; a return reading below the collection reading is refused. The kilometres are worked out, and the return reading goes onto the vehicle's meter like any other reading. A booking not yet collected can be cancelled by the person who made it.
- **The fleet officer** sees every booking, with who made it, under Fleet Performance.

# Budget preparation, forecasting and the long term financial plan (M18)

Migration 0396, seed 0174. Test: `db/budgettest.js`. Screens: Financials, General Ledger, then Budget Preparation, My Budget and Long Term Financial Plan.

## Who may do what

The budget has its own permission, `budget`, which follows Finance unless a role sets it.

| Permission | What it allows |
| --- | --- |
| `budget.view`, `budget.edit` | Read and prepare budget lines. An officer who does not also hold `finance.edit` or `budget.approve` sees and prepares only the lines of the cost centres they are responsible for, and those under them. |
| `finance.edit` | Build versions, run the salary model and the allocations, and build the plan. |
| `budget.approve` | Approve or return submissions, lock and unlock a round, push a budget into the ledger, set who is responsible for each cost centre, and record the council's acceptance of the plan. |

## The cost centre hierarchy

Each cost centre can sit under another, at one of three levels: directorate, service area or cost centre. Each can have a responsible officer, chosen from the staff. Being responsible for a directorate covers every cost centre under it.

## Versions

A financial year's budget is held as versions:

- draft;
- adopted;
- mid-year review;
- revised;
- forecast.

A version can start empty, as a copy of another version, or from a year's actuals. It can be inflated by a percentage on the way. That is how next year's budget is rebuilt from this year's, with every line's workings kept.

Finance can lock a version so nothing in it changes, and unlock it again. This is how a budget round or a forecast round is closed.

## Lines and their workings

Each line has:

- an account;
- optionally a cost centre and a job;
- a description;
- an annual amount;
- a phasing profile.

A zero-based line is built from its workings, each a description, a quantity and a rate. The line's amount is their total, and the workings are kept with the line. An incremental line simply takes an amount.

## Phasing

A phasing profile spreads a line across the twelve months. Supplied profiles:

- even;
- heavier in summer;
- heavier in winter;
- rates instalments (August, November, February, May);
- all in July.

A council can add its own. The cents left over land in June.

## Preparing, submitting and approving

A responsible officer prepares the lines for their cost centres and submits them. Once submitted, they cannot be changed. Finance approves them, or returns them with a reason; returned lines can be changed and submitted again.

## Into the ledger and job costing

Finance pushes a budget version into the ledger budget. Each account gets its annual figure and its twelve monthly figures. Lines with a job set that job's budget for the year.

- **The adopted budget** sets both the original and the current figure.
- **A revision or mid-year review** changes the current figure and keeps the original.
- **A forecast** is compared with the budget. It is never pushed into the ledger budget.

## Overheads and plant in the budget

The council's allocation groups (overheads, public works overhead, plant) are applied to a version's figures in the same way the cost allocation run applies them to actuals: the pool from the source accounts, shared by percentage or by driver, and credited back to the recovery account or the sources. A preview shows the result before anything is written, and applying again replaces the earlier allocation lines.

## The salary model

The year's employee costs are worked out position by position and month by month from the establishment and the people in it:

- the person's salary, or the award rate for the position's grade and step;
- the step increment from the person's anniversary;
- the general increase from the month it applies;
- the position's FTE and any allowances;
- on-costs: super, leave loading, workers compensation and payroll tax.

A version can hold structure changes: a new position from a month, a position removed from a month, or a change of grade, step, FTE, allowances or cost centre. Written into the version, the model becomes salary and on-cost lines by cost centre, replacing any it wrote before. The rates are placeholders to confirm.

## Sensitivity

For any version, the operating result if income and costs each move by set percentages, as a grid.

## My Budget

For each cost centre and account an officer answers for:

- the budget;
- the actual from the ledger;
- what is committed on open purchase orders;
- the latest forecast;
- what is left after the actual and the commitments.

Choosing a line shows the ledger transactions behind it. Officers see only their own cost centres; Finance sees all.

An open commitment counts against the cost centre of the order line it was raised for, or of the job it was raised against.

The same figures are rolled up the hierarchy, so each cost centre, service area and directorate shows its net budget, actual, committed, forecast and what is left, with its responsible officer.

The officer's jobs are listed as rows of their own: each job in their cost centres, with the work orders and activities under it, its budget for the year, what has been spent, what is committed and what is left.

## The long term financial plan

A plan runs four to ten years from a budget version and holds up to ten scenarios. Year one is the budget. Each later year is the year before, moved by the inflator that applies to the account in that scenario and year, in this order:

1. an assumption for that account (for that year, or every year);
2. an assumption for its account type;
3. the global assumption for the driver the account follows: rates income follows the rate increase, employee costs follow wages;
4. the global CPI.

A global growth assumption, where there is one, is added on top.

Each scenario shows every account year by year, with income, expense, operating result and capital. All the scenarios' operating results can be compared side by side.

The plan's year one is reconciled to the ledger budget, account by account. The council's acceptance is recorded with its resolution and date, and an accepted plan's assumptions no longer change. A plan can be copied onto a new base budget, with all its scenarios and assumptions, to rebuild it for the next year.

## History

Every change to versions, lines, workings, submissions, structure changes, plans, scenarios and assumptions is in the audit trail. Each version and plan shows its own history: what changed, from what to what, by whom and when.

## The plan fed from the registers (WP15.18 to WP15.21)

Migration 0411. On the plan, **From the registers** shows, for each year of the plan, what the registers already know:

- **depreciation** of the assets in service, straight line on each until it is fully depreciated, against the depreciation expense account;
- **capital works** from the works program, in the financial year each work is planned for, against the capital work in progress account;
- **loan interest** from each loan's repayment schedule, against the loan's interest account, with the **principal** repaid shown for the cash position;
- **lease and licence income** from the charges on the leases in force, for the part of each year the lease runs;
- **grant income**, each grant spread evenly over its term, against its income account.

**Put them into this scenario** sets those figures for those accounts and years; the years after a figure grow from it under the scenario's inflators. Applying them again refreshes them.

An officer can type their own figure for any account and year. **A typed figure is never overwritten by the registers**; clearing it lets the plan inflate that year again. The projection shows which figures came from a register and which were typed.

Depreciation on new works, lease rent reviews and loans not yet drawn are not anticipated; type them in where they matter.

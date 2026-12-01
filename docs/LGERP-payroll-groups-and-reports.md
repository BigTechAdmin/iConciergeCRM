# Payroll: pay groups, employee details, files and reports (M11, first part)

Migrations 0384, 0385 and 0387. Tests: `db/payrollreportstest.js`, `db/payrollfinaltest.js` and `db/payrolladjtest.js`. Screens: Payroll, with the tabs Pay groups and employee details, Super, history and final pay, Back pay, corrections and accruals, Bank files and payslips, Payroll reports, and Elected members. The external payroll interface has its own document.

## Pay groups

A pay group is a set of employees paid together on one frequency. Three groups are set up to start with: inside staff (fortnightly), outside staff (fortnightly) and elected members (monthly). A council can add its own.

Each employee belongs to one group. A pay run is created for one group and pays only that group's employees. A run created without a group pays everyone, as before.

## The employee record

The employee record now holds what the statutory and workforce reports need:

- gender;
- date of birth;
- the date they started in local government;
- employment type: full time, part time, casual, fixed term or trainee;
- work location;
- the cost centre and job their wages are costed to;
- whether they are key management personnel.

**Incomplete records.** A list shows every active employee whose payroll record is still missing something: pay group, bank account, tax scale, employment type, cost centre, work location, start date, or an annual salary for a salaried officer.

A council can switch on **Do not approve a run with an incomplete payroll record**. A run with anybody incomplete then cannot be approved, and the message names them.

## Wages costed where people work

When a pay run is approved, gross wages and employer super post to each employee's cost centre and job. An employee with neither set posts to the plain accounts as before. Each payslip records the cost centre and job its wages went to.

## Bank files and payslips

**Bank file.** An approved run has a CSV bank file beside the ABA file: payment date, employee, account name, BSB, account number, net pay and reference. Banks that need their own column layout are a proposal, bank by bank.

**Payslips by email.** Payslips can be emailed to every employee with an email address. The time each was sent is recorded, and the employees without an address are listed.

## Elected members and FBT

**Elected members.** Fees and allowances paid to the mayor, deputy mayor and councillors are recorded by payment type: meeting fee, annual allowance, ICT allowance, travel, childcare, other reimbursement and superannuation. They are reported by member, by type and by role.

**FBT.** The reportable fringe benefit and taxable value are recorded per employee for each FBT year.

## Reports

All payroll reports read approved or paid runs only, by the run's period end.

- **Employee trial balance.** Gross, PAYG, other deductions, super and net for each employee, with totals.
- **Wages for the LGIS declaration.** Ordinary wages, overtime, penalty rates, allowances and paid leave, with employer super shown separately.
- **Payroll to ledger reconciliation.** Each run's gross, net and super against the journal it posted.
- **Deductions, allowances and novated leases.** By employee for the period.
- **Workforce profile.** FTE by gender, part-time and casual headcount by gender, and age range by employment type, as at a date.
- **Employee listing.** Employees new, existing or terminated in a period, with salary, local government start date and leave balances.
- **Leave taken.** Annual and long service leave taken by employee.
- **Key management personnel.** Salary, allowances, super, FBT, long service leave balance and value, and hourly rate.
- **Pay cycle comparison.** Two runs compared employee by employee.
- **Overtime by organisational unit.**
- **Employee bank details.** Needs `payroll.bank_details`.

## Employment history

Every change to an employee's position, salary, pay basis, employment type or status is kept: what it was, what it became, who changed it and when. It is shown on the Super, history and final pay tab.

## Leave types

Four leave types are added:

- jury duty;
- paid family and domestic violence leave, ten days a year;
- time off in lieu;
- rostered days off.

Accruing time off in lieu and rostered days off from hours worked is not built yet.

## Superannuation

**The employee's fund.** Each employee can hold their fund's name, ABN, USI and their member number. A fund ABN must be eleven digits.

**An extra employer contribution.** An employee can have an employer contribution above the guarantee, up to 20 per cent. It is paid on ordinary time earnings, not overtime.

**The maximum contribution base.** The guarantee is not payable on earnings above the quarterly maximum contribution base. The base is a payroll setting, $65,070 a quarter for 2025-26, and needs updating each July. A run counts what has already been paid in the quarter.

**Elected members.** Where the council has resolved to pay super to elected members, switch on **Super paid to elected members**. Recording a meeting fee or annual allowance then also records the super on it at the guarantee rate. Travel, childcare and other reimbursements attract none.

**The SuperStream file.** An approved run has a SuperStream contribution file. It holds, for each member:

- employer ABN;
- payroll number, name, date of birth and gender;
- fund ABN, USI and member number;
- the period;
- the guarantee amount and salary sacrifice.

A run with an employee who has no fund USI or member number names them and does not produce the file. The column layout is a proposal to confirm with the council's clearing house.

**Remittances.** For union fees, child support and the social club, an approved run has a remittance file listing each employee, their reference and the amount, with a total.

The SuperStream and remittance files need `payroll.approve`.

## Final pay

A payroll officer with `payroll.approve` can calculate an employee's final pay. They give the reason employment is ending, the last day, and optionally the hours in the final period, weeks of pay in lieu of notice and an hourly rate. Without an hourly rate, it is worked out from the annual salary over 38 hours a week.

The calculation includes:

- the final period's ordinary pay;
- annual leave, with 17.5 per cent loading;
- time off in lieu;
- long service leave, when it is payable;
- pay in lieu of notice;
- redundancy.

**Long service leave** is paid after ten years, after five years unless the employee resigned or was dismissed, and after one year on death or invalidity.

**Redundancy** follows the National Employment Standards scale by years of service, unless another number of weeks is given. The part up to the tax-free limit for a genuine redundancy is shown separately from the rest. The limit uses the ATO base and per-year amounts, 2025-26 figures unless others are given.

**Tax.** Each line shows how it is taxed. Pay in lieu of notice and redundancy above the limit are the employment termination payment. Unused leave on redundancy or invalidity is taxed as lump sum A.

The loading, the long service leave rule and the redundancy scale are defaults to confirm against the council's award and enterprise agreement. Every calculation is kept.

## Back pay

A backdated pay increase is worked out from the approved payslips since the date it took effect. Give the employee, the date and the increase as a percentage. The increase applies to ordinary earnings: salary, hours, overtime, penalties and paid leave, not allowances.

**Work it out** shows each run and the back pay on it. **Hold for next run** needs `payroll.approve`. The amount is then paid as its own line in the next pay run that includes the employee, and marked paid in that run when it is approved. The same back pay cannot be held twice. Held back pay can be cancelled until it is paid.

Back pay is taxed with the pay it is paid in. Using the ATO's back payment method instead is a proposal to confirm.

## Moving wages to the right cost centre

When an employee's wages were costed to the wrong cost centre or job, choose the employee, the span of pay runs and where the wages belong. The payslips in the span not already costed there are listed with their gross and super.

Posting needs `payroll.approve` and a reason. One journal moves gross (5300) and employer super (5310) out of where each payslip was costed and into the right place, and the payslips are updated. A payslip already moved is not moved again.

## Month-end wages accrual

At month end, the wages earned since each pay group's last approved run are accrued. The amount is that run's gross and super per day, times the days from its period end to the month end.

Posting needs `payroll.approve`. It posts:

- Dr 5300 Employee Costs and Dr 5310 Superannuation;
- Cr 2530 Accrued Wages;

dated the month end, with the reversing journal on the first of the next month. A month cannot be accrued twice.

Corrections and accruals are listed with who posted them.

## Costing by award and classification

A report of payslips, employees, hours, gross, super and total cost by award, grade and step, for a period. The classification is the employee's current position.

## The yearly ATO update

Each year's PAYG coefficients (ATO Schedule 1) are loaded from a CSV with the columns Scale, Bracket, Earnings less than, A and B, and the date they apply from, usually 1 July. Loading needs `payroll.approve`.

- Scale 2 must be in the file, and each bracket must start above the one before.
- Tables already loaded for the date are only replaced when **Replace** is ticked.
- A new super guarantee rate can be given with them. The award rules are kept as a dated set, so the set in force is carried forward to the new date with the new rate.

The quarterly maximum contribution base is updated in the payroll settings.

## Leave in My Workspace

Staff request leave in My Workspace, under My Forms and Leave. They see their balances, choose the leave type, dates and hours, and give a reason.

- The request is always for the person signed in, and always goes in as submitted, whatever the screen sends.
- Approving it moves the balance, and the pay run pays it, as for any leave request.
- Staff can withdraw a request until it is decided. Approved leave is cancelled by their manager or the payroll team, which puts the hours back.

## Not yet built in M11

- STP transmission to the ATO.
- More than one award or agreement per employee.
- Long service leave accrual under the award, and recognised prior service.
- Accruing time off in lieu and rostered days off from hours.
- Higher duties rates by date, and a pay run started automatically when timesheets are approved.
- A read-only management level of payroll access.

These remain on the coverage register.

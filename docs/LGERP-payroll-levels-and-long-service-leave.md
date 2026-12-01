# Payroll management level and long service leave (WP08.07, WP08.11)

Migrations 0405 and 0406. Tests: `db/payrollreportstest.js` section 6, `db/establishmenttest.js` section 4b. Screens: Users & Roles; People, Leave.

## A read-only payroll management level

The payroll security levels are:

| Level | What it can do |
| --- | --- |
| Employee | Self-service: their own payslips, leave and timesheets only |
| HR | Employee records (people.edit) |
| Payroll | Approve and pay runs, the bank file and bank details (payroll.approve) |
| **Payroll management (read only)** | See the pay runs, the payroll reports and the wages postings in the ledger; change nothing |

The management role is seeded as **Payroll management (read only)** and assigned on the Users screen. It holds no payroll.approve, so it never reaches the bank file or the bank details report.

## Long service leave, calculated

Long service leave is now calculated from service under the scheme the council works to, set under People, Leave:

- **the entitlement** (weeks) after **the qualifying service** (years), and the same rate for every year after;
- **pro rata on termination** after a shorter period, except for the reasons the scheme excludes (misconduct, by default);
- **the weekly hours** used when an employee has none recorded.

The scheme is seeded as **13 weeks after 10 years**, with pro rata payment on termination after **7 years**, the WA local government arrangement as we understand it. **The figures are for the council to confirm** against the regulations and its own agreements.

For each employee:

- **Service** counts from their start date, plus **service recognised from another council**, recorded with the council's name. Local government service is portable in WA.
- **Their position** shows the years of service, the weeks and hours accrued, whether it has vested, what has been taken, the balance, and what would be paid on termination.
- **Recognising entitlements** brings every vested employee's long service leave balance up to what their service gives them, as an accrual movement with the years of service in the note. Running it again moves nothing.
- **The liability report** lists every employee with the hours accrued, vested or not, with totals for each.
- **On termination**, with the reason given, the leave owed is paid out in full (vested) or pro rata (past the pro rata period), as a paid on termination movement. An excluded reason, or service short of the pro rata period, pays nothing and says why. It is paid out once.

Reading the scheme and positions needs people.view. Changing the scheme, recognising entitlements and paying out need payroll.approve. Recording prior service needs people.edit.

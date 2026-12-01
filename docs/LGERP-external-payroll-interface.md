# The external payroll interface (M11, WF-A)

Migration 0386. Test: `db/externalpayrolltest.js`. Screens: Payroll, External payroll tab; the payroll settings on the Super, history and final pay tab; My Workspace, payslips.

This is for a council whose pay is calculated in another system, Civica Authority for example. LGERP keeps the timesheets and leave, interprets them against the award and sends the hours across.

## The switch (WF-A1)

In the payroll settings, **Pay is calculated by an external payroll** switches LGERP's own pay calculation off. With it on:

- pay runs cannot be created, so there is no PAYG, deduction, super, bank file, journal or payslip from LGERP;
- the Pay runs, Standing deductions and Bank files tabs are hidden;
- the External payroll tab is where the period is sent.

The settings also name the external system and the address of its payslip portal.

## The pay code map (WF-A2)

Each interpreted bucket maps to a pay code in the external system:

- ORD, ordinary hours;
- OT15 and OT20, overtime at time and a half and at double time (weekday and Saturday);
- SAT and SUN, weekend penalty hours for staff rostered on weekends;
- PH, public holiday hours;
- LV_ and the leave type code for each kind of leave, LV_ANNUAL for example.

A starting map is supplied and is a proposal; the codes need replacing with the council's own.

A mapping takes effect from a date. Saving a new one closes the old one the day before, and both are kept, with who set each. A new mapping cannot start before the one in force. Every change is audited. An export always uses the mapping in force for the date of each line.

## Sending a period (WF-A3)

Choose a pay group and a period. **Preview** shows every line: employee number, bucket, pay code, date and hours. Only approved timesheets and approved leave are included.

A bucket with no pay code is named, and the period cannot be sent until it is mapped.

**Send** needs `payroll.approve`. One file is made per pay group per period. Its columns are employee number, pay code, date, hours, cost centre and a line key. The layout is a proposal to confirm against the receiving system's import.

**Sending again.** A period already sent can be sent again only with a reason. The new export supersedes the earlier one.

## The log (WF-A4)

Every export is logged with:

- who sent it and when;
- the pay group and period;
- whether it was a first send, a re-run or a resend, with the reason for a re-run;
- the number of lines, employees and hours;
- a SHA-256 hash of the file, so the file sent can be proved.

**Reconcile** shows lines and hours sent, accepted, rejected, resent and still awaiting a result.

## Rejections and resending (WF-A5)

The external system's result is loaded against the export, as a CSV of line number and reason. Lines not in the file are refused. Lines not rejected are marked accepted. Choosing **All accepted** marks the whole file accepted.

Once the cause is corrected, **Resend rejected lines** sends only those lines, using the employee's current number and cost centre and the pay code map now in force. Each line is resent once. A second resend with nothing waiting is refused, so nothing is sent twice.

## Employees from the payroll (WF-A6)

An employee file from the payroll (employee number, pay group, ordinary weekly hours and base rate) updates each employee. The import lists the exceptions:

- employee numbers not in LGERP;
- pay groups that do not exist;
- hours or rates that are not numbers;
- active LGERP employees missing from the file.

The file is loaded by hand from the screen. A scheduled pick-up is not built.

## Leave balances from the payroll (WF-A7)

Each leave type is kept either in LGERP or in the external payroll, chosen on the External payroll tab.

A leave balance file (employee number, leave type and balance hours), with the date the balances are as at, updates the balances for the types the external payroll keeps. A balance for a type LGERP keeps is not overwritten and is listed as an exception. The balances then show wherever leave balances already show to staff and approvers.

Every employee and leave balance import is logged with rows read, rows applied and exceptions.

## Payslips (WF-A8)

With the external payroll on, My Workspace payslips sends staff to the external system's payslip portal instead of listing LGERP payslips. Without a portal address, it tells them to ask the payroll team.

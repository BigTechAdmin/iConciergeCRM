# LGERP, retiring the spreadsheets

Requirements list v0.1, Release 1, module M03, WP18.15. A plan for the council to adopt and adjust at implementation.

Most councils run part of their work in spreadsheets beside their corporate system: a register nobody else could build, a calculation the system could not do, a list someone started years ago. Each one is a copy of the council's data with no audit trail, no access control and one person who understands it. The aim is to retire every one at go-live (day zero), and to give the few that cannot go on day zero a dated transition and an owner.

## How a spreadsheet is retired

1. **List it.** In the implementation workshops, each team lists the spreadsheets it uses, who owns each, and what it is for.
2. **Map it.** Each is matched to the LGERP screen that replaces it (the table below is the usual starting point).
3. **Load it.** Its live contents are loaded with the migration wizard, or keyed where there are only a few rows, and checked against the spreadsheet by its owner.
4. **Run in parallel only if needed.** Where the owner wants it, one cycle (a fortnight's pay run, a month's receipting) is run in both and compared.
5. **Freeze it.** On the agreed day the file is made read-only, renamed with "RETIRED" and the date, and kept as a record under the council's disposal authority. Nobody updates it again.
6. **Record it.** The register of retired spreadsheets (owner, replacement, date retired) is part of the go-live sign-off.

## Usually retired at go-live

| Spreadsheet | Replaced by |
| --- | --- |
| Rates modelling and levy calculations | Rates, Modelling and the levy run |
| Arrears and debt recovery lists | Rates arrears, collections and the drill-down from the arrears figure |
| Debtor ageing | Accounts Receivable, aged debtors |
| Creditor payment runs and remittances | Accounts Payable, payment runs |
| Bank reconciliation workings | Financials, Bank Reconciliation |
| Budget and quarterly budget review workings | Financials, budgets and the quarterly budget review statement |
| Investment register | Financials, Investment Register |
| Loan and borrowing schedules | Financials, Loans and Borrowings |
| Grants register | Financials, Grants Register |
| Restricted reserves | Financials, Restricted Reserves |
| Asset register, depreciation and revaluation workings | Assets |
| Job and project cost tracking | Job Costing |
| Plant register, hire rates and fuel | Plant and Fleet |
| Store stocktake sheets | Stores and Inventory |
| Contracts register and retention tracking | Contract Management |
| Timesheets and leave balances | People and Payroll, My Workspace |
| Developer contributions register | Contributions |
| Planning and rating certificate log | Properties, Certificates |
| Permit, parking permit and approvals registers | Permits and Approvals, Parking Permits |
| Infringement and orders registers | Infringements, Orders and Notices |
| Companion animal and pound records | Companion Animals |
| Food premises inspection schedule | Food and Health Inspections |
| Pool barrier and fire safety registers | Pool and Fire Safety |
| Leases, licences and other statutory registers | Registers |
| Venue and sportsground bookings calendar | Venues and Fields |
| Waste booking lists | Waste Bookings |
| Councillor request tracking | Councillor Requests |
| Delegations register | People and Payroll, Approvals, delegations |
| Information breach register | Privacy and Erasure, Information Breaches |
| Reports pulled together by hand from several systems | Reports, the query builder, the drill-down figures and the reporting schema for Power BI |

## Not retired at go-live

| Spreadsheet | Why | Transition |
| --- | --- | --- |
| **Long Term Financial Plan** | LGERP does not yet have a native long term financial planning module | Kept in the council's existing model, fed from LGERP's actuals and budgets (the reporting schema, or a CSV from the drill-down), until the native LTFP is delivered. Owner: the Chief Financial Officer. Date: agreed in the implementation plan |
| Any spreadsheet a team lists that has no LGERP screen | Found in the workshops | Each gets an owner, a reason and a date. Most become a register in Registers, a list in Reports, or a form in the forms builder |

## Where it lives

| | |
| --- | --- |
| Loading the data | The migration wizard (Administration, Setup), `MIGRATION.md` |
| The checks | The drill-down from each summary figure, so an owner can compare totals with their spreadsheet row for row |

# GL Setup, Tracking Categories and Consistent Budgets: user manual

Build 52 reorganises Financials into folders, makes every budget screen work from the one Budget Preparation budget, sets the financial year to 1 July to 30 June, codes payroll to the four-part account number and adds tracking categories: tags such as fund, grant, asset or ward that sit beside the account number on every ledger line. It also lines up buttons across the application and lets every long drop-down search as you type.

## Getting there

- **Budgeting**: Financials, Budgeting. Budget Preparation, Budget vs Actual, My Budgets, Quarterly Review (QBRS) and the Long Term Financial Plan.
- **GL Setup**: Financials, GL Setup. Chart of Accounts, Cost Centres, Projects and Sub Projects, Fiscal Periods, Finance Controls, Account Number Parts, Tracking Categories and Funds.
- **Financial Statements**: Financials, Financial Statements. The financial statements, annual statements and schedules, trial balance, BAS and GST, TPAR, FBT, by function and the statutory reports.
- **General Ledger**: Financials, General Ledger keeps the everyday ledger screens: journals, GL Enquiry, bank and the rest.
- **Payroll costing**: Payroll, an employee, the Wage costing section.

## Everyday tasks

### Checking budget against actual

1. Open Financials, Budgeting, Budget vs Actual.
2. Choose the financial year and, if there is more than one, the budget version. The adopted version is chosen for you.
3. Choose the period to report to. The columns are the year's own General Ledger periods.
4. Tick the parts of the account number to report at (the same parts Budget Preparation uses). Rows, subtotals and totals follow what is ticked.
5. Each row shows the annual budget, budget to date, actual, committed (open orders), the variance and what is left. A positive variance is favourable and is shown in green; an unfavourable one in red.

### My Budgets

1. Open Financials, Budgeting, My Budgets.
2. It is the same view as Budget vs Actual, for the cost centres you are responsible for. An officer who is responsible for none, and who may see every line, sees every line.
3. Select a row to see the transactions behind its actual.

### The quarterly review

Financials, Budgeting, Quarterly Review (QBRS) lists every review round opened in Budget Preparation, with its status. Open one to go to Budget Preparation, Quarterly reviews, where variations are added and submitted, and where the Quarterly Budget Review Statement is printed.

### Entering a line with tracking tags

1. In a journal, requisition, purchase order, bill or invoice, enter the account number as usual.
2. The tags that account asks for appear beside it. A required tag is marked and must be chosen; an optional tag can be left blank; a hidden tag is not shown.
3. A tag with a default is filled in for you and can be changed.
4. Only values that are switched on and valid on the line's date are offered.
5. A bill line matched to an order line, and an order made from a requisition, take the tags of the line they came from.

### Finding ledger lines by tag

1. Open Financials, General Ledger, GL Enquiry and go to Search the ledger by tracking tag.
2. Add one or more tags, for example Grant R2R and Work type Renewal.
3. Under Lines carrying, choose All of them (AND) or Any of them (OR), and the dates.
4. A parent value finds the lines of every value under it, and the totals show the parent rolled up.
5. Download CSV gives one column for each category.

### Coding an employee's wages

1. Open the employee in Payroll and go to Wage costing.
2. Enter the four-part account number for their wages. Project and sub project are optional.
3. To spread wages, use Split across account numbers, each with its account number and percentage. The splits must add up to 100%.
4. Add tracking tags to the employee, or to each split.
5. When the pay run is approved, the wages, super and on-costs post to those account numbers and tags.

### Moving wages to another account number

In Payroll, use Move wages to the right account number. Enter the four-part account number they should have gone to; project and sub project are optional.

## Rules the system enforces

- A financial year runs from the council's financial year start (1 July unless changed) for twelve months, and has twelve periods, one per calendar month.
- A line on an account that requires a tracking category cannot be posted without it.
- A tag value that is switched off, or outside its valid dates, cannot be used.
- Lines tagged with a fund that balances by value (for example Developer contributions) must balance among themselves. For the council's ledger funds (general, water, sewer and domestic waste), the inter-fund lines are added automatically, as before.
- In a bill, invoice or pay run, untagged lines are tagged to match when only one fund value is used, so they balance.
- A used tag value is switched off rather than removed, so history keeps it.
- A split of wages adds up to exactly 100%.

## For administrators

- **Financial year**: GL Setup, Fiscal Periods. Set the month and day the financial year starts. Each year shows whether its dates and periods follow the setting. A year that does not follow the setting has a button: Rebuild the periods, or Correct the dates and periods when its start and end are wrong too. A year with closed periods keeps them closed.
- **Account Number Parts**: GL Setup, Account Number Parts. Name the four parts as the council calls them, for example Cost Centre, Account or Resource, Service, Sub Service. Every screen that takes an account number uses these names.
- **Tracking Categories**: GL Setup, Tracking Categories. Add or change categories and their values, roll values up into parents, give values valid dates, switch them off, and use Bring values in from the register to add values from the council's grants, assets, plant and wards.
- **Rules**: on the same screen, for each natural account, set each category to Hidden, Optional or Required, with a default value.
- **Fund balancing**: tick Each value balances within a journal (a fund) on a category whose values must each balance, such as FUND.

## Frequently asked questions

**Q: Where did the Budgets screen go?**
It changed the ledger budget directly, which meant a second budget that did not follow Budget Preparation. Budgets are now prepared only in Budget Preparation. Old links to Budgets open Budget Preparation.

**Q: Why did my periods change?**
The financial year had been dated 29 June to 28 June, so its periods ran from the 29th to the 28th. The year has been moved to 1 July to 30 June and its periods rebuilt as calendar months. Journals were moved to the period their date falls in.

**Q: Can our financial year start on a different date?**
Yes. Set the start under GL Setup, Fiscal Periods, then rebuild each year's periods.

**Q: What is the difference between a tracking category and the project part of the account number?**
The account number says where the money is accounted for. A tracking category adds another way to look at the same line, such as which grant paid for it or which ward it was spent in, without adding more account numbers.

**Q: Why will my journal not post?**
Its account requires a tag that is missing, or a tag used is switched off or outside its valid dates. The message names the line, the account and the tag.

**Q: Do bills for an order need the tags typed in again?**
No. A bill line matched to an order line takes the order line's tags.

**Q: Can I report on more than one tag at once?**
Yes. In Search the ledger by tracking tag, add the tags and choose All of them (AND) or Any of them (OR).

**Q: Does My Budgets show different figures from Budget vs Actual?**
No. It is the same view, limited to the cost centres you are responsible for.

**Q: The drop-down opened a search box. Why?**
Every drop-down with more than ten choices now lets you type to narrow the list. Use the arrow keys and Enter, or click a choice. Escape closes it without changing anything.

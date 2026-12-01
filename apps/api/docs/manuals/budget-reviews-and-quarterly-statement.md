# Budget Reviews and the Quarterly Budget Review Statement: user manual

Build 51 changes how budgets are prepared and reviewed. Budgets run across the council's own General Ledger periods, are worked on at the parts of the four-part account number the council uses, and are reviewed each quarter. Each cost centre's review goes up the council's own approval chain, and the Quarterly Budget Review Statement is produced in the Office of Local Government's layout. This manual also covers the other changes in this build: the left menu, the implementation guide, the default map, the grids, System Health and Backups.

## Getting there

- **Budgets**: Financials, General Ledger, Budget Preparation. The tabs are Worksheet, Lines, Quarterly reviews, Other variations, Budget report, Sensitivity, Salary model, Allocations, Responsibility, Budget settings and History.
- **Budget settings**: the Budget settings tab, for an officer who approves budgets.
- **Capital projects**: Financials, General Ledger, Projects and Sub Projects.
- **Implementation guide**: Administration, Set Up Your Council, Before you start.
- **Default map**: Administration, Integrations, Maps and GIS, or Administration, GIS Integration.
- **System Health and Backups**: Administration, System Health and Administration, Backups.

## Everyday tasks

### Starting the year's budget

1. Open Budget Preparation and choose the financial year.
2. If the year has no budget yet, the screen says so and offers three ways to start: from General Ledger, Budgets (the amounts already on the Budgets screen); from last year's actuals, with an uplift; or empty.
3. Choose one. The original budget is made as a version, and opens on the Worksheet.

### Working on the Worksheet

1. Open the Worksheet tab. Its columns are this year's General Ledger periods, named as the ledger names them, then the year.
2. Under Budget at, tick the parts of the account number to work at: Cost Centre, Natural Account, Project and Sub Project. Rows, subtotals and totals follow the parts that are ticked.
3. A part that is not ticked is added together. For example, with Cost Centre off, each row is a natural account across every cost centre.
4. A row that is one budget line has Edit. Change its periods and Save; the year is the total of the periods. A row that adds several lines together says so, and is changed with more parts ticked.
5. Amounts are a net cost, so income shows in brackets. The totals at the bottom are operating income, operating expenditure, net operating cost and capital expenditure.

### Opening a quarterly review

1. Open the Quarterly reviews tab and choose Open a review.
2. Choose Quarterly and the quarter (or Monthly and the period, or Annual), a name if you want one, and the date managers submit by.
3. Open the review. Managers can now add their variations to it.

### Adding a variation to a review

1. Open Quarterly reviews and choose the review.
2. Choose Add a variation, then the budget line (or give a new account number), the change (positive for more, negative for less), why the budget needs to change and, if you like, a comment for the council report.
3. Choose Add to the review. The variation waits in the review; it does not go to Approvals on its own.
4. A variation not yet submitted can be taken out with Take out.

### Submitting a cost centre's review for approval

1. Under Each cost centre's review, choose Submit for approval beside the cost centre.
2. The screen shows who it will go to, in order, and which step is the final approval.
3. To send it first to a particular person, choose them under Send first to. After that person, it carries on up the chain.
4. Add a comment for the approvers and choose Submit. Step 1 goes to Approvals.
5. Each approver approves or declines in Approvals. When the last step approves, every variation in the cost centre's review changes the budget. A declined review changes nothing, and can be submitted again.

### Recording the statement and the council's resolution

1. Choose Statement, resolution and status on the review.
2. Choose whether the Responsible Accounting Officer finds the position satisfactory or unsatisfactory. An unsatisfactory position needs the recommendations for remedial action.
3. Give who signed it and when, and leave the statement blank for the standard wording or write your own.
4. After the council meeting, give the resolution number and date, and set the status to Resolved by council.

### Printing the Quarterly Budget Review Statement

1. Choose Quarterly Budget Review Statement on the review. It opens ready to print, landscape on A4, in thousands of dollars.
2. It holds the Responsible Accounting Officer statement, the financial overview, the income and expenses statement for each fund and consolidated, the capital statement with capital works by project, cash and investments with the reserves, developer contributions, the key performance indicators, contracts, consultancy and legal expenses, the recommended variations and the variance analysis.
3. Print it, or choose Save as PDF in the print window, for the business paper.

### Setting up a capital project for the statement

1. Open Projects and Sub Projects and open the project.
2. Choose its capital category (new assets, asset renewal, work in progress or other) and what it is funded from.
3. Give a line on where it is up to. It shows beside the project in the capital works list of the statement.

## Rules the system enforces

- A budget is worked at the cost centre, the natural account or both; a sub project needs its project.
- A variation in a review is added only by someone responsible for the cost centre, and only while the review is open and the cost centre's review is not with its approvers.
- Nobody approves their own review: a step that would go to the person submitting is skipped, and the same person is not asked twice.
- The budget changes only when the last step of the chain approves.
- A review is marked resolved only with the council's resolution recorded.
- Each income and expense account is reported on one line of the statement, of its own kind (income or expense).

## For administrators

- **Budget settings** sets the parts of the account number the worksheet opens at, the approval chain for reviews (each step is the cost centre unit's manager, the next level up, the head of the directorate or division, the General Manager, a named position or a named person), whether a manager may nominate a person, and the Responsible Accounting Officer's name and title. A step taken out of the chain is switched off, so reviews already sent are unchanged.
- **Statement lines**: in Budget settings, each income and expense account shows the statement line its nature implies. Choose another line, or Not reported for a heading or a pool.
- **Left menu**: the second-level folders (for example General Ledger under Financials) are larger, on their own band with an accent bar, and the screens under them hang off a guide line.
- **Default map**: choose Google Maps or OpenStreetMap. Google Maps needs its key on GIS Integration; until a key is saved, the maps use OpenStreetMap and the screen says so.
- **Grids**: every grid has View, which shows every column of the record. The pager stays at the bottom of the page, with First, Previous, the page number, Next, Last and Rows per page, and the grid has one scrollbar each way. Edit and Delete appear where a screen offers them, to the roles that hold those permissions.
- **System Health**: Acknowledge a failing check with the reason, for 1 to 30 days; it shows red again if it recovers and fails afresh. Clear dead letters with the reason, or Retry them once the cause is fixed. Both need System configuration (admin.config).
- **Backups**: Delete takes a backup record off the list; the record is kept in the history with your reason, and the file can be deleted from the backup folder too. On a server running the containers, the screen explains how to clear the BACKUP_DIR warning step by step.
- **Implementation guide**: on Set Up Your Council, Before you start. Each step shows its own section. Ticks are kept on the computer they were made on.

## Frequently asked questions

**Q: Why are my budget columns named "Jun 2026" and not July?**
The columns are your General Ledger periods, named as the ledger names them. If your period 1 runs from 29 June to 28 July and is called Jun 2026, that is what the budget shows.

**Q: The Version list was empty. Where do I start?**
When a year has no budget, Budget Preparation offers three ways to start: from General Ledger, Budgets, from last year's actuals, or empty. Choose one to make the original budget.

**Q: Why can I not edit a row on the Worksheet?**
The row adds several budget lines together, because a part of the account number is switched off. Tick more parts under Budget at until the row is one line, or change it on the Lines tab.

**Q: Who approves our budget review?**
The chain in Budget settings. By default it goes to the manager of the cost centre's unit, then the head of the directorate, who approves last. Finance can add steps, take them out, or name a position or a person.

**Q: Can I send my review to someone in particular?**
Yes, when Budget settings allows it. Choose them under Send first to; after them it carries on up the chain.

**Q: When does the budget change?**
When the last step of the chain approves. Until then the variations wait in the review, and the statement shows them as recommended.

**Q: What do the columns of the statement mean?**
Original budget is the budget as adopted. Approved changes are variations approved in earlier reviews. Revised budget is the two together. Recommended changes are this review's variations for the council to resolve. Projected year end adds them, the variance compares it with the original, and actual to date is the posted ledger to the end of the quarter.

**Q: An account is on the wrong line of the statement.**
Open Budget settings and change its statement line under Where each account is reported.

**Q: How do I get System Health green before go-live?**
Fix what can be fixed. Acknowledge, with the reason, a check that is understood and cannot be fixed yet, and clear the dead letters that are understood (for example test emails sent before Microsoft 365 was connected).

**Q: How do I clear the BACKUP_DIR warning?**
Mount a folder from the server into the API container and set BACKUP_DIR to it, then recreate the API container. Administration, Backups lists each step with an example.

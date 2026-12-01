# Account Numbers, Budgets and Set Up Your Council: user manual

Build 50 brings three changes that work together. Every line coded to the ledger now carries a four-part account number. Budgets are prepared, watched and varied at that level, by the managers the Org Structure makes responsible. And Set Up Your Council loads every part of it, in the order the data hangs together, with an export, an import and an accept or rewind on every step.

## Getting there

- **Projects and Sub Projects**: Financials, General Ledger, Projects and Sub Projects.
- **Cost Centres**: Financials, General Ledger, Cost Centres.
- **Budgets**: Financials, General Ledger, Budget Preparation. The tabs along the top are Lines, Reviews and variations, Budget report, Sensitivity, Salary model, Allocations, Responsibility and History.
- **Set Up Your Council**: Administration, Set Up Your Council. The first entry on the left is Before you start.
- **Requisitions**: Procurement, Requisitions. The Organisational Unit and the approver are shown on the form.
- **Service Request Types**: Customer Service, Request Types. The Responsible Officer box is on each type.

## Everyday tasks

### Entering an account number

The account number is Cost Centre, Natural Account, Project and Sub Project, four digits each, for example 1100-5810-0101-0001.

1. Type the cost centre in the first box and the natural account in the second. Both are required.
2. Type a project and a sub project if the cost belongs to one. Left blank, each is 0000, which means none.
3. Each box offers the codes that exist. The names of the four parts show underneath, so a wrong code is seen as it is typed.
4. To paste a whole number, paste it into the first box and the four boxes fill.

The same four boxes are on requisition lines, purchase order lines, bills, journals, budget lines and budget variations. On a journal, a balance sheet line such as the bank may leave the cost centre blank.

### Adding a project and its sub projects

1. Open Projects and Sub Projects and choose New project.
2. Give the project a four digit code, a name and its kind: operating, capital works, grant funded or program.
3. Give its approved budget for its whole life, and its start and finish dates.
4. Save, then add each sub project: a stage, a package, an asset, an activity or a funding source.
5. The list shows what has been spent on each project and sub project, from the ledger, and what is committed on open orders.

### Preparing a budget

1. Open Budget Preparation, choose the year and choose New version.
2. To start from last year, choose it under Clone from and give an Uplift by percentage. Every line is copied with its four parts and its months, increased by that percentage.
3. Add or edit lines. Give the account number, the description and either an amount for the year with a phasing, or tick Enter each month and type the twelve months.
4. A manager or team leader sees and prepares the lines of the cost centres of their own unit and every unit under it. Finance sees every line.
5. Submit the lines of a cost centre when they are ready. Finance approves or returns them.

### Asking for a variation at a review

1. Open the budget version and choose Reviews and variations.
2. Choose Ask for a variation, then the line (or a new account number), the review (monthly, quarterly or annual), which month, quarter or year it is, the change (positive or negative) and why.
3. Send for approval. It goes to the manager of the Org Structure unit the cost centre belongs to. When that manager is the person asking, it goes to the next level up.
4. Nothing changes until it is approved in Approvals. Then the line changes by the variation, and its months are spread to the new total.

### Printing the budget for a council meeting

1. Open the budget version and choose Budget report.
2. The report groups every line by cost centre, then natural account, then project and sub project, with the twelve months, the year, the approved variations, the actual to date and what is committed. Each level has its subtotal.
3. Choose Print for the council meeting. The page prints, or saves as PDF, landscape on A4.

### Loading a council's data

1. Open Set Up Your Council. Read Before you start: it explains how every module is set up, moving from Civica Authority, and has a workbook for every group of steps.
2. Work down the steps on the left. They are grouped by what the data describes, and a step never comes before the data it needs. Each step shows its status on the right: Loaded, Check and accept, Loading, Needs a step first or Not loaded.
3. On each step, choose Export current to see what is already loaded, in the step's own layout. Correct it in Excel if you need to.
4. Choose Import your file and pick the file or the workbook. Map the columns, check the values, and check the file (nothing is written) or load it.
5. When the load finishes, read the results. Choose Accept this import to keep it, or Rewind, do not keep it to take away everything it added and put back what it changed.

### Loading the land and who owns it

The land comes in as three files, so each can be checked on its own:

1. Parcels and Titles: every parcel, its title, area and zoning.
2. Property and Parcel Links: which properties each parcel belongs to, where a parcel sits in more than one property or a property is several parcels.
3. Parcel Owners: who owns each parcel, by its parcel number or its title as it reads, and the customer. Property Ownership and Roles still loads ownership against the property.

## Rules the system enforces

- A cost centre code is four digits, from 0001 to 9999. 0000 is never a cost centre, a project or a sub project.
- The cost centre and the natural account are required on every account number. A sub project needs its project, and must be one of that project's.
- A sub project cannot be put on another project's line, on any ledger, order, bill or budget line.
- A cost centre code that was in letters was renumbered and keeps its old code as its legacy code. The old code is still understood where a cost centre is named.
- A requisition goes to the next level up whose delegation covers its total. A nominated approver whose delegation is less is passed over, and the requisitioner is told why.
- A requisition that nobody above the requisitioner can approve is refused when it is submitted, with the reason, and stays a draft.
- A manager or team leader prepares and varies only the budgets of their own unit and the units under it.
- A variation changes nothing until it is approved.
- An accepted import is part of the register and is no longer rewound from Set Up Your Council. A rewound import cannot then be accepted.
- A balance, a journal, an invoice or a password is never loaded from a file as one of a step's other columns.

## For administrators

- **Linking cost centres to the Org Structure**: Budget Preparation, Responsibility. Choose the unit for each cost centre. Its manager, and every manager above it, prepares and watches its budget, and variations go to them. Every unit with a cost centre number in the Org Structure already has its cost centre, linked.
- **Nominated approvers**: purchases now take a nominated approver, as the requisition form offers. Administration, Approval Paths still controls it.
- **Completeness of the migration files**: every step offers every other column of its table after its own columns, including links to other records by that record's own code or number. A column a later build adds is offered on its step without anyone listing it.
- **The structure of the account number**: see the recommendation in the questions below.

## Frequently asked questions

**Q: Why four digits for every part?**
A: So every account number is the same length and reads the same way in every report and export: 9999-9999-9999-9999.

**Q: What happened to our cost centres that had letters?**
A: Each was given a number and keeps its old code as its legacy code, shown beside it. Anything that names the old code still finds it.

**Q: Do I have to give a project?**
A: No. Leave the project and sub project blank and they are 0000, which means none.

**Q: Is the four-part account number old-fashioned?**
A: The four parts suit data entry and are what most councils already know. What makes it modern is keeping the account number short and putting the reporting on the parts themselves: the cost centre rolls up through the Org Structure, the natural account through the chart's own hierarchy and statutory mapping, and the project carries its kind, its approved budget, its job and its place in the infrastructure program. We recommend keeping four parts.

**Q: How should a large infrastructure project be costed?**
A: Give it one project and split it into sub projects by stage or package (design, approvals, construction, handover), or by asset where it builds several. Its whole-of-life budget sits on the project and the sub projects, while each year's budget sits in the budget versions. Link it to its job and its entry in the infrastructure program so its cost is capitalised to the right asset.

**Q: Who approves a budget variation?**
A: The manager of the Org Structure unit the cost centre belongs to, or the next level up when that manager is the person asking.

**Q: Can I clone last year's budget?**
A: Yes. Choose New version, choose last year's under Clone from and give an Uplift by percentage.

**Q: What does Rewind, do not keep it do?**
A: It takes away every record the import added and puts back what it changed, so nothing from that file is kept.

**Q: Why can I not rewind an import I accepted?**
A: Accepting it made it part of the register. Correct the records directly, or load a corrected file over them.

**Q: Where are the workbooks for every dataset?**
A: In Before you start on Set Up Your Council: one per group of steps, and one with every dataset.

**Q: Why did my requisition go past the person I nominated?**
A: Their delegation is less than the requisition's total, so it went to the next level up whose delegation covers it. The form says so before you submit.

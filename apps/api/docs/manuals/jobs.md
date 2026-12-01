# Job Costing: user manual

Job Costing is the council's works programme and costing ledger. It holds jobs, the work orders under them and the activities under those, sets a budget for each, and shows what the general ledger says each one has actually cost and what is still committed on purchase orders. It also handles private works (work done for someone else and recovered with a margin) and agency work claimed from a state agency against an approved schedule of rates. Works managers, works officers, project accountants and the officers who prepare agency claims use it.

## Getting there

Open **Job Costing** in the left-hand menu. The entries are:

- **Dashboard**
- **Jobs & Work Orders**
- **Budget Position**
- **Private Works**
- **Agency Schedules**
- **Agency Claims**
- **Codes & Job Types**
- **Archive & Cleanse**
- **Job Costing Settings**

## Everyday tasks

### Read the dashboard and drill into a figure

1. Open **Job Costing**, **Dashboard**. Tiles show **Jobs**, **Open**, **Spent** for the current year (from the general ledger), **Committed and not yet spent**, **At or over budget**, **Private works jobs** and **Approved agency schedules**.
2. The **Jobs at or over budget** card lists jobs near or over budget with their Budget, Actual, Committed, Used and Flag. The **Private works not yet recovered** card lists Cost, Recovered and Outstanding.
3. Select the **Spent** tile or **Committed and not yet spent** to open the ledger lines or commitments behind the figure. Set **From** and **To** dates, select **Download every row (CSV)**, or **Open where these are worked on**.
4. These figures are also listed in **Reports** under **Figures and the transactions behind them** as "Costs charged to jobs this financial year", "Costs charged to jobs, any year" and "Committed to jobs and not yet spent".

### Create a job, work order or activity

1. Go to **Jobs & Work Orders** and select **New job**.
2. Choose the **Level**: Job, Work order or Activity. A work order sits under a job (**Part of which job**), and an activity sits under a work order (**Part of which work order**).
3. Enter the **Name**, **The council's own code** (for example "MR7601") and **Description**.
4. Choose a **Job type**. A new job takes its coding and margin from the type.
5. Set the **Status**, **Expense account**, **Cost centre**, **Activity code**, **Element code**, **Started** and **Target** dates and any **Notes**.
6. For work done for someone else, tick **This is private works, recovered from a customer with a margin on the cost**, choose the customer and set the **Margin** and **Income account the recovery credits**.
7. Select **Save**.

### Find a job and see what it has cost

1. In **Jobs & Work Orders**, type in **Search** (job number, name, code or description). You can filter by **Level**, **Status** and type, and tick **Include archived**.
2. Select a job to open it. You will see its position for the year (Budget, Actual, Committed, Remaining).
3. **What it has cost, by element** splits the cost into Labour (payroll and timesheet recoveries), Plant (plant charge-outs), Materials and contractors (supplier bills, purchase orders, stores issues) and Other, followed by every ledger line.
4. **What is under it** lists the work orders or activities beneath it.
5. **Coding and links** shows the expense account, cost centre, activity, asset, grant and property. Use **Edit**, **Copy** or **Move** to change, duplicate or re-parent the job.

### Set a job budget

1. Open the job and, under **Budgets**, select **Set a budget**.
2. Choose the **Financial year** and enter the amount.
3. Select **Save**. The first budget saved for a year is also kept as the original, so later revisions can be compared with what was adopted.

### Watch the budget position

1. Go to **Budget Position**.
2. Choose **Current year** or **Every job**, and filter by **Over budget**, **Near budget**, **Within budget** or **No budget**.
3. The totals show Budget, Actual, Committed and Available. Available is budget less actual less open purchase commitments.

### Recover the cost of private works

1. Go to **Private Works** and select **Work out a recovery** on the job (or open the job and use **Work out a recovery** in **Private works recovery**).
2. Set **Costs up to** and review the recovery, split into labour, plant and vehicles, materials and other, with the margin and the amount **To be invoiced**.
3. Select **Work it out again** after changing the date or margin.
4. Select **Raise the invoice**. A debtor invoice is raised in Accounts Receivable. If anything is missing (for example no customer on the job), you are told every reason at once.

### Set up an agency schedule

1. Go to **Agency Schedules** and select **New schedule**.
2. Enter the name (for example "Road Maintenance Council Contract"), **Agency** (for example "Transport for NSW"), **Agreement reference**, year, state (Draft, Approved or Closed), **Income account** and **The agency's debtor account**.
3. Open the schedule and select **Add a line** for each road and activity: **Road number**, **Chainage from**, **Chainage to**, description, **How it is claimed** (**At a unit rate** or **As a lump sum**), **Unit**, **Rate per unit**, **Budget for this line** and **The job the work is costed to**.
4. During the year, use **Move budget between lines**: choose the lines, enter **How much** and a reason, then **Move it**.

### Prepare and submit an agency claim

1. Open the approved schedule and select **Work out a claim**.
2. Enter **Period from** and **Period to** and select **Work it out**. Each line shows Cost in period, Headroom, Quantity, any Adjustment and Claimable.
3. Select **Save as a draft claim**.
4. In **Agency Claims**, open the claim. Select **Download the file for the agency** if you need to send it.
5. Select **Submit and raise the invoice**, then **Submit and invoice**. A debtor invoice is raised and the claim can no longer be edited.
6. To cancel a draft, select **Cancel the claim** and give the reason.

### Archive finished jobs

1. Go to **Archive & Cleanse**. It lists complete or cancelled jobs that have had nothing posted for the period set in settings, with Last posted, Lifetime cost and Open commitments.
2. Select **Archive** on a job. Nothing is deleted. To bring a job back, open it and choose **Restore from the archive**.

## Rules the system enforces

- A job needs a name. A job is the top of its own tree and cannot be put under anything or moved; to put something under a job, make it a work order.
- A budget belongs to one job and one financial year, and cannot be negative.
- A job with no budget shows as "No budget", never as within budget, and is never warned about on a purchase order.
- Jobs show amber and red based on the percentage of budget used (counting committed money), as set in **Job Costing Settings**.
- Depending on settings, an approver is warned, or refused, when a purchase order would take a job over its budget.
- Archiving never deletes anything. An archived job stops being offered when costs are coded but keeps all its ledger history.
- A private works recovery cannot be raised while there are blockers, such as no customer on the job.
- Claims are made against an Approved schedule only. A closed schedule cannot be changed.
- Budget can only move between lines on the same approved schedule, needs a reason, cannot move more than a line has, and cannot raise the total the agency approved.
- Only one claim per period per schedule. The period end cannot be before its start.
- A submitted claim is the record of what went to the agency and cannot be edited. Cancelling it afterwards is done through the invoice in Accounts Receivable. Cancelling a claim needs a reason.
- A margin is a percentage between 0 and 500.
- Extra permissions are needed to set up codes, types and thresholds; to set up agency schedules and move their budget; and to raise a private works recovery or submit an agency claim.

## For administrators

- **Codes & Job Types**:
  - **Job types**: select **New job type**, and set the code, name, **Default expense account**, **Default cost centre**, **Default margin**, **Income account a recovery credits**, whether it is for Private works or Agency claim, and **Which codes a job of this type may use** (tick none to allow every active code).
  - **Activity and element codes**: select **New code**, choose the **Kind** (Activity, which says what was done, or Cost element, which says what it cost), and enter the code, name, **Unit**, description and **Order**.
- **Job Costing Settings**: **Amber at**, **Red at**, **Warn an approver when a purchase order would take a job over its budget**, **And refuse the approval rather than warning**, **Default margin on private works** and **Offer to archive after** (months with nothing posted). Select **Save settings**.
- Permissions are under "Job Costing & Works Programme" in **Administration**, **Users & Roles**, with the extra ticks "Set up codes, job types and budget thresholds", "Set up agency schedules and move their budget" and "Raise a private works recovery or submit an agency claim".

## Frequently asked questions

**Q:** Where does a job's actual cost come from?
A: From the general ledger. Every cost coded to a job, work order or activity is a ledger line with the job on it, so the job's cost reconciles to the financial statements.

**Q:** What is the difference between a job, a work order and an activity?
A: A job is a piece of the works programme, a work order is a crew's piece of that job, and an activity is what was done. Costs roll up through all three.

**Q:** Why does my job say "No budget" rather than within budget?
A: No budget has been set for the chosen year. Open the job and select **Set a budget**.

**Q:** What does Available mean on the budget position?
A: Budget less actual less open purchase commitments. It is the same calculation used when a purchase order is checked against the job's budget.

**Q:** Can I delete a job created in error?
A: Jobs are archived, not deleted. Use **Archive & Cleanse** once it is complete or cancelled, or archive it from the job itself.

**Q:** I changed a job's type but its account did not change. Why?
A: A job only takes its coding and margin from the type when it is created. Changing the type later does not overwrite an officer's own choices.

**Q:** Why can't I submit two claims for the same month?
A: Only one claim per period per schedule is allowed, so an agency is never billed twice.

**Q:** I submitted a claim with an error. How do I fix it?
A: A submitted claim cannot be edited. Deal with the invoice it raised in Accounts Receivable (for example with a credit note), then raise a new claim if needed.

**Q:** Why is a claim line marked as capped?
A: The cost in the period is more than what is left of that line's budget, so the claim is limited to the remaining budget. Move budget between lines if the agency has agreed.

## Related

- [Financials](finance.md)
- [Procurement](procurement.md)
- [Plant and Fleet](plant.md)
- [Stores and Inventory](stores.md)
- [Assets](assets.md)

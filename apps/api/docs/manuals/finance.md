# Financials: user manual

Financials is the council's general ledger and the two subledgers that feed it most directly: Accounts Receivable (sundry debtors) and Accounts Payable (creditors). Accounts officers use it to key and review journals, maintain the chart of accounts, set and track budgets, reconcile the bank and produce the financial statements. Revenue officers use Accounts Receivable to raise invoices and take receipts, and payables officers use Accounts Payable to enter supplier bills and pay them. Every invoice, receipt, bill and payment posts balanced journals to the ledger, so the books always add up.

## Getting there

Open **Financials** in the left-hand menu. It has three groups, and each group name opens its own dashboard:

- **General Ledger**: Chart of Accounts, Journal Entry, Journals, Standing Journals, Batch Import, Commitments, GL Enquiry, Trial Balance, Financial Statements, Annual Statements (GPFS), Permissible Income & SPFS, Budget vs Actual, Budgets, Quarterly Review (QBRS), Funds, Income by Function, Cost Centres, Bank Reconciliation, Investment Register, Loans & Borrowings, Grants Register, Restricted Reserves, BAS / GST, TPAR, Fiscal Periods, Ledger Integrity, Year-End Close, Finance Controls and Reports. The group also lists **Payment Transactions** and, if you decide approval requests, **Approvals Inbox**.
- **Accounts Receivable**: Debtors, Invoices, Receipting, Credit Notes, Standing Invoices, Interest Run, Aged Debtors, Dunning, Chase Register, Arrangements, Invoice Queries, Recovery Ladder and Collections Settings.
- **Accounts Payable**: Creditors, Bills, Payments, Payment Run and Aged Creditors.

The title bar always tells you where you are, for example "General Ledger · Trial Balance".

## Everyday tasks

### Read the dashboards and drill into a figure

1. Open **Financials**, then **General Ledger** (or **Accounts Receivable** or **Accounts Payable**) to see its dashboard.
2. The General Ledger dashboard shows **Financial year**, **Operating result**, **Total assets** and **Net equity**, plus a **Ledger integrity** card that shows whether the trial balance and balance sheet are balanced.
3. Select a figure tile, such as **Operating result**. A panel opens titled with the figure and "The records behind this figure", listing every row that makes it up and the total of those rows.
4. Use the **From** and **To** date boxes to narrow the rows to a date range. Select **Any date** to clear them.
5. Select **Download every row (CSV)** to save every row (not just the page you are looking at) as a spreadsheet file.
6. Where offered, select **Open where these are worked on** to jump to the screen where those records are maintained. Select **Close** to return to the dashboard.

The figures you can drill into here include Financial year (posted journals), Operating result, Total assets, the Accounts Receivable tiles **Total owed**, **Overdue** and **Debtors control (GL)**, and the Accounts Payable tiles **Total owed**, **Due now** and **Creditors control (GL)**.

### Find a figure's transactions from Reports

1. Open **Reports** in the left-hand menu.
2. Scroll to **Figures and the transactions behind them**. Every figure you are allowed to open is listed with the module it belongs to, for example "Income for the year", "Expenses for the year", "Balance sheet lines", "Open debtor invoices", "Overdue debtor invoices", "Unpaid supplier bills" and "Supplier payments".
3. Select a figure. The same panel opens, with **From** and **To** dates and **Download every row (CSV)**.

### Post a manual journal

1. Go to **General Ledger**, **Journal Entry**.
2. Set the **Date** and type a **Narration** that says what the journal is for.
3. On each line, choose the **Account**, optionally a **Function** (cost centre) and **Line detail**, and enter either a **Debit** or a **Credit**. Select **+ Add line** for more lines.
4. To have a month-end accrual reverse itself, tick **Reverse accrual** and choose the date the opposite entry should post.
5. Watch the totals under the lines. When debits equal credits a **Balanced** badge appears.
6. Select **Post journal**. You will see either "Posted journal ..." or, if your council requires approval, a message that the journal is waiting for approval.

### Review, reverse or withdraw a journal

1. Go to **General Ledger**, **Journals**. Each row shows Reference, Date, Source, Narration, Amount, Status, Prepared by and Approved by.
2. Select a row, or **View**, to open it and see its lines.
3. Attach supporting papers under **Documents behind this journal**.
4. To undo a posted journal, select **Reverse journal**. A reversing journal is posted in the current period.
5. If the journal is waiting for approval and you prepared it, select **Withdraw...**, type why it is being withdrawn, then **Withdraw journal**. Select **Keep it** to change your mind.

### Set up and run standing journals

1. Go to **General Ledger**, **Standing Journals** and select **New standing journal**.
2. Give it a name (for example "Monthly depreciation"), a **Frequency** and **Next run** date, and enter balanced lines. Select **Save**.
3. To post one immediately, use **Post now** on its row. To post every journal that is due, select **Run all due**.
4. To stop one posting, edit it and clear **Active**. Already posted journals stay in the ledger.

### Import a batch of journals

1. Go to **General Ledger**, **Batch Import**.
2. Paste the lines as CSV with the columns reference, date, accountCode, debit, credit, narration. Lines with the same reference form one journal.
3. Select **Preview edit list** and check each journal's **Balanced** column.
4. Select **Post batch**. This is only possible when every journal in the batch balances.

### Trace a balance with GL Enquiry and the Trial Balance

1. Go to **General Ledger**, **Trial Balance** to see every account with a balance as a debit or credit, with a Balanced or Out of balance badge.
2. Select an account to see the journals behind it.
3. For a full history, go to **GL Enquiry**, choose the account and read each posting with its running balance and the **Closing balance**.

### Enter and track the budget

1. Go to **General Ledger**, **Budgets** and choose the **Financial year**.
2. Type the **Annual budget** against each income and expense account.
3. Select **Save change(s)** (the button counts how many figures you changed).
4. Go to **Budget vs Actual** to see Budget, Actual, Committed, Available and Variance for each account.
5. Each quarter, open **Quarterly Review (QBRS)**, choose the year and quarter, complete the **Responsible accounting officer's statement**, choose **Satisfactory** or **Unsatisfactory**, and select **Save review statement**.

### Record a commitment

1. Go to **General Ledger**, **Commitments** and complete **New commitment** with the account, **Amount** and **Description** (for example "Grader hire PO").
2. When the invoice is paid, select **Liquidate** on the row. Use **Cancel** if the commitment is no longer needed.

### Produce the financial statements

1. **Financial Statements** shows the **Income statement** (income less expenses for the current year) and the balance sheet (assets, liabilities and equity as at today). Select any account to see its journals.
2. **Annual Statements (GPFS)** prepares the NSW general purpose statements with prior-year comparatives, in sections for Income Statement, Financial Position, Cash Flows, Changes in Equity, Special Schedule 2, Special Schedule 7, Notes and Performance Ratios. Select **Print full package** to print.
3. **Permissible Income & SPFS** shows Special Schedule 1 and the special purpose statements for each business activity.
4. **Reports** (inside General Ledger) lists the standard reports: Chart of Accounts, Trial Balance and General Ledger detail. Select **Open** to preview, then print, save as PDF or export to Excel.

### Reconcile the bank

1. Go to **General Ledger**, **Bank Reconciliation** and select **New reconciliation**.
2. Choose the **Bank account** and **Statement date**, then **Create**.
3. Paste the statement lines as date, description, amount (deposits positive, withdrawals negative) and select **Import**.
4. Select **Auto-match**. Match any remaining line with **Match...**.
5. When the **Difference** is nil, select **Complete reconciliation**.

### Prepare the BAS and TPAR

1. Go to **BAS / GST**, set the period dates and select **Update**. Transcribe the G1, G10, G11, 1A, 1B, W1, W2 and W4 labels to the ATO form, or select **Print BAS**.
2. If payroll runs elsewhere, enter **W1 · Wages** and **W2 · Withheld** under **Record PAYG (W1/W2)** and select **Save PAYG**.
3. To pay no-ABN withholding to the ATO, select **Remit to ATO**.
4. For the annual contractor report, open **TPAR**, choose the year and select **Open report (print / PDF)**.

### Raise an invoice and take a receipt (Accounts Receivable)

1. Go to **Accounts Receivable**, **Debtors** and select **New debtor** if the person or business is new. Enter Name, Email, Phone, Category and **Terms (days)**, then **Save**.
2. Go to **Invoices**, select **New invoice**, choose the **Debtor** and **Invoice date**, describe each line with a **Unit price**, and check the Subtotal, GST and Total.
3. Select **Create & post**. Use **Open / print** or **Download PDF** to send it.
4. When the debtor pays, go to **Receipting**, choose the debtor, enter the amount and **Method**, and select **Take receipt**. The money is allocated to their oldest open invoices first.
5. To correct a bill, go to **Credit Notes**, choose the debtor, optionally **Apply to invoice**, enter the **Amount (incl GST)** and **Reason**, and select **Raise credit note**.

### Chase overdue debtors

1. **Aged Debtors** shows each debtor's balance split by how overdue it is.
2. **Interest Run**: enter the **Annual rate %**, select **Preview**, check the list, then **Raise interest**.
3. **Dunning**: choose the lowest stage to include (Reminder, First notice or Final notice) and select **Run dunning**.
4. **Chase Register** lists overdue accounts against the council's recovery ladder. From a row you can record an **Arrangement**, put the debtor on **Hold**, or **Refer** the debt. **Run the ladder...** writes to every overdue debtor at once.
5. **Arrangements** lists requests and plans by status. Open one to **Approve**, **Decline**, **Treat as broken** or **Cancel it**.
6. **Invoice Queries** records what a debtor asked about an invoice; select **Record the answer** when it is resolved.

### Enter and pay supplier bills (Accounts Payable)

1. Go to **Accounts Payable**, **Creditors** and select **New creditor** if needed. Enter the name, terms, **Payment method** and bank details for EFT.
2. Go to **Bills**, select **New bill**, choose the **Creditor**, enter the **Supplier invoice #**, **Bill date**, and each line's **Expense account** and **Amount (ex GST)**. Select **Create & post**.
3. To pay one creditor, go to **Payments**, choose the creditor, enter the **Amount**, **Method** and **Reference**, and post it. Open the **Remittance advice** to send to the supplier.
4. To pay many at once, go to **Payment Run**, set **Pay bills due on/before**, select **Preview**, tick the creditors to include, then select **Pay ... creditors**. Select **Download ABA file** to upload to the bank.

### Record and close money held in trust

1. Choose **Receivables > Trust Register**. It lists the bonds, deposits and other money the council holds for somebody else, and the total held.
2. Bonds charged through Fees and lease bonds appear by themselves. To record anything else, press **+ Record a holding**, pick whose money it is from the register, and give the kind, amount and what it is held for.
3. To give it back or keep it, press **Close**, choose **Released back**, **Forfeited to the council** or **Transferred**, give the amount and the reason, and press **Close the holding**.

### Link a creditor to the name and address register

1. Open the creditor in **Accounts Payable > Creditors**.
2. **On the name and address register** shows who the creditor is on the council's register. Press **Link to the register** to see the matches on ABN, email and name, and press **Link** beside the right one.
3. A creditor whose ABN only one organisation holds was linked when iConciergeCRM was upgraded. Linking needs Finance edit.

### Close a period

1. Choose **Finance > Fiscal Periods**, pick the year, and press **Close** beside the period.
2. Read the end-of-period checklist. Warnings (a draft journal, a module that does not reconcile) do not stop the close; they are recorded with it.
3. Press **Close the period**. Accounts payable, purchasing, GST, payroll, rates and journals close; debtors, trust, assets and plant stay open for backdated entries.
4. When the backdated work is done, press **Roll over: close what is still open**.
5. To reopen one module, press **Reopen** beside it; to reopen everything, press **Reopen the whole period**.

### Record and sign off a reconciliation

1. Choose **Finance > Reconciliations**. Each module shows the ledger, the module and the difference now.
2. If there is a difference, explain it in the box, then press **Record**.
3. A second officer with the sign-off permission presses **Sign off** in the sign-off register.

### Find GST that is not what it should be

1. Choose **Finance > GST Exceptions**, set the dates and press **Show**.
2. Each line shows the GST charged, the GST its treatment expects, and why. **Download as CSV** to work through them.

### Prepare the FBT return

1. Choose **Finance > Fringe Benefits Tax** and the FBT year.
2. Press **+ Record a benefit** for each benefit: the employee, the kind, and its value (for a car, its base value and days available, or its operating costs and business use).
3. The screen shows the FBT payable and each employee's reportable amount. **Download the return figures as CSV** for the return.

## Rules the system enforces

- A journal needs at least two lines, every amount must be positive, and a line is either a debit or a credit, never both.
- A journal can only be posted when debits equal credits. A batch import can only be posted when every journal in it balances. A standing journal must balance before it is saved.
- Control accounts (marked with a dot in the Chart of Accounts, such as debtors and creditors control) can only be updated by their subledger, never by a manual journal.
- Nothing can be posted into a closed fiscal period. A reversal posts in the current period, so that period must be open.
- Only a posted journal can be reversed, and only once.
- If your council has turned on journal approval, a manual journal is held as waiting for approval and is in no balance or report until someone other than you approves it. Only the officer who prepared it (or a finance administrator) can withdraw it, and a reason is required.
- Your role may limit you to accounts starting with certain codes. **Finance Controls** shows your account ranges.
- Account and cost centre codes must be unique. An account or cost centre with transactions cannot be deleted; make it inactive instead. An inactive account is no longer offered on new journal lines but keeps its history and balance.
- A year can only be closed once, and only if it has income or expenses posted. Closing rolls the operating result into Accumulated Surplus.
- A bank reconciliation can only be completed when the difference is nil, and a completed reconciliation cannot be changed.
- Only an unpaid invoice or bill can be cancelled. For anything else, raise a credit note (receivables) or a credit or adjustment (payables).
- Invoice and bill totals must be greater than zero, and receipts and payments need a positive amount.
- A statement cannot be emailed to a debtor with no email address.
- If your council requires a second person to confirm creditor bank detail changes, new bank details wait for approval and payments go to the account on file until then.
- Deciding an arrangement and running the recovery ladder need their own permissions (see below). Declining or treating an arrangement as broken requires a written reason.

## For administrators

- **Chart of Accounts** and **Cost Centres**: add and edit accounts (Code, Name, Type, Control account, Active) and cost centres or functions. Needs the permission "Maintain the chart of accounts, cost centres and the account code format".
- **Fiscal Periods**: **Close** or **Reopen** each period in a financial year.
- **Year-End Close**: choose the year, optionally **Appropriate to reserves**, and select **Close the year**.
- **Finance Controls**: set **Journal approval** to **Not required**, **For every manual journal**, or **For journals at or over an amount**. Approval requests go to People, Approvals.
- Fiscal periods, year-end close and journal approval settings need "Finance administration: open and close periods, year-end close, and journal approval settings".
- **Recovery Ladder** and **Collections Settings** define the steps used to chase debtors. Use **Add a step**, **Edit** and **Remove**. Needs "Keep the recovery ladder and the collections settings".
- Permissions are set in **Administration**, **Users & Roles**, under "Finance (GL, AR / AP, payments, fees)" with the levels No access, Read only, Read & add / edit, Read, add / edit & delete and Administrator. Extra ticks include running the recovery ladder and referring a debt, deciding a payment arrangement, and running data migration. "Accounts Receivable (debtors)" can be set separately or left as "Same as Finance".
- The chart of accounts can be loaded in bulk from **Administration**, **Set Up Your Council**.

## Frequently asked questions

**Q:** Why is the Post journal button greyed out?
A: The journal does not balance. The line under the table shows how much it is out by. Fix the debit or credit amounts until the **Balanced** badge appears.

**Q:** I posted a journal but it does not appear in the trial balance. Why?
A: Your council probably requires journal approval. The journal is waiting for approval and is in no balance or report until someone other than you approves it in People, Approvals.

**Q:** Can I delete a journal posted in error?
A: No. Open it in **Journals** and select **Reverse journal**. This posts an equal and opposite journal and keeps the audit trail.

**Q:** Why can't I journal to the debtors control account?
A: Control accounts are only updated by their subledger. Raise an invoice, receipt or credit note in Accounts Receivable instead.

**Q:** The figure on the drill-down panel is different from the tile. Which is right?
A: The panel's total is the sum of the rows shown. If you have set From and To dates, the panel only covers those dates. Clear them with **Any date** to compare like with like.

**Q:** Can I export all the transactions behind a figure, not just the first page?
A: Yes. **Download every row (CSV)** downloads every row for the dates you chose.

**Q:** How do I retire an account that is no longer used?
A: Edit it in **Chart of Accounts** and clear **Active**. If it still holds a balance you will be warned, and the balance stays on the trial balance until a journal clears it.

**Q:** I get "Period ... is closed" when posting. What do I do?
A: Change the journal date into an open period, or ask a finance administrator to reopen the period under **Fiscal Periods**.

**Q:** How does a receipt get allocated when a debtor has several invoices?
A: It is allocated to their oldest open invoices first, and any amount left over is shown as unallocated.

**Q:** Where do I get the bank upload file for a payment run?
A: After posting the run in **Payment Run**, select **Download ABA file**. Only EFT payments with bank details are included.

**Q:** Does a fund ever subsidise another fund?
A: No. Every journal carries a fund and balances, so each fund balances on its own. **Funds** shows a fund-level trial balance and flags any fund that is out of balance.

## Related

- [Procurement](procurement.md)
- [Assets](assets.md)
- [Job Costing](jobs.md)
- [Plant and Fleet](plant.md)
- [Stores and Inventory](stores.md)
- [Contract Management](contracts.md)

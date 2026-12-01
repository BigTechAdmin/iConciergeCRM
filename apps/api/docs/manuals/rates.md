# Rates: user manual

The Rates module manages the council's rate assessments and everything that follows from them: raising the annual levy, issuing notices, taking payments, charging interest, chasing arrears, and handling hardship, exemptions, pensioner rebates and refunds. Rates officers use it every day, the finance team uses its general ledger posting and reconciliation, and counter staff use it to take a payment or print a notice.

## Getting there

Open **Rates** in the left-hand menu. Each item opens a screen:

- **Assessments**: the rate assessment register.
- Annual cycle: **Levy Run**, **Supplementary**, **Notice Dispatch**, **Interest Run**, **EOFY Process**, **Modelling**.
- Payments: **Receipting**, **Direct Debit Run**, **Payment Arrangements**, **BPAY Import**, **Payment Settlements**, **Payment Methods**.
- Debt and relief: **Arrears**, **Debt Recovery**, **Section 721**, **Write-Offs**, **Refunds & Credits**, **Hardship & Remission**, **Exemptions**, **Postponed Rates**, **Subsidy Claim**, **Disputes**.
- Records and data: **Classifications**, **Assessment Sync**, **VG Import**, **Import / Export**, **S603 Certs**.
- Reporting and finance: **Rating Statement**, **Reporting**, **General Ledger**.
- **Rates Configuration**: the rating set-up (shown to staff who can edit rates).
- **Configure Fields**: add your council's own fields to assessments (administrators only).

Opening an assessment shows its status, rateable value, current year and balance, rating category, linked properties, ratepayer and owners, rebate, balance breakdown, any payment arrangement, statutory status, instalments, rates history and documents.

## Everyday tasks

### Find an assessment

1. Choose **Rates > Assessments**.
2. Use **Filter by Status** and the **Filter…** boxes under the columns (for example assessment number, address or ratepayer).
3. Open the row's menu (**Assessment actions**) and choose **View assessment**.

### Create an assessment

1. On **Assessments** press **+ New Assessment**.
2. Search a property address and pick it. To rate several properties together (a holding), use **Add another property to this assessment…**.
3. Link the **Ratepayer** (a customer). Owners come from each property's **Owners** tab automatically.
4. Choose the **Rating category**, **Zone / locality** and **Status**.
5. Enter the **Rateable value ($)**, or press **Σ from properties** to total the current land valuations of the linked properties.
6. Enter the **Effective date**, **Number of services** (for per-service charges such as waste), any **Rebate / concession** and the **Instalment plan** (leave as council default for the standard plan).
7. Press **Create assessment**. The assessment number is assigned automatically and stays with the property permanently.

### Raise a year's charges on one assessment

1. Open the assessment.
2. Under **Raise / recalculate a year**, choose the **Financial year**.
3. Press **Raise charges**. It applies that year's configured rates and is safe to re-run.

### Run the annual levy

1. Choose **Rates > Levy Run**.
2. Choose the **Financial year** and press **▶ Run levy**.
3. Review the result: assessments processed, charges raised, total levied, rebates, net levied, any charges capped by the rate peg, and any skipped because their category has no rate.
4. If the levy must be undone, press **↩ Reverse levy** and confirm with **Yes, reverse the levy**. Supplementary charges are kept, and the reversal is audited.

### Generate rate notices

1. Choose **Rates > Notice Dispatch**.
2. Choose the **Rating year**, **Notice type** and, for instalment notices, the **Instalment number**.
3. Press **Generate notices**. The batch is listed with each **Notice #** and **Issued** date.
4. To print one notice, open the assessment and press **Print notice**.

### Take a payment at the counter

1. Choose **Rates > Receipting**.
2. Pick the **Assessment**. The **Current balance** shows.
3. Under **Take a receipt**, enter the **Amount ($)**, choose the **Tender** (**Cash**, **Cheque**, **Credit / debit card**, **EFT / bank transfer**, **Money order** or **Other**), a **Reference** and the **Date**.
4. Press **Take receipt & print**.
5. To reverse a dishonoured payment, find it under **Recent receipts** and choose **Reverse (dishonour)**.

### Import bank and BPAY payments

1. Choose **Rates > BPAY Import**.
2. Load the payment spreadsheet. Columns are matched to the assessment number, amount and payment date.
3. The result shows how many payments were applied and how many were unmatched.
4. For settlement files from a payment provider, use **Rates > Payment Settlements**.

### Set up a payment arrangement

1. Choose **Rates > Payment Arrangements** and press **+ New arrangement**.
2. Pick the assessment, then enter the **Payment amount ($)**, **Frequency**, optional **Target total ($)**, **Start date** and **Next due date**.
3. For direct debit, enter the bank account details.
4. Press **Save arrangement**.
5. Arrangements a resident set up in the resident app show as **Awaiting verification**. Check them and press **Verify & activate**.
6. Use **Record payment** to post an instalment, and **↻ Review defaults** to flag arrangements that are overdue as **Defaulted**.

### Process a direct debit run

1. Choose **Rates > Direct Debit Run**.
2. Enter **Due on or before** and press **Preview due**.
3. Check the **Due arrangements** and **Total to debit**.
4. Press **▶ Process direct debit run**. Download the **ABA file** for the bank from **Past runs**.

### Charge interest on overdue rates

1. Choose **Rates > Interest Run**.
2. Enter the **As at date** and press **Preview**. Nothing is posted yet.
3. Check the rate, the assessments charged and the total interest.
4. Press **▶ Run interest**.

### Follow up overdue accounts

1. Choose **Rates > Arrears** to see every assessment in arrears and the total outstanding.
2. Choose **Rates > Debt Recovery** to manage recovery stages: **Reminder**, **Overdue notice**, **Final notice**, **Legal referral**, **Payment plan** and **Resolved**.
3. To act on one account, choose **Recovery actions…**, pick the **Stage**, tick **generate notice** if wanted, add **Notes** and press **Record action**.
4. To run a stage for every overdue account, choose it beside **Bulk generate:** and press **Run stage for all overdue**.
5. For rates unpaid beyond the statutory period, use **Rates > Section 721** to open and manage a sale of land case.

### Post a write-off or adjustment

1. Choose **Rates > Write-Offs**.
2. Pick the assessment.
3. Under **Post a transaction**, choose the **Type** (**Writeoff**, **Payment**, **Interest**, **Legal fee**, **Adjustment** or **Refund**). For an adjustment, tick **increase balance** if it adds to what is owed.
4. Enter the **Amount ($)** and **Reason / reference**, then press **Post**.

### Refund or transfer a credit

1. Choose **Rates > Refunds & Credits** to see **Assessments in credit**.
2. Choose **Refund to ratepayer**, enter the **Refund amount ($)**, the **BSB**, **Account number** and **Name on the account**, and press **Raise refund request**. Nothing is paid yet.
3. Somebody else opens the request under **Refund requests**, confirms the bank details are the ratepayer's (a call back on a number already held, a bank document, or in person), says how, and presses **Mark verified**.
4. A third person who also has the Financials edit permission presses **Approve and raise the AP bill**. The ratepayer becomes an accounts payable creditor (or the one already linked to them is used), the bill is raised, and the refund is posted to the rates ledger with the bill number. The bill is paid in the next AP payment run, and the request then shows as **Paid**.
5. A request not yet approved can be declined, with a reason.
6. Or choose **Transfer to another assessment**, search the target, enter the amount and press **Transfer**.

### Log and decide a hardship application

1. Choose **Rates > Hardship & Remission** and press **+ Log application**.
2. Pick the assessment and complete the applicant, ownership, pension, hardship circumstances, financial position, the **Relief** sought, supporting documents and the declaration and consent.
3. Press **Save application**. It shows as **Awaiting decision**.
4. An officer with decision rights chooses **Decision…**, picks **Approve**, **Decline**, **Defer (need more information)** or **Withdraw**, gives a reason, conditions and a review date, and presses **Record decision**. Approved relief is posted to the ledger.
5. Use **Clone application** to start a new application from an earlier one.

### Grant an exemption or record a postponement

1. Choose **Rates > Exemptions**, pick the assessment, choose the **Scope** (**Fully exempt (s555)** or **Ordinary rate only (s556)**) and a **Reason**, and press **Mark exempt**. Use **Remove exemption** to reverse it, then re-run the levy.
2. Choose **Rates > Postponed Rates**, pick the assessment, enter the **Attributable value ($)** and press **Apply**. Re-run the levy to apply it. **Run write-off** writes off postponements older than the number of years you set.

### Issue a Section 603 certificate

1. Choose **Rates > S603 Certs** and pick the assessment.
2. Enter the **Applicant name** and **Applicant reference**. The **Fee** comes from the adopted Fees & Charges schedule.
3. Press **Issue & print**. Earlier certificates are under **Previously issued**.

### Apportion rates on a sale

1. Open the assessment.
2. Under **Rates apportionment (settlement)**, enter the **Settlement date** and press **Apportion** to see the vendor and purchaser shares.

### Post to the general ledger and reconcile

1. Choose **Rates > General Ledger**.
2. On **Post to GL**, choose the year, preview and press **▶ Post to GL**.
3. Check **Trial Balance** (it should show balanced) and **Reconciliation** (the sum of assessment balances against the control account).

### Roll over the financial year

1. Choose **Rates > EOFY Process**.
2. Press **↻ Run EOFY rollover**. The current year is closed, the next is opened, and unpaid rates are carried forward as arrears.

### Work the rating reviews

1. Choose **Rates > Rating Reviews**.
2. The list shows properties waiting for a decision: an approved development, a subdivision being certified, a building approved for occupation, or a pool filled in or removed. Each names the application or pool and why it was raised.
3. Press **Decide**, record what was decided, and press **Valuation or category changed** or **No change needed**.
4. To change when reviews are raised (the cost threshold, and whether planning or pool decisions raise them), open **When a review is raised**. This needs the rates configuration permission.

### Import the Landgate valuation roll

1. Choose **Rates > Valuation Import** and go to **Landgate valuation roll**.
2. Enter the date of valuation and choose the roll file. It is staged: nothing changes yet.
3. Press **Report** to read the reconciliation: changed, unchanged, first valuations and lines not matched, and the change report by rating category.
4. Press **Apply, with interims** (needs the rates configuration permission). The valuations are recorded, interim rates raised from the date of valuation (back-rated into an earlier year where the date is in one) and interim notices issued. Or press **Discard**.
5. For a single property, use **Valuation review**: the new value, a new rating category if it changes, the date and the reason.

### Defer a pensioner's rates

1. Choose **Rates > Subsidy Claim**. Under **WA pensioner and seniors rebates**, press **Deferment** on the pensioner's assessment.
2. The panel says how much can be deferred. Choose **Defer rates**, enter the amount (or leave the most) and press **Save**. The rates account drops by that amount and it stops attracting interest and recovery.
3. When the land is sold or the entitlement ends, choose **Bring deferred rates back onto the account**, enter the amount and why, and press **Save**. It is then paid like any other rates.
4. The **Deferred rates** table gives the year's movement for every deferring pensioner. The next State claim includes what was deferred this year.

### Levy the Emergency Services Levy and remit it to DFES

1. Choose **Rates > Levy Run** and go to **Emergency Services Levy**. Choose the year.
2. Enter each ESL category from DFES's figures: the rate on GRV, its minimum and maximum, and the fixed UV charges for rural and mining land. Press **Save the category**.
3. Put each property in its category (an import of assessment numbers and categories is accepted by the system, or set it on the assessment). The categories table says how many rateable properties have none.
4. Add the **Emergency Services Levy** charge to each rating category's configuration for the year. The levy then raises it.
5. Read the **ESL levy report** for DFES, and at each quarter's end press **Record payment** against the quarter once it has been paid. The ESL payable carried is what has been raised and not yet remitted.

### Model rating scenarios and apply one

1. Choose **Rates > Rate Modelling** and go to **Rating scenarios**.
2. Name a new scenario, choose the year it is for and the year whose configuration it starts from, and press **Make the scenario**.
3. Change any line: what it is valued on (GRV, UV or the rateable value), the rate in the dollar, the minimum, the base amount or the fixed charge, and the assumptions above the table. Press **Save and work it out**.
4. Read the results: the yield by category and charge, the assessments held at the minimum, and how many ratepayers go up or down by how much. **Sensitivity** and **Years ahead** show how the yield moves and the years to come. Copy a scenario to try another version beside it.
5. When council has chosen, press **Apply to <year> billing** (needs the rates configuration permission). This only works for a year not yet levied.

### Claim WA pensioner and seniors rebates from the State

1. Turn on the **WA-PEN** and **WA-SEN** rebates under the rebate settings and enter this year's rates and ESL caps from the State.
2. Choose **Rates > Subsidy Claim**. Under **WA pensioner and seniors rebates**, press **Change** on an assessment (or record a new one from the assessment) to give the rebate, the name on the card, the card, its number and the date of entitlement.
3. Press **Claim everyone not yet claimed**, then **Lodge** to download the file for the State.
4. When the State responds, choose its file under **Response**. Rejections are listed with the State's reason.
5. **Correct** a rejected line with the right card details, or **Withdraw** it if the ratepayer was not entitled. Then press **Resubmit the corrected lines**.

### Run debt recovery on a schedule

1. Choose **Rates > Debt Recovery** and scroll to **Recovery schedule**.
2. Each stage (reminder, overdue notice, final notice, legal referral) has: whether it is on, the days overdue before it is taken, the days it must wait after the previous stage, the smallest balance it applies to, the fee charged to the account when it is taken, and whether a notice is produced. Change them and press **Save the stages** (needs the rates configuration permission). A later stage cannot be set at fewer days overdue than an earlier one.
3. **Due now** shows how many accounts each stage would take today, and the line beneath says why the others are left alone.
4. Press **Run the schedule now**. Each overdue account moves on at most one stage; notices are produced and fees charged as the stages say.
5. Tick **Run this every day by itself** to have the maintenance run do it once each day.

An account is overdue from its oldest unpaid due date: arrears carried forward, or the first instalment this year that payments have not covered. Accounts on an active payment arrangement, or with a hardship application waiting for a decision or approved for a payment plan or extension, are left alone. When an arrangement defaults, recovery takes the account up again at its next stage. A stage marked **resolved** by an officer starts the count again.

### Run a rates report as at a day

1. Choose **Rates > Reporting** and find **Rates reports**.
2. Choose the **Report** and the **As at** day, and press **Run** to read it on screen.
3. Press **Excel**, **Word**, **PDF** or **CSV** to download the same figures.
4. To set the budget used by the revenue report, choose the **Financial year**, press **Edit the budget**, enter each category's figure and press **Save the budget**.

### Give a settlement agent a settlement statement

1. Open the assessment and, under **Rates apportionment (settlement)**, enter the **Settlement date** and press **Apportion**.
2. Press **Settlement statement** to open it, or **Settlement statement (PDF)**. A WA council's statement is a response to orders and requisitions; a NSW council's sits beside the section 603 certificate.
3. The first time, choose **Rates > Certificates**, read each paragraph under **Settlement statement wording**, change it if needed and press **Save and confirm**. Until every paragraph is confirmed, the statement says the wording is a draft.

### Write off small balances in a batch

1. Choose **Rates > Write-Offs** and find **Small balance write-offs**.
2. Enter the **Threshold** and a **Reason**, and press **Propose a batch**. Nothing is written off yet.
3. Somebody else with the write-off permission presses **Approve**. Any balance that has moved since the batch was proposed is left alone, with the reason shown under **Assessments**.
4. To hold credit balances as a liability in the ledger, press **Post prepaid rates** (general ledger permission).

### Word and print debt recovery letters

1. Choose **Rates > Debt Recovery** and find **Recovery letters**.
2. Choose **Edit** beside a stage, change the wording using the merge fields shown, and press **Save and confirm**.
3. After a recovery run, press **Print letters** or **PDF** beside it under **Letters from recent runs**.

### Raise a one-off land charge

1. Choose **Rates > Supplementary** and find **One-off land charges**.
2. The first time, choose **Edit** on a type (or **Add a land charge type**), set the **Fee ($)**, the **Income account** and the interest treatment, tick **Active** and press **Save**.
3. Enter the **Assessment number**, choose the **Charge**, check the **Amount ($)** and **Description**, and press **Raise the charge**.
4. To undo a charge raised in error, enter a **Reason** beside it and press **Reverse**.

### Send notices to the notice supplier and bring them back

1. Choose **Rates > Notice Dispatch** and generate the notices as usual.
2. Under **Notice production supplier**, choose the kind of notice (annual, instalment, interim, reminder or final) and the layout, and press **Make the print file**. The file downloads; send it to the supplier (Zipform). Each notice in it is marked for post or email, from the ratepayer's own choice. A notice already sent is left out unless you tick **Include notices already sent**.
3. When the supplier sends back its status file, choose it under **Status file from the supplier**. Each row is matched to its notice by number; printed and emailed notices are marked sent, and returned mail is kept with its reason for follow-up. Rows that match no notice are listed.
4. Choose the finished PDFs under **Notice PDFs**. Each file must have its notice number in its name. Each is filed against its assessment and shown to that ratepayer in the resident app.
5. To record a ratepayer's choice of email over post on their word, use the email option on their record; ratepayers can also choose it themselves in the resident app.

## Rules the system enforces

- Every assessment needs a property, and must keep at least one. Set another property as primary before removing the primary one.
- Charges cannot be raised until the assessment has a rating category and the year has a rate configuration.
- Receipt, refund, payment and relief amounts must be greater than zero. A receipt that is already reversed cannot be reversed again.
- A refund or transfer cannot be more than the credit available, counting refund requests still open on the same assessment. The source and target assessments must be different.
- A refund request is verified by somebody other than the person who raised it, and approved by somebody who did neither and also holds the Financials edit permission. A ratepayer already set up as a supplier is refunded only to the bank account on their supplier record.
- Card payments are refused if the council does not offer them for rates.
- A Section 721 sale case can only be opened when rates have been unpaid beyond the statutory period, and only one open case is allowed per assessment.
- Approving relief that changes the balance needs a relief amount.
- Your role decides what you can do: taking receipts, direct debit runs, arrangements and payment imports need **Receipting**; the levy and EOFY need **Levy / EOFY**; write-offs and debt recovery need **Write-offs / adjustments**; refunds need **Refunds & credits**; exemptions, postponements and assessment sync need **Exemptions / postponement**; posting to the ledger needs **General ledger**.
- Hardship has two separate permissions. Without **Hardship: read a resident's financial circumstances** you see that an application exists but not the resident's reasons, income or documents. Deciding needs **Hardship decisions**.
- Reversing a levy and posting to the ledger are audited.

## For administrators

- **Rates Configuration** has these tabs: **Financial Years** (code, dates, rate peg %, interest rate % and which is current), **Rating Categories**, **Zones / Localities**, **Charges & Levies**, **Rate Configuration** (the rate in the dollar, base, minimum and fixed amounts for each category, charge and zone), **Rebates & Concessions** (percentage or flat, maximum, government share), **Instalment Plans** (due dates and percentages, grace days, default plan), **Interest** and **GL Accounts**.
- **Payment Methods** sets the channels offered (Australia Post, direct debit, Centrepay, card, EFT, BPAY biller code), the instalment plan, and the council's bank details for the direct debit ABA file.
- **Configure Fields** adds council-specific fields to assessments.
- In **Users & Roles**, the **Rates & Charges** row sets each role's level and the extra ticks **Receipting**, **Levy / EOFY**, **Write-offs / adjustments**, **Refunds & credits**, **Hardship: read a resident's financial circumstances**, **Hardship decisions**, **General ledger** and **Exemptions / postponement**.

## Frequently asked questions

**Q:** I created an assessment but there are no charges on it. Why?
A: Charges are not raised automatically. Open the assessment and use **Raise charges** for the year, or run the **Levy Run**. The assessment needs a rating category and the year needs a rate configuration.

**Q:** Is it safe to press Raise charges twice?
A: Yes. It recalculates the year rather than doubling the charges.

**Q:** The levy run skipped some assessments. What does that mean?
A: Their rating category has no rate set for that year. Add it in **Rates Configuration > Rate Configuration** and run again.

**Q:** A cheque bounced. How do I undo the receipt?
A: In **Receipting**, find it under **Recent receipts** and choose **Reverse (dishonour)**.

**Q:** Can I see interest before it is charged?
A: Yes. **Preview** on **Interest Run** shows what would be charged without posting anything.

**Q:** Why can I see a hardship application but not the details?
A: Your role does not have the hardship read permission. You can see that an application exists, but not the resident's circumstances.

**Q:** How do I give a pensioner their rebate?
A: Edit the assessment and choose the **Rebate / concession**. The government-funded share appears on the **Subsidy Claim** for export.

**Q:** Where do arrangements set up in the resident app appear?
A: On **Payment Arrangements** with the status **Awaiting verification**. Check them and press **Verify & activate**.

**Q:** How do I print a single rate notice?
A: Open the assessment and press **Print notice**, or open the customer's **Rates** tab and press **Open** beside the notice.

**Q:** Why doesn't the reconciliation balance?
A: The difference is rates activity not yet posted to the ledger. Post each rating year on **Post to GL**.

## Related

- [Customers](customers.md)
- [Properties, Streets and Suburbs](property.md)
- [Water Billing](water.md)
- [Waste Bookings](waste.md)

# Procurement: user manual

Procurement covers how the council buys goods and services, from the first request to the supplier's invoice. Officers raise requisitions, approvers sign them off, and purchasing staff turn them into purchase orders, receipt the goods and match the supplier's invoice. The module also keeps the tenders and quotes register and the procurement contracts register, and shows how much budget is left to spend once orders are committed. It is used by requesting officers, team leaders and managers who approve spending, and the purchasing or accounts payable team.

## Getting there

Open **Procurement** in the left-hand menu. The entries are:

- **Procurement & Purchasing** (the dashboard)
- **Requisitions**
- **Purchase Orders**
- **Tenders & Quotes**
- **Contracts Register**
- **Budget Availability**
- **Procurement Settings**

The same areas also appear as a tab strip across the top of the Procurement screen (Dashboard, Requisitions, Purchase Orders, Tenders & Quotes, Contracts Register, Budget Availability and Settings).

## Everyday tasks

### Check the dashboard and drill into a figure

1. Open **Procurement & Purchasing**. The tiles show **Open purchase orders**, **Awaiting approval**, **Submitted requisitions** and **Total committed**.
2. The **Awaiting your approval** card lists items you can act on, and **Committed by account** shows open commitments by account.
3. Select **Open purchase orders** or **Total committed** to open the records behind the figure. You can set **From** and **To** dates, select **Download every row (CSV)**, or select **Open where these are worked on**.
4. The same two figures ("Open purchase orders" and "Committed on purchase orders") are listed in **Reports** under **Figures and the transactions behind them**.

### Raise a requisition

1. Go to **Requisitions** and select **New requisition**.
2. Enter a **Title**, the **Needed by** date, the **Cost centre / department**, an optional **Suggested supplier** and a **Justification**.
3. Under **Lines**, describe each item ("What are you buying?"), enter the quantity and **Unit price**, and choose the **Account (cost code)**.
4. Attach quotes, contracts or specifications under **Documents (quotes, contracts, specifications)**. They are filed with the requisition when it is saved.
5. Select **Save requisition**. It is saved as a Draft.
6. Open it again to add more under **Documents on this requisition**, or to link a document that already exists under **Linked documents** (see below).
7. When it is ready, select **Submit** on its row.

### Link a document that already exists

1. Open the requisition or the purchase order and go to **Linked documents**.
2. Select **+ Link an existing document**.
3. Type part of its name in **Find a document by its name**. Documents already attached to other requisitions, orders, suppliers, contracts and tenders are listed, and, where the council's Content Manager connection is switched on, Content Manager records with that title. Select **Link it**.
4. Or enter its Content Manager **record number** or a **web address**, give it a **Title**, and select **Link it**.
5. Linking does not copy the document; it opens from where it is. **Remove the link** takes the link away and leaves the document where it is.
6. Where the Content Manager connection is switched on, a file attached to a requisition is filed in Content Manager, and its record number and a link to open it show beside it.

### Edit a requisition after it has been submitted

1. Open the requisition, or select **Edit** on its row.
2. Select **Edit it**, make the change and select **Save requisition**, then confirm.
3. Saving a change to a submitted or approved requisition takes it back out of Approvals and returns it to Draft. Submit it again when it is ready.

### Approve or reject a requisition

1. Go to **Requisitions** (or use **Awaiting your approval** on the dashboard).
2. Open the requisition and check the lines and justification.
3. Select **Approve**. If the system asks for a reason (for example because you raised it yourself and your council allows that with a reason), type it and select **Approve with this reason**.
4. Select **Documents** on the approval in **Approvals** to see the quotes and contracts on the requisition, attached or linked, with links to open them.
5. To refuse it, select **Reject**, fill in **Why is it being rejected?** and confirm. It goes back to the officer who raised it as a Draft, with your reason on it, and they are emailed. No commitment is made.

### Amend a rejected requisition

1. Open the requisition. The reason it was rejected is shown at the top.
2. Change what is needed and select **Save requisition**.
3. Select **Submit** to send it for approval again.

### Turn an approved requisition into a purchase order

1. On an Approved requisition, select **Convert to PO**.
2. Choose the **Supplier** (the suggested supplier is pre-selected where there is one).
3. Select **Create purchase order**. The lines are copied into a new draft purchase order, and the requisition shows as Converted.

### Raise a purchase order directly

1. Go to **Purchase Orders** and select **New purchase order**.
2. Choose the **Supplier**, and enter **Required by**, **Terms (days)** and **Deliver to**.
3. Add the lines with description, quantity, **Unit price** and account.
4. Select **Save draft**.

### Approve and send a purchase order

1. Open the purchase order from **Purchase Orders**.
2. Select **Approve**. If the order is over the second approval amount, it moves to **Awaiting 2nd approval** and a different approver must select **Give 2nd approval**.
3. Once approved, select **Mark sent to supplier** when you have sent it.

### Amend a purchase order

1. Open the purchase order and select **Edit**. It is offered until goods are received or an invoice is matched against it.
2. Make the change and select **Save draft**, then confirm.
3. An approved or sent order returns to Draft and must be approved again. If it was already sent, tell the supplier about the amendment.

### Receive goods

1. Open the purchase order and select **Receive goods**.
2. Enter the **Delivery docket ref** and the quantity received on each line.
3. Select **Record receipt**. The order shows as Part received or Received.

### Match the supplier's invoice

1. Open the purchase order and select **Match invoice → bill**.
2. Enter the **Supplier invoice ref**, **Invoice date** and the quantity being invoiced on each line, and check the **Bill total (incl GST)**.
3. Select **Match & post bill**. This creates a bill in Accounts Payable and releases (liquidates) the commitment against the budget.

### Close or cancel a purchase order

1. Open the purchase order.
2. Select **Close** once everything ordered has been received and invoiced, then **Close the order**. Any commitment still held is released.
3. To stop an order that is no longer needed, select **Cancel**, fill in **Why is it being cancelled?** and select **Cancel the order**. The supplier is not told by the system, so tell them yourself.

### Run a quotation or tender

1. Go to **Tenders & Quotes** and select **New tender / quote**.
2. Enter the title, **Method** (Quotation, Selective tender, Open tender or Expression of interest), **Estimated value**, **Close date** and **Category**, then select **Create**.
3. Open it and record each submission under **Responses received**: choose the **Supplier**, enter the **Amount** and select **Add response**.
4. File the request for tender, evaluation and submissions under the tender's documents.
5. To award, select **Award** beside the winning response. A contract is created in the **Contracts Register** automatically.

### Keep the contracts register

1. Go to **Contracts Register** to see each contract's Contractor, Value, Start, End and **GIPA** flag.
2. Tick **GIPA-publishable only** to list just the contracts that must be published.
3. To record a contract that did not come through a tender, select **Add contract**, enter the title, **Contractor**, **Value** and dates, and select **Save**.

### Check budget availability

1. Go to **Budget Availability** to see, for each expense account in the current year, the budget, actual spend, what is committed on open orders and what is available.

## Rules the system enforces

- A Draft, Submitted or Approved requisition can be edited. Editing a Submitted or Approved one returns it to Draft and takes it out of Approvals. Only a Draft can be submitted. A Converted requisition is changed on its purchase order.
- A rejected requisition goes back to the officer who raised it as a Draft, with the reason, and they are emailed. Rejecting one that is waiting in Approvals declines it there as well.
- Only a Submitted requisition can be approved. A Submitted or Approved requisition can be rejected. A Converted requisition cannot be cancelled. Cancelled requisitions stay on the register and cannot be reinstated.
- Only an Approved requisition can become a purchase order.
- A purchase order needs a supplier and at least one line. A Draft, Awaiting 2nd approval, Approved or Sent order can be edited until goods are received or an invoice is matched against it; editing an approved or sent order returns it to Draft.
- A linked document must be a document in this system, a Content Manager record number or a web address starting with https:// or http://.
- A purchase order above the **Requisition required over** amount must be raised from an approved requisition.
- A purchase order above the **Second approval over** amount needs a second, different approver. The person who raised the order cannot give the second approval.
- By default, whoever raised a requisition or order cannot approve it. Your council may allow one officer to do both, but only with a recorded reason.
- Your approval is checked against your position's purchase delegation. If the value is over your limit the approval is refused (and you are told which position can approve it), unless your council has chosen to warn rather than refuse.
- If your council has ticked **Block approving a purchase order that would exceed the available budget**, an order that would take an account over its available budget cannot be approved.
- Only an Approved order can be sent. Goods can only be received against an Approved or Sent order, and you cannot receive more than was ordered on a line.
- Only received but not yet invoiced quantities can be matched. The invoice supplier must match the order's supplier, and the invoiced price cannot exceed the order price by more than the **Invoice match tolerance (%)**.
- A part-invoiced order cannot be cancelled. Close it instead.
- An awarded tender cannot be edited or have its status changed, and a tender can only be awarded once.
- An award at or above the s55 tender threshold that was sourced by quotation is refused, because a formal open or selective tender is required. It can only be overridden with a recorded reason, and is then shown as an s55 override.
- Contracts at or above the GIPA threshold are flagged for publication.
- Approving, rejecting, awarding, matching an invoice and changing the settings all need the "Approve purchase orders" permission.

## For administrators

- **Procurement Settings** (Procurement controls) holds:
  - **Requisition required over ($)**
  - **Second approval over ($)**
  - **Invoice match tolerance (%)**
  - **Default supplier terms (days)**
  - **Block approving a purchase order that would exceed the available budget**
  - Select **Save settings**. Only officers with approval rights can change them.
- Who may approve is set in the approvals settings under People & Payroll: **Raising and approving** (two people, or one officer with a recorded reason) and **Purchase delegation limits** (refuse, or warn and record). Each position's purchase limit comes from the organisation structure.
- Permissions are under "Procurement & Purchasing" in **Administration**, **Users & Roles**: Read only, Read & add / edit, Read, add / edit & delete or Administrator, plus the extra tick **Approve purchase orders**.
- Suppliers are the creditors kept in Financials, Accounts Payable.

## Frequently asked questions

**Q:** Why can't I approve a requisition I raised?
A: By default the person who raises a request cannot approve it. If your council allows one officer to do both, you will be asked for a reason.

**Q:** My approval was refused with a message about my delegation. What now?
A: The value is above your position's purchase limit. The message names the position that can approve it. Ask that person, or someone above them.

**Q:** Why is my purchase order showing "Awaiting 2nd approval"?
A: Its value is above the **Second approval over** amount. A different approver must open it and select **Give 2nd approval**.

**Q:** I tried to raise a purchase order directly and was told it needs a requisition. Why?
A: Orders above the **Requisition required over** amount must come from an approved requisition. Raise and approve a requisition, then use **Convert to PO**.

**Q:** Can I edit an order after it has been approved?
A: Yes, until goods are received or an invoice is matched against it. Select **Edit**. It returns to Draft and must be approved again.

**Q:** My requisition was rejected. Do I start again?
A: No. It is back with you as a Draft with the reason on it. Amend it and submit it again.

**Q:** The quote is already in Content Manager. Do I attach it again?
A: No. Use **+ Link an existing document** and find it by its title, or enter its record number.

**Q:** The supplier delivered only part of the order. What do I do?
A: Use **Receive goods** and enter only what arrived. The order shows as Part received and you can receive the rest later.

**Q:** The invoice is a little higher than the order. Will it match?
A: Only if the difference is within the **Invoice match tolerance (%)** set in Procurement Settings. Otherwise it is refused.

**Q:** Does cancelling an order tell the supplier?
A: No. The order is marked Cancelled and its commitment released, but you need to tell the supplier yourself.

**Q:** What does Total committed mean?
A: It is the money reserved against the budget by open purchase orders that has not yet been invoiced. Select the tile to see every commitment behind it.

**Q:** When is a formal tender required?
A: At or above the s55 tender threshold. If the estimated value is at or above it and you choose Quotation, the screen warns you, and an award sourced by quotation at that value is refused unless overridden with a reason.

## Related

- [Financials](finance.md)
- [Contract Management](contracts.md)
- [Stores and Inventory](stores.md)
- [Job Costing](jobs.md)
- [Assets](assets.md)

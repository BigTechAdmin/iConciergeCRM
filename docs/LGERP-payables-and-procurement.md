# Accounts payable and procurement (M09)

Migrations 0381 and 0382. Tests: `db/apcontroltest.js`, `db/procurelifetest.js`, with `db/aptest.js` and `db/procurementtest.js`.

## Suppliers (WP05.02, WP05.06, WP05.07, WP05.08, WP05.25)

**Checked at entry.** An ABN is checked against the ATO check digit test when it is entered, so a mistyped ABN is caught before the supplier is saved. A BSB must be six digits and an account number five to nine. BPAY suppliers need the biller code and reference. ABN Lookup itself needs the internet and a council GUID, so it is a check the officer runs rather than a gate on saving.

**Flags.** A supplier can be flagged as:

- an Aboriginal or Torres Strait Islander business;
- local or out of region (set on the supplier, or worked out from the council's list of local postcodes);
- subject to contractor superannuation;
- any flag of the council's own (social enterprise, Australian disability enterprise, small business, and so on).

**Status.** A supplier is active, inactive (out of the lists and no new bills or orders) or closed (no bills, orders or payments). Making a supplier inactive or closed needs a reason.

**Payees who are not suppliers.** A staff member being reimbursed, a customer being refunded or a one-off payee is a creditor of a different type. They go through the same approval, payment run, remittance and bank file. Supplier spend reports leave them out, and staff payees are not TPAR reportable.

**Insurances and licences.** When an order is approved, the supplier is checked against the contractor compliance register. Where the council has set compliance to block orders, an order against a supplier without its mandatory documents is refused unless the approver gives a reason, which is kept on the order. Otherwise the approver is warned.

## Bills (WP05.01, WP05.04, WP05.05, WP05.09, WP05.23, WP05.24)

**Approval.** With bill approval switched on (Payables Settings), a bill entered by one officer waits for a second officer to approve or decline it. A declined bill is cancelled and its journal reversed, with the reason. Every step is kept with who and when. Bills waiting for approval are left out of payment runs and cannot be paid.

**Checks.** The same supplier invoice number twice for one supplier is caught (ignoring spaces, dashes and case); a genuine second invoice with the same number needs a reason. GST is checked against each line's GST code: none on a GST-free line, and one tenth of the net on a taxable line. The GST total on the invoice must agree with the lines.

**What the bill records.** Whether the invoice was issued to the council, the labour on each line (what contractor super is worked out on), and coding to a job, plant item or stock item.

**Capture.** An emailed invoice (pasted) or a PDF with a text layer is read for:

- the supplier, by ABN;
- the invoice number;
- the PO number (found on the register where it exists);
- the date, total and GST;
- whether it was issued to the council.

The officer checks the bill and enters it, and the file is attached to the bill as the electronic copy.

**Scanned invoices (OCR).** A scan, whether a PNG, JPEG, BMP or WebP image or a PDF whose pages are images with no text layer, is read by optical character recognition and the same fields are picked out of what it reads. The engine is Tesseract, the open source OCR engine maintained for many years by Google, compiled to WebAssembly (tesseract.js, Apache-2.0) so it runs inside LGERP's own server process:

- The image never leaves the council's server. The English language model ships in the package (MIT licence) and is read from disk; the engine is never pointed at the internet, and its model cache is switched off.
- Nothing is written to disk and nothing is logged; the image goes in as bytes in memory and the text comes back the same way.
- It runs in a worker thread, one scan at a time, with a 15 MB size limit and a 90 second time limit, so a hostile or enormous file cannot hold the server up. The worker stops after five idle minutes.
- The file is recognised by its contents, not its name, so an executable renamed to .png is refused.
- The screen says the fields came from a scan and how sure the engine was. Below 70 per cent it asks the officer to check every field against the image.

Scans read best at 300 dpi, in black and white or greyscale. Nothing is saved until the officer checks the bill and enters it, exactly as for an emailed invoice. Both components are listed in SBOM.json with their licences.

**Import.** Recurring bills (telecommunications, fuel) load from a CSV, one row at a time. A row that cannot be posted is listed with the reason (unknown creditor, a duplicate invoice number, an unreadable date) and the rest still load.

**Matching.** One supplier invoice can be matched against lines of several orders for that supplier, with the received-before-invoiced rule and the price tolerance on every line. An officer with recode authority (`procurement.recode`, or `finance.edit`) may correct the account, the GST code or the GST amount carried from the order, giving the reason. Each correction is kept with who made it.

## Payments (WP05.10, WP05.11, WP05.20, WP05.21)

**Methods.** A payment can be made by EFT, cheque, BPAY, direct debit or credit card.

**Run files.** Each payment run gives:

- a CSV bank file with the EFT payments (BSB, account and name) and the BPAY payments (biller and reference);
- the ABA file as before.

**Remittances.** Remittance advice for a run is emailed to every supplier with an address, and the suppliers without one are listed.

**Failed payments.** A payment the bank rejected is cancelled with the reason. Its journal is reversed, the bills it paid go back to unpaid and the supplier owes the amount again. A payment already reconciled to the bank statement cannot be cancelled.

**Bank details report.** Supplier bank details are a restricted report. It needs the `finance.bank_details` permission, which an ordinary AP officer does not hold.

## Reports (WP05.02, WP05.03, WP05.14 to WP05.19, WP05.27, WP05.31)

**Creditor reports:**

- the trial balance for any period (opening, billed, paid, adjusted, closing), against the creditors control account;
- open items as at any date;
- active creditors, with the date each was last used (latest bill, payment or order);
- spend by supplier flag and by category, with the local share;
- contractor superannuation and the clearing house file;
- staff reimbursements for a period.

**Contractor superannuation.** Super is the council's rate (12% by default) on the labour part of contractors' bills, counted when the bill is paid. The clearing house file follows the SuperStream Alternative File Format column order. This layout is a proposal, to be confirmed with the council's clearing house before first use.

**Procurement reports:**

- retrospective orders (an invoice dated before its order);
- order to invoice variance, with ordered, received and invoiced values;
- every order with its invoices;
- open orders, filtered to capital or operating (from the account type of the line or its job);
- goods received not invoiced, against the open commitments in the ledger;
- orders raised and invoices entered and paid, by job and by RFT;
- the conflict of interest declarations.

## Requests for quote, panels and tenders (WP05.12, WP05.13, WP05.29, WP05.30)

**Quote bands.** The purchasing policy's quote bands are seeded with the WA tender threshold ($250,000 and over, Local Government (Functions and General) Regulations 1996 r.11) and a typical policy below it:

- one quote up to $5,000;
- two written quotes from $5,000;
- three written quotes from $50,000.

These are a proposal for the council to confirm against its own policy.

**Setting up an RFQ.** An RFQ in the quotes and tenders register is given:

- the items asked for;
- the evaluation criteria and their weights, which add to 100;
- the suppliers to invite, chosen by hand or as every current member of a pre-qualified panel.

Each supplier with an email address is sent the request.

**Evaluating.** Each quote is priced per item and scored 0 to 10 against each criterion. The evaluation ranks the quotes by weighted score and says whether the quotes received meet the policy band. The accepted quote becomes a draft purchase order with each item at the quoted price, and the RFQ is marked awarded with the order on it.

**Outside the policy.** Proceeding outside the policy needs a reason, which is written on the order and marks the procurement non-compliant. An order made from an accepted quote needs no separate requisition, because the RFQ is the sourcing record.

**Tenders.** Tender advertising and electronic submission are not built: they would put something on the public internet, which LGERP does not do. They are left to the council's e-tendering portal. The evaluation scoring above applies to tenders as well as RFQs.

## Conflict of interest (WP05.28)

The officer raising an order declares whether they have a conflict of interest with the supplier, and gives the details when they do. Where the council requires it (Procurement Settings), an order cannot be raised without the declaration. The declarations are a report, with conflicts first.

## Contract KPIs (WP05.26)

A contract can have its own measures: a name, a target, a unit, whether higher or lower is better, and a weight. Results are recorded by month or quarter, each judged against its target, and each period is scored by weight.

## Expense claims (WP05.22)

An approved reimbursement claim from the HR forms becomes a bill to the staff member, using their bank details from their employee record, and is paid in the next payment run. A claim is passed to accounts payable once.

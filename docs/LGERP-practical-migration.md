# Moving a council from Practical to iConciergeCRM

For a council running Practical (the council system Civica has owned for many years), first for Lockhart Shire Council's demonstration. Build 56.

There is no Practical extract specification in this build. Practical's own table and column names have not been seen, so there is no automatic Practical mapper. Instead, the council (or BTC) exports each register from Practical to a spreadsheet and loads it through **Administration, Set Up Your Council**. Every step there offers a template, accepts your own column names and asks you to match each one to ours, shows a preview before anything is written, lists errors by row, and can be reverted. When a real Practical extract arrives, the column matches made the first time are kept, so the second load is quicker.

## 1. A council of its own

The council's data goes into a new, empty council, never into the demonstration council and never into another council's database.

```
DATABASE_URL=postgres://<admin user>:<password>@<server>/postgres \
  node db/create-council.js --code LOCKHART --name "Lockhart Shire Council"
```

The tool refuses to touch a database that already exists. It creates `lgerp_lockhart`, runs every migration, loads the reference lists only (lookups, public holidays, standard settings, with no demonstration customers, properties, rates or requests), sets the council's code and name, and puts the administrator account under a forced password change. It prints the line to add to `TENANT_REGISTRY` in the server's `.env`. Restart the API and check `/health`.

Then, signed in to the new council: **Administration, Council Identity** (logo, address, ABN), and **Administration, Modules** (switch off what the demonstration will not show).

## 2. What to export from Practical, and the order to load it

Load in this order. Each step depends on the ones above it.

| Order | Set Up Your Council step | What to export from Practical | Notes |
|---|---|---|---|
| 1 | Chart of Accounts | The general ledger account list | Keep the council's own account numbers. |
| 2 | Organisation Units, Positions, Purchase Delegation Limits | The organisation structure and delegations | Needed before anything can be approved. Can be typed for a demonstration. |
| 3 | Suburbs, Streets | The street and locality register | Streets must exist before properties. |
| 4 | Properties | The property (parcel) register | Include the property number Practical uses; it is the link for everything after. |
| 5 | Land Valuations | Valuer General valuations by property | Base date and valuation. |
| 6 | Customers | The name and address (ratepayer) register | Use Properties Owned and Ratepayer For to link each person to their properties. |
| 7 | Property Ownership & Roles | Ownership history, shares, start and end dates | Only where the customer file's two columns are not enough. |
| 8 | Rate Assessments & Balances | The rate roll with each assessment's balance | Keep Practical's assessment numbers: they are on notices, BPAY references and direct debits. |
| 9 | Aged Rate Arrears | Arrears by year | So interest and recovery work from the right ages. |
| 10 | Sundry Debtors, Creditors | Debtor and creditor masters with open balances | Opening balances post a balanced journal. |
| 11 | Fees & Charges | The council's fees and charges schedule | |
| 12 | Fixed-Asset Register | Assets with cost, accumulated depreciation and life | |
| 13 | Service Request History, Notes | Customer requests and their actions | |

The Verify step at the end ties the rates, debtors, creditors and asset sub-ledgers to the opening trial balance. Do not show the system to the council until it agrees.

## 3. Residents' personal information

A demonstration on real data holds real residents' names, addresses, phone numbers and email addresses. Before any of it is exported from Practical, agree with the council in writing what will be held, where, for how long and who may see it, and record the dataset in BTC's information asset register. The council's privacy officer may prefer real properties, assessments and accounts with people's names and contact details replaced. Email and SMS stay switched off on a demonstration council, and a test or demonstration environment cannot contact anybody outside the server's own network.

## 4. When a real Practical extract arrives

Send a sample of each file (with names and contact details removed). The column matches can then be written into the step templates, so each register loads without matching by hand.

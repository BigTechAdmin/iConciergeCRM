# Water Billing: user manual

The Water Billing module runs the council's water supply accounts: who is supplied, which meters they have, the readings taken from those meters, and the bills raised for each period. It also handles payments and adjustments on water accounts, consumption alerts to households, and the recovery of overdue water debts. Water billing officers, meter readers and the finance team use it; meter readers mostly work in **Readings**, billing officers in **Billing Runs** and **Bills**, and revenue staff in **Arrears & Recovery**.

## Getting there

Open **Water Billing** in the left-hand menu. It contains:

- **Dashboard**: accounts, meters, money owed, overdue bills, readings in exception, consumption billed over the last 13 months and recent billing runs.
- **Accounts**: the water account register.
- **Readings**: meter readings, exceptions and reading imports.
- **Billing Runs**: preview, raise and post a billing period.
- **Bills**: every water bill raised.
- **Consumption Alerts**: alerts sent to households about high use or possible leaks.
- **Arrears & Recovery**: aged debt and recovery steps.
- **Schemes & Tariffs**: water schemes and each year's tariff.
- **Settings**: alert and recovery thresholds, and the state return.

## Everyday tasks

### Find a water account

1. Choose **Water Billing > Accounts**.
2. Type in **Search** (account number, payer, assessment or address).
3. Narrow the list by scheme (**Every scheme**) or status (**Any status**, **Active**, **Inactive**, **Disconnected** or **Closed**).
4. Press **Open** on the account you want.

### Open a new water account

1. On **Accounts** press **New water account**.
2. Under **Property supplied**, start typing an address or property number and pick the property. The account is opened against that property's rate assessment, which is who the bill goes to.
3. Choose the scheme, and enter a **Unit or tenancy** if one lot has several supplies.
4. Choose **Notices by** (**Post**, **Email** or **Both**), the supply type, the **Connected** date and any **Notes**.
5. Press **Save**.

### Add or replace a meter

1. Open the account and press **Add a meter**.
2. Enter the **Meter number** and choose **Read by hand** or **Smart meter**. Add the **Make**, **Model**, **Size (mm)**, **Dial digits**, **Multiplier**, **Installed** date and **Where it is**. For a smart meter, add the **Platform** and **Platform reference**.
3. Press **Save**.
4. To swap a meter, press **Replace** beside it. Enter the **Final reading on the old meter**, the **Replaced on** date, the **New meter number** and its **Starting reading**, then press **Replace the meter**.

### Record a meter reading

1. Open the account and choose the meter, or start from **Readings**.
2. Under **Record the reading**, enter **What the dial read** (the reading, not the consumption).
3. Choose **How** (**Read** or **Estimated**) and who it was **Read by**.
4. Press **Save**. If the reading looks wrong, it is held as an exception for an officer to look at.

### Import a reading file

1. Choose **Water Billing > Readings** and press **Import a reading file**.
2. Paste or load the file. It needs a reading date column and a reading column, with the column names on the first line.
3. Press **Import readings**. The result shows how many readings were accepted, how many were unmatched, and how many were held as exceptions.

### Resolve a reading exception

1. On **Readings**, choose **Exceptions only**.
2. Press **Resolve** on a reading.
3. Choose the answer: **Accept it as read, the consumption is real**, **Correct the reading**, **Replace it with an estimate** or **Discard it, the meter or the read was wrong**.
4. Enter the corrected or estimated reading if asked, and the reason in **Why**.
5. Press **Resolve it**. The record shows who decided.

### Run a billing period

1. Choose **Water Billing > Billing Runs** and press **Bill a period**.
2. Enter the **From** and **To** dates of the period, the **Due** date, the scheme (or **Every active scheme**) and the **Cycle** (for example quarterly, **Annual reconciliation**, **Bulk supply** or **One off**).
3. Press **Preview**. Every bill is calculated but nothing is written, so you can see any refusals and the totals first.
4. When the preview is right, press **Raise the bills**.
5. Open the run and press **Post to the ledger** to post its journal to the scheme's fund.

### View, print or cancel a bill

1. Choose **Water Billing > Bills**.
2. Open a bill to see its opening and closing readings, consumption, access and excess charges.
3. Press **Print** or **Download PDF**.
4. To cancel a bill raised in error, choose **Cancel the bill** and give a reason. The charge is reversed off the account.

### Take a payment or adjust an account

1. Open the account and press **Take a payment or adjust**.
2. Choose **What this is**: **Payment**, **Write-off**, **Adjustment**, **Refund** or **Interest**.
3. Enter the amount, the **Method** (for example BPAY, EFTPOS, cash or direct debit) and a **Reason**.
4. Press **Post it**. Money is taken on the account rather than on a bill, and is allocated to the oldest bill first.

### Check consumption alerts

1. Choose **Water Billing > Consumption Alerts** to see alerts sent and what they were about.
2. Press **Check the last 60 days of readings** to raise any alerts that are due.
3. Alerts are only sent when **Send consumption alerts** is switched on under **Settings**.

### Follow up overdue water accounts

1. Choose **Water Billing > Arrears & Recovery**. The aged debt shows **Current**, **1 to 30 days**, **31 to 60**, **61 to 90** and **Over 90**.
2. Find the account in the list of candidates and press **Record a step**.
3. Choose **The step**: **Reminder**, **First notice**, **Final notice**, **Approval sought**, **Legal action**, **Referred to an agent** or **Withdrawn**, and add a **Note**.
4. Press **Record it**.

## Rules the system enforces

- A water account needs a scheme and a property with a rate assessment.
- A meter needs a meter number, and a replacement meter needs its own number. A meter already removed cannot be replaced again.
- A reading needs the meter and the reading. One import can hold up to 20,000 readings.
- Resolving an exception needs a reason, and a correction needs the corrected reading.
- A billing run needs a period with an end date after its start, and at least one active scheme.
- A billing run is refused while readings in that period are still held as exceptions.
- A billing run is refused if that year's tariff has not been confirmed for a scheme in the run.
- A tariff cannot be confirmed without a charge, a revenue account and an excess rate or tiers. Editing a confirmed tariff withdraws the confirmation.
- Only the last tier of a tariff can be open ended, every tier needs a rate, and a tier cannot end before it starts.
- A run can only be posted to the ledger once, and only if it billed something.
- Cancelling a bill needs a reason. A bill that is already cancelled cannot be cancelled again.
- An adjustment or write-off needs a reason.
- Recovery cannot escalate on an account with an active payment arrangement. The step is recorded as held instead.
- Legal action needs the General Manager's approval first. Record **Approval sought**, then record the approval before the legal step.
- Your role decides what you can do. Billing runs and cancelling a bill need **Billing runs and cancelling a bill**; payments and adjustments need **Receipting on a water account**; recovery needs **Water debt recovery**. Meter readers can do their work with read and edit access alone.

## For administrators

- **Schemes & Tariffs**:
  - Press **New scheme** and enter the **Code** (it appears on the bill and in the state return), **Name**, **Fund** (**Water fund**, **Sewer fund**, **Domestic waste fund** or **General fund**) and **Billing cycle** (**Monthly**, **Quarterly**, **Four monthly**, **Half yearly** or **Annual**).
  - Press **New tariff** for one scheme and one **Financial year**. Enter the **Access charge per cycle**, **Allocation for the year (kL)**, **Flat excess rate per kL** or **Tiers** (**From (kL)**, **To (kL)**, **Rate per kL**), and the **Revenue account**.
  - Press **Confirm** on the tariff before it can be billed.
- **Settings**:
  - **Send consumption alerts**, **High use is this many times usual** (must be more than 1), **A leak flows at least this many kL a day** and **Hold a reading over this many kL for review**.
  - **Recovery candidate after this many days**.
  - **The state return**: **Utility code**, **Contact** and **Contact email**, then choose the **Year to extract** and press **Download the SWIM extract**.
  - Press **Save settings**.
- In **Users & Roles**, the **Water Billing** row sets each role's level and the extra ticks **Billing runs and cancelling a bill**, **Receipting on a water account** and **Water debt recovery**.

## Frequently asked questions

**Q:** Why did my billing run refuse to start?
A: Usually because readings in the period are still held as exceptions, or the year's tariff has not been confirmed for a scheme. Resolve the exceptions on **Readings** and confirm the tariff on **Schemes & Tariffs**.

**Q:** Can I see the bills before they are raised?
A: Yes. **Preview** calculates every bill and writes nothing. Raising the bills cannot be undone with a button, so always preview first.

**Q:** Why was a reading held as an exception?
A: It failed validation, for example it jumped further than the review threshold set under **Settings**. An officer must accept, correct, estimate or discard it.

**Q:** Who receives the water bill?
A: The ratepayer on the property's rate assessment.

**Q:** The meter has been replaced. Do I need the old meter's final reading?
A: Yes. It is required, because without it the consumption up to the change would be a guess.

**Q:** How do I take a payment against a particular bill?
A: Payments are taken on the account, not the bill, and are allocated to the oldest bill first. Open the account and press **Take a payment or adjust**.

**Q:** Why are no consumption alerts going out?
A: Alerts are switched off until someone turns on **Send consumption alerts** under **Settings**.

**Q:** I tried to send a final notice but it was recorded as held. Why?
A: The account is on an active payment arrangement, so recovery does not proceed.

**Q:** Can I take an account straight to legal action?
A: No. Legal action needs the General Manager's approval to be recorded first.

**Q:** I changed a figure on a confirmed tariff and now billing refuses. Why?
A: Editing a tariff withdraws its confirmation. Check the figures and press **Confirm** again.

## Related

- [Rates](rates.md)
- [Properties, Streets and Suburbs](property.md)
- [Customers](customers.md)

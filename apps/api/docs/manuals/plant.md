# Plant and Fleet: user manual

Plant and Fleet manages the council's own machines and vehicles and the ones it hires. It records what each machine is, what it is charged out to jobs at, its meter readings and service regimes, the fuel that goes into it and the fuel tax credits the council can claim back. It also costs timesheets across jobs and machines, compares what each machine costs against what it recovers, and takes a machine off the road or records its disposal. Plant officers, workshop supervisors, works costing officers and finance officers who lodge fuel tax credits use it.

## Getting there

Open **Plant and Fleet** in the left-hand menu. The entries are:

- **Dashboard**
- **Register**
- **Services Due**
- **Timesheet Costing**
- **Charge-outs**
- **Fuel**
- **Fuel Tax Credits**
- **Fleet Performance**
- **Disposals**
- **Groups & Eligibility Codes**
- **Plant and Fleet Settings**

## Everyday tasks

### Read the dashboard

1. Open **Plant and Fleet**, **Dashboard**. Tiles show **In service**, **Hired**, **Services due**, **Charge-outs not posted**, **No charge-out rate**, **Litres this year**, **Owned with no fixed asset** and **Disposals waiting on the asset register**.
2. **Where recovery is furthest behind cost** lists the machines whose recoveries lag furthest behind their cost.
3. Use **Open the register** or **Open the service list** to go straight to those screens.

### Add a machine to the register

1. Go to **Register** and select **New plant item**.
2. Enter **What it is** (for example "Grader, Caterpillar 12M"), **Registration**, group, and whether it is charged by the **Hour** or **Kilometre**.
3. Enter the **Make**, **Model**, **Year** and **Serial number**, the fuel type, and the classification the operator must hold.
4. Choose the **Fuel tax credit eligibility** code.
5. If the machine already has hours or kilometres on it, enter the **Opening meter reading**.
6. For a hired machine, choose the **Hire supplier** and hire details.
7. Select **Save**. Each new machine gets its own maintenance job, so its running costs are a general ledger figure.

### Work with a machine's record

1. In **Register**, search by plant number, name, registration, make or model, filter by group or **Status**, and select the machine (or **Open**).
2. The record shows **Lifetime cost** and **Lifetime recovery**, **Hire** details, **The fixed asset behind it**, **Charge-out rates**, **Meter readings**, **Services**, **Tools and equipment on it**, **Charge-outs**, **Fuel**, and **Who and where**.
3. To change the charge-out rate, select **Set a new rate**, enter **Takes effect from**, the rate per hour or kilometre, any **Standing charge a day**, and the **Income account the recovery credits** (or **Use the plant group's account**), then save.
4. To record a meter reading, select **Record a reading**, enter **What the meter read** and where it came from (Read by hand, At a service, Off a fuel docket, Off a timesheet or Imported).

### Set up and record services

1. On the machine's record, under **Services**, select **Add a regime**.
2. Enter a **Name** (for example "250 hour service"), and **Every, in days** and/or **Every, in hours or kilometres**.
3. Enter the last service details, **Meter at the last service**, and how far ahead to warn (**Warn this many days ahead**, **And this many hours or kilometres ahead**).
4. When a service is done, select **Serviced** on the regime and confirm with **Record the service**. The regime resets from today.
5. Go to **Services Due** to see every regime across the fleet. Set **Look ahead, in days** and switch between **Due or overdue**, **Cannot be told** and **Every regime**.

### Keep the tools register

1. On the machine's record, under **Tools and equipment on it**, select **Add a tool** and enter the tool, serial and how many.
2. To audit, select **Do an audit**, enter **Who did it** and **When**, mark each tool as **Present**, **Missing**, **Damaged** or **Retired**, and select **Record the audit**.

### Cost a timesheet to jobs and machines

1. Go to **Timesheet Costing**. Timesheets from the last eight weeks are listed with **Week ending**, **Who**, **Costing lines**, **With plant** and **Already posted**.
2. Open a timesheet. For each day, select **Code this day to a job**, choose the job, enter **Hours of labour** and/or the **Plant used** with its units, and the classification the operator held.
3. Under **The recovery**, select **Work out what would post** to preview the plant and labour amounts.
4. Select **Post the recoveries**. Two journals are written, one for plant and one for labour. Lines that cannot be costed are listed and left alone.

### Record and post charge-outs

1. Go to **Charge-outs**. Filter by **Everything**, **Not posted**, **Posted** or **Cancelled**.
2. For a machine that ran without a timesheet, select **Record a charge-out**, choose the machine, the **Job it is charged to**, the date and the hours or kilometres, and save. The rate that applied on that date is used.
3. Select **Post** (the button shows how many charge-outs are waiting, for example "Post 4 charge-outs") and confirm with **Post the batch**. One journal debits each job and credits the plant recovery account.
4. To cancel a charge-out, select **Cancel** on its row and give a reason. A posted charge-out is reversed by a journal, not deleted.

### Record fuel

1. Go to **Fuel** and select **Record a fuel issue**.
2. Choose the machine, enter **Issued on**, the litres, the value, the source (Council bowser, Fuel card, Supplier delivery, From stores or Transferred from another machine), the docket, and the **Meter when filled**.
3. Choose the **Eligibility code**, or leave **The machine's own code**.
4. Save. The meter reading is recorded too. Recording fuel does not post anything, because the expense is already in the ledger from the supplier's invoice.

### Claim fuel tax credits

1. Go to **Fuel Tax Credits**.
2. Enter **Period from** and **Period to** and select **Work out the entitlement**. Litres are valued at the rate that applied on the day of each issue.
3. Select **Save it as a draft claim**.
4. Under **Claims**, use **Download the working** to keep the calculation.
5. When the claim goes on the business activity statement, select **Mark lodged**, enter the **Activity statement reference**, and confirm with **Mark it lodged**.

### Take a machine off the road, bring it back, or dispose of it

1. Open the machine and select **Take it off the road**, then **Decommission**. It stops being charged out or offered on timesheets, its services stop, unposted charge-outs are cancelled and the decommissioning checklist is created.
2. Tick off the **Decommissioning checklist** as tasks are done.
3. To return it, select **Bring it back into service**, fill in **Why is it coming back?** and select **Bring it back**.
4. To dispose of it, select **Record a disposal**, choose **How it was disposed of** (Auction, Tender, Trade in, Private sale, Scrapped, Transferred or Written off), enter the price, purchaser and reference, and select **Record it**.
5. If there is a fixed asset behind it, go to **Disposals**, and once the asset has been written off in Assets, select **Mark the asset register done** and confirm with **Yes, it is done**.

### Review fleet performance

1. Go to **Fleet Performance** to compare each machine's cost (from its maintenance job) with what has been recovered, per hour or kilometre, with litres a unit.

## Rules the system enforces

- A plant item needs a name. Each machine is charged by one basis only, hours or kilometres.
- Hired plant cannot be linked to a fixed asset.
- The status cannot be changed on the edit form. Taking a machine off the road and disposing of it are separate actions with their own records.
- Nothing is charged at a guessed rate. A machine with no rate effective on the day cannot be charged out, and a machine that is decommissioned or disposed of is not charged out at all.
- A costing line must book hours, plant use, or both. A line that books neither is refused. A line a recovery has already been posted from cannot be removed.
- Cancelling a charge-out needs a reason. A posted charge-out is reversed by journal.
- A service regime needs a name and at least one interval (days, or hours or kilometres). Without a last service and meter reading, it shows as "Cannot be told" rather than not due.
- A tools audit needs the name of who did it.
- Fuel cannot be issued to a disposed machine.
- Only one fuel tax credit claim per period. A lodged claim cannot be edited. Rates are cents per litre and cannot be negative.
- Bringing a machine back into service needs a reason, and only a decommissioned machine can be brought back.
- A sale price cannot be negative. A machine scrapped or written off with money against it needs a note explaining the proceeds.
- Marking the asset register done records the hand-off only. It does not write the asset off; that is done in Assets.
- Setting charge-out and fuel tax credit rates, and posting recoveries and lodging fuel tax credit claims, need their own permissions.

## For administrators

- **Groups & Eligibility Codes**:
  - **Plant groups**: select **New group** and set the code, name, **Cost element**, **Account a charge-out credits**, **Account the machine's own costs collect in** and **Order**. A machine inherits its group's charging basis and accounts.
  - **Fuel tax credit eligibility codes**: select **New eligibility code**, enter the code and name (in the words the ATO uses), and whether credit is claimable. Use **New rate** to add an effective-dated rate in cents a litre. **Rate history** shows past rates.
- **Plant and Fleet Settings**: **Commissioning notice goes to**, **Look ahead for services, in days**, **Litres an hour worth a second look** and the **Decommissioning checklist**. Select **Save settings**.
- Permissions are under "Plant & Fleet" in **Administration**, **Users & Roles**, with the extra ticks "Set charge-out and fuel tax credit rates, and the asset hand-off" and "Post plant and labour recoveries, and lodge a fuel tax credit claim".

## Frequently asked questions

**Q:** Why can't I charge a machine out to a job?
A: Either it has no charge-out rate effective on that date, or it has been decommissioned or disposed of. Check **Charge-out rates** on the machine's record.

**Q:** The operator ran the grader for six hours but worked eight on the job. Is that a problem?
A: No. Labour hours and plant units are recorded separately on the costing line and do not have to match.

**Q:** Why are two journals posted from one timesheet?
A: One is for plant and one is for labour, so job reports can tell the two apart.

**Q:** Does recording fuel post to the ledger?
A: No. The cost is already in the ledger from the supplier's invoice. Fuel issues record the litres for fuel tax credits and performance reporting.

**Q:** A quarter crosses an ATO rate change. Which rate is used?
A: Each issue is valued at the rate that applied on the day the fuel was issued, so the claim uses both rates.

**Q:** Why does a service show "Cannot be told"?
A: The regime does not have enough recorded against it (such as the last service date or meter reading) to forecast when it is due.

**Q:** Can a decommissioned machine come back?
A: Yes. Select **Bring it back into service** and give the reason. Decommissioning is not disposal.

**Q:** I recorded a disposal. Is the fixed asset written off?
A: No. Write the asset off in Assets, then mark the hand-off done under **Disposals**.

**Q:** How do I record a hired machine?
A: Add it to the register with its **Hire supplier**. Its hire rate is used as its charge-out rate, and it has no fixed asset behind it.

## Related

- [Job Costing](jobs.md)
- [Assets](assets.md)
- [Stores and Inventory](stores.md)
- [Financials](finance.md)
- [Procurement](procurement.md)

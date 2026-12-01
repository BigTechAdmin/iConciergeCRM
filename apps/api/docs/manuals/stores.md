# Stores and Inventory: user manual

Stores and Inventory looks after everything the council holds in a store, a bulk tank or on a machine: what it has, what it is worth, and what has gone out to which job. Storemen use it at the counter to issue stock and take returns, receipt deliveries, count the shelves and move stock between locations. Works and finance officers use it to load fuel files, check the stock valuation against the general ledger, reconcile receipted and invoiced prices and see what needs reordering. Every figure comes from the stock movement ledger, so the store and the general ledger can always be compared.

## Getting there

Open **Stores and Inventory** in the left-hand menu. The entries are:

- **Dashboard**
- **Catalogue**
- **Issues and Returns**
- **Receipts**
- **Stocktakes**
- **Transfers**
- **Fuel Imports**
- **Stock Movements**
- **Stock Valuation**
- **Stock Cost File**
- **Reorder Report**
- **Units, Categories and Locations**
- **Stores and Inventory Settings**

## Everyday tasks

### Read the dashboard

1. Open **Stores and Inventory**, **Dashboard**. Tiles show **Stock on hand**, **Issued this year**, **Below minimum**, **Issue batches open**, **Issues held**, **Receipts open**, **Stocktakes in progress** and **Fuel files not posted**.
2. If the store does not balance to the general ledger, a warning explains which figures differ. Select **Open the valuation** to investigate.
3. **Below the minimum level** lists items that need ordering, and **The last twelve movements** shows recent activity.

### Add an item to the catalogue

1. Go to **Catalogue** and select **New stock item**.
2. Enter **What it is** (for example "Bolt, M16 x 100 galvanised"), the **Council code** if you keep one, the unit it is **Issued in**, and the category.
3. Choose how it is **Valued at**: **Rolling average**, **Last cost paid** or **Fixed standard cost** (enter the **Standard cost** for the last).
4. Set the **Minimum level**, **Safe level** and **Reorder quantity**, the **Usual supplier** and **Supplier's code**.
5. Choose **Charge issues to**, or leave **Let the job decide**.
6. Tick **This item may go negative** only for a bulk tank that is dipped rather than counted.
7. Select **Save**. Any stock already on hand goes in as the first receipt.

### Look after an item

1. In **Catalogue**, search by item number, name, council code or supplier code, filter by category or **Held at**, and select the item.
2. **Where it is held** shows each location with on hand, average cost, last cost and last counted. Use **Add a location or bin** to set up a bin in advance so the item appears on the count sheet.
3. **Units it can be counted in** lists conversions. Use **Add a unit conversion** to record, for example, that one kilogram of bolts is 6.7 bolts.
4. **Movements** lists every movement against the item.
5. Use **Edit the item** to change details, or **Copy to a new item** to create a similar item (bins and conversions are copied, quantities are not).
6. To change what the item is carried at without moving any stock, select **Adjust value** on a location, enter **Out by how much** (positive writes up, negative writes down) and the reason, then **Post the adjustment**.

### Issue stock and take returns

1. Go to **Issues and Returns** and select **Start an issue batch**.
2. Choose the location the stock comes out of, the job (or **No batch job, each line names its own**), who is taking it, and optionally **For a machine**.
3. If the stock is leaving before the invoice has arrived, fill in **Why it is held** to put the batch on hold.
4. Select **Start the batch**, then **Add a line** for each item: choose the item, enter the quantity and optionally a **Job for this line**, and select **Save the line**. Lines are saved as you enter them.
5. For a return, enter a negative quantity and choose **Returning which issue** so it is priced at what the job was charged.
6. Select **Post the batch** and confirm. One journal charges each job and credits the inventory account.
7. To abandon an unposted batch, select **Cancel the batch** and give a reason. To undo a posted batch, select **Reverse it** and give a reason. To stop chasing a held batch, select **Release the hold**.

### Receipt a delivery

1. Go to **Receipts** and select **New receipt**.
2. Choose the location the stock is arriving **Into**, the purchase order if there is one, and the **Delivery docket** number. Select **Start the receipt**.
3. Add each line with the item, quantity and **Cost each** (what the docket says).
4. Select **Post the receipt** and confirm. The stock is on hand from that moment.

### Do a stocktake

1. Go to **Stocktakes** and select **Generate a count sheet**.
2. Enter **What it covers** (for example "Main store, aisles A to C"), choose the location or **Every location**, the category, and optionally **Bins containing** (for example "A-") to count a few aisles at a time. Set the **Count date** and select **Generate it**.
3. Select **Download the sheet** to count in the aisles.
4. For each line counted, select **Record a count**, enter **What was counted** and **Who counted it**, and select **Record the count**.
5. When finished, select **Post the variance** and confirm. Uncounted lines are left alone, not written off.

### Move stock between locations

1. Go to **Transfers** and select **Move stock**.
2. Choose the item, the sending and receiving locations, the quantity and **Moved by**.
3. Select **Move it**. The move happens straight away and no journal is written.

### Load a fuel file

1. Go to **Fuel Imports** and select **Load a fuel file**.
2. Choose where **Fuel comes out of** (usually the depot tank), **Which item** (usually bulk diesel) and **Which system it came from**.
3. Choose the file or paste it into **The file**, then select **Read the file**. Columns called Plant, Vehicle, Unit or Asset are read as the machine, along with Date, Litres, Odometer and Docket.
4. Open the import. For each row marked **Not recognised**, select **Deal with it** and choose **Map the reference to a machine**, **Correct the date, the litres or the meter**, or **Exclude it from this import**.
5. When every row is dealt with, select **Post the import**.

### Check the valuation and the cost file

1. **Stock Valuation** compares **Quantities on hand, at cost**, **Sum of the movement ledger** and **Inventory account in the ledger**, and shows the value **By location** and **By category**. Select **Download the valuation** for a copy.
2. **Stock Cost File** compares what was receipted with what was invoiced. Set **Received from** and **Received to**, choose what to **Show**, and use **Record the invoice price** to enter **What the invoice charged each**.
3. **Stock Movements** lists every movement ever written, filtered by item, type and dates.

### Reorder

1. Go to **Reorder Report** to see items **Below minimum** and **Below the safe level but above the minimum**, with a **Suggested order** and supplier code.

## Rules the system enforces

- An item needs a name, a unit and a category before anything can be receipted or issued.
- Items are archived, never deleted. An item still holding stock cannot be archived; issue, transfer or write it off first. An archived or inactive item and an inactive location cannot be used.
- Stock cannot go negative unless the item is marked **This item may go negative**. Anything that would take the store negative is refused before the journal is written, so nothing is half posted.
- A posted issue or receipt cannot be edited. An open batch is cancelled; a posted batch is reversed. Both need a reason, and a batch can only be reversed once.
- A batch where every line values at zero cannot be posted.
- A return is a negative quantity on an ordinary line and is priced at what the job was charged, or at the current average if the original issue is not known.
- A receipt cost cannot be negative.
- A count cannot be negative. Uncounted lines are left alone when a stocktake is posted. A posted or cancelled stocktake cannot take more counts.
- A transfer must move stock to a different location.
- A fuel file cannot be posted while any row is unrecognised, or if every row is excluded. A posted import cannot be changed.
- A value adjustment needs an amount and a reason, and both the stores inventory and write-off accounts must be set.
- Movements are never edited or removed.
- Separate permissions are needed to issue and return, to receipt, to adjust (stocktake variance, write-off, value adjustment or reversal), and to configure the store.

## For administrators

- **Units, Categories and Locations**:
  - **Units**: **Add a unit** with a code (for example "M3"), name, **Decimal places** and **Order in the list**. Units can be offered or retired.
  - **Categories**: **Add a category** with a code (for example "ROADMAT"), name, what it **Reports as**, and the **Default account for issues**.
  - **Locations**: **Add a location** with a code, name, kind (Store, Bulk tank or Mobile, on a machine), **Which machine** for a mobile location, and **Address**.
- **Stores and Inventory Settings**: **Stock on hand sits in**, **A stocktake variance goes to**, **Goods received with no order behind them are credited to**, **Chase a held issue after** (days) and **Flag a cost difference over** (per cent). Select **Save the settings**.
- Permissions are under "Stores & Inventory" in **Administration**, **Users & Roles**, with the extra ticks "Issue stock to a job and take a return", "Receipt goods in and post the receipt", "Post a stocktake variance, a write-off, a value adjustment or a reversal" and "Set up units, categories, locations and the stores accounts".

## Frequently asked questions

**Q:** Why was my issue refused?
A: Most often it would take the item below zero at that location. Check the quantity on hand, receipt any stock that has arrived, or issue from another location.

**Q:** How do I record a return from a job?
A: Add a line with a negative quantity to an issue batch and choose **Returning which issue**, so the job is credited at the price it was charged.

**Q:** I made a mistake on a posted issue. Can I edit it?
A: No. Select **Reverse it** with a reason, which puts the stock back at the price it left at, then issue it again correctly.

**Q:** A storeman lost connection halfway through a batch. Is it lost?
A: No. Each line is saved as it is entered, so the batch is still there to finish and post.

**Q:** What happens to items I did not count in a stocktake?
A: They are left alone. Only counted lines are adjusted, so a half-finished sheet cannot empty the store.

**Q:** Why is there no journal for a transfer?
A: The council owns the same stock at the same value, just in a different place, so there is nothing for the ledger to record.

**Q:** The fuel file will not post. Why?
A: At least one row has a plant reference the system does not recognise. Map it to a machine, correct it or exclude it. A mapping is remembered for the same fuel system next time.

**Q:** The store does not balance to the general ledger. What does that mean?
A: **Stock Valuation** names the difference. If the movement ledger and the inventory account differ, a journal was posted to that account from outside Stores.

**Q:** Why isn't an item on the reorder report?
A: An item only appears once it has a minimum or safe level set in the catalogue.

**Q:** The invoice price differs from the docket. Where do I record it?
A: In **Stock Cost File**, using **Record the invoice price**.

## Related

- [Job Costing](jobs.md)
- [Plant and Fleet](plant.md)
- [Procurement](procurement.md)
- [Financials](finance.md)
- [Assets](assets.md)

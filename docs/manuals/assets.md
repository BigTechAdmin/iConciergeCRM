# Assets: user manual

Assets is the council's fixed asset register and strategic asset management toolkit. It records every asset the council owns and depreciates (roads, bridges, buildings, plant and so on) with its cost, accumulated depreciation and carrying amount, and posts capitalisation, depreciation, revaluations, impairments and disposals to the general ledger. It also holds condition assessments, maintenance work orders, the forward works program, levels of service, asset management plans and the Special Schedule 7 report. Asset accountants, asset managers and engineers are the main users.

## Getting there

Open **Assets** in the left-hand menu. The entries are:

- **Dashboard**
- **Asset Register**
- **Renewal Forecast**
- **Deterioration Modelling**
- **Work Orders**
- **Works Program**
- **Work in Progress**
- **Levels of Service**
- **Depreciation Run**
- **Special Schedule 7**
- **Asset Management Plans**
- **Asset Classes**
- **Configure Fields** (only shown to administrators who can configure fields)

## Everyday tasks

### Read the dashboard and drill into a figure

1. Open **Assets**, **Dashboard**. The tiles show the number of assets, **Gross cost**, **Accumulated depreciation** and **Carrying amount**. An **Asset value** card breaks the value down, and a **Ledger reconciliation** card compares the **Register carrying** amount to the **General ledger**.
2. Select **Gross cost**, **Accumulated depreciation** or **Carrying amount** to open the assets behind the figure, with each asset's cost, accumulated depreciation and carrying amount.
3. Select **Download every row (CSV)** to save the list, or **Open where these are worked on** to go to the register.
4. The same figures appear in **Reports** under **Figures and the transactions behind them** as "Assets at carrying amount", "Assets at gross cost" and "Accumulated depreciation by asset".

### Add a new asset

1. Go to **Asset Register** and select **New asset**.
2. Enter the **Name**, choose the **Class**, and enter the **Description**, **Acquisition date**, **Cost**, **Residual** and **Life (yrs)**. You can also record the **Location**, **Condition** (1 to 5), **Replacement cost**, **Latitude** and **Longitude**.
3. Select **Create & capitalise**. The asset is added to the register and its cost posted to the ledger.

### Look after an asset's record

1. In **Asset Register**, select the asset (or **Open** on its row).
2. The asset shows its **Carrying amount**, accumulated depreciation, useful life, fair value and replacement cost.
3. Under **Strategic asset management**, select **Edit** to set **Criticality**, **Target condition**, **Req. maint /yr** and **Actual maint /yr**, then **Save**.
4. Under **Components**, add parts that depreciate separately: enter the **Component** name, **Cost**, **Residual** and **Life (yrs)** and select **+ Add**. With no components, the asset depreciates as a whole.
5. **History** lists every transaction on the asset.
6. Attach photos, valuations or reports under **Documents on this asset**.

### Record a condition assessment

1. Open the asset and go to **Condition assessments**.
2. Enter the date, **Condition** (1 to 5), **Method**, **Rem. life (yrs)**, cost to satisfactory, and **Assessor / notes**.
3. Select **Record**. The asset's condition, backlog, remaining life and last assessed date are updated.
4. To remove an assessment entered in error, select **Remove** and confirm with **Remove the assessment**.

### Revalue, impair or dispose of an asset

1. Open the asset.
2. To revalue, select **Revalue**, enter the **New fair value** and **Date** (the increment is shown), then select **Revalue**.
3. To recognise damage or obsolescence, select **Impair**, enter the **Recoverable amount** or **Impairment amount** and a **Reason** (for example "Flood damage"), then select **Recognise** with the amount shown.
4. To dispose of it, select **Dispose**, enter any **Sale proceeds** and the **Date**, then select **Dispose**. The asset then shows as Disposed.

### Run depreciation

1. Go to **Depreciation Run**.
2. Set **Depreciate up to** and select **Preview** to see the depreciation for each asset.
3. Select **Post depreciation** (the button shows the total). One journal is posted, split by function.

### Build and capitalise work in progress

1. Go to **Work in Progress** and select **+ New WIP asset**. Give it a name (for example "New library extension"). It starts at nil.
2. As costs come in, select the asset and **Add cost**, entering the amount and a description such as "Progress claim 2". Each cost posts to the Work in Progress account.
3. When the asset is commissioned, select **Capitalise**, enter the **Commissioned** date, **Useful life (yrs)** (leave blank for the class default) and condition, then confirm. The asset moves into the register and depreciation begins.

### Raise and track a maintenance work order

1. Go to **Work Orders** and select **+ Raise work order**.
2. Choose the asset and type (Planned, Reactive, Inspection or Breakdown), and enter the **Description**, priority, **Due date**, **Assigned to** and **Estimated cost**.
3. Update the **Status** as work progresses (Raised, Assigned, In progress, Complete, Cancelled) and record the **Actual cost**.
4. Use the status filter to focus on open work. The tiles show **Open**, **In progress**, **Completed (mth)** and **Open committed**.

### Plan future works

1. **Renewal Forecast** shows each asset's remaining life, renewal year and renewal cost, the **Renewals overdue now** and the **Renewal demand by year** for the next ten years. Select **Open works program** to plan the work.
2. In **Works Program**, select **+ Add work item**. Enter the **Title**, **Work type** (Renewal, Maintenance, Upgrade, New or Disposal), the **Asset (optional)** or **Class (if no asset)**, year, estimated cost, **Funding source**, **Priority**, status and **Notes**.
3. The totals show **Program total**, **Funded** and **Unfunded (gap)**.
4. **Deterioration Modelling** projects each asset's condition forward to the year it reaches the intervention condition, and shows the **Projected network condition profile**.

### Record levels of service and asset management plans

1. In **Levels of Service**, select **+ Add measure**. Choose the asset class, the category (**Technical** or **Community**), the measure (for example "Sealed road roughness"), **Unit**, **Target** and **Actual**.
2. In **Asset Management Plans**, select **+ New plan**. Enter the **Plan name**, class (or **All classes**), **Version**, **Horizon (yrs)**, status (Draft, Adopted or Under review), **Adopted date**, **Review by**, the narrative sections and **Data confidence**.

### Prepare Special Schedule 7

1. Go to **Special Schedule 7** to see each class's carrying amount, replacement cost, backlog, required and actual maintenance and average condition, with the **Infrastructure backlog ratio**, **Asset maintenance ratio** and **Asset renewals ratio**.
2. Select a class to review its assets, update each asset's condition (1 excellent to 5 very poor) and replacement cost, then select **Done**.

## Rules the system enforces

- An asset needs a name and an acquisition cost.
- Condition is a number from 1 to 5.
- A disposed asset cannot be revalued, impaired or disposed of again. Revaluation is only offered for active assets.
- Fair value and sale proceeds cannot be negative.
- An impairment must be positive (the recoverable amount must be below carrying) and cannot exceed the carrying amount.
- Costs can only be added to a work-in-progress asset, and only a work-in-progress asset with accumulated cost can be capitalised.
- If your council reviews capitalisation before it posts, capitalising creates an approval request instead of posting. Nothing posts until it is approved, and adding more cost in the meantime means proposing it again.
- Running depreciation again to the same date does nothing, so a run cannot be doubled.
- Removing a work order takes it off the register with its costs and maintenance history, and it cannot be brought back.
- Removing the only condition assessment on an asset leaves it reading as never assessed.
- A work item needs a title, a service level needs a measure, a plan needs a name, and a work order needs a description.
- Asset class codes must be unique.
- You need "Read & add / edit" on Fixed Assets to make any change. Read-only users can view everything.

## For administrators

- **Asset Classes**: select **New class** or **Edit**. Each class has a **Code**, **Name**, **Default life (yrs)** and a **Depreciated** tick. Classes map to the ledger accounts and reporting function used when assets post.
- **Deterioration Modelling** has **Deterioration models by class**, where you set the **Intervention condition** and **Annual rate** (leave blank to have it derived).
- **Configure Fields** lets an administrator add council-specific fields to assets.
- Assets can be loaded in bulk from **Administration**, **Set Up Your Council**.
- Permissions are set under "Fixed Assets" in **Administration**, **Users & Roles**.

## Frequently asked questions

**Q:** Why does the register carrying amount differ from the general ledger?
A: The **Ledger reconciliation** card on the dashboard compares the two. A difference usually means something was posted to the asset accounts outside the register. Drill into **Carrying amount** to check asset by asset.

**Q:** What happens if I run depreciation twice?
A: Nothing extra is posted. A second run to the same date finds nothing more to depreciate.

**Q:** Do I need to set up components?
A: No. Without components the asset depreciates as a whole. Add components when parts of an asset (for example a road's seal and pavement) have different lives.

**Q:** How do I record a new building that is still being built?
A: Add it under **Work in Progress**, add costs as claims are paid, then **Capitalise** it when it is commissioned.

**Q:** I capitalised an asset but nothing posted. Why?
A: Your council reviews capitalisation first. The message gives the approval reference. It posts once approved.

**Q:** Can I undo a disposal?
A: There is no undo on the screen. A disposed asset cannot be revalued or disposed of again, so check the details before you confirm.

**Q:** Where does the renewal year come from?
A: From the asset's assessed remaining life, or its useful life less its age if it has not been assessed. Assets past their life show as overdue now.

**Q:** Can I export the asset list with values?
A: Yes. Select a value tile on the dashboard and use **Download every row (CSV)**.

**Q:** How is the condition on Special Schedule 7 kept up to date?
A: Through condition assessments on each asset, or by updating condition class by class from the Special Schedule 7 screen.

## Related

- [Financials](finance.md)
- [Procurement](procurement.md)
- [Job Costing](jobs.md)
- [Plant and Fleet](plant.md)
- [Contract Management](contracts.md)

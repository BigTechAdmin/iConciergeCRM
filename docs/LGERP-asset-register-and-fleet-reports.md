# The asset register and fleet reports (M14, first part)

Migration 0393. Test: `db/assetreporttest.js`. Screens: Assets, Asset Reports and the asset form; Plant, Fleet Reports.

## Contributed assets

An asset received at no cost (from the State, or handed over by a developer) is recognised at its fair value. The journal debits the asset account and credits 4550 Contributed Assets, not the bank. The asset records that it was contributed, and by whom.

## Depreciation methods

Each asset has its method:

- **Straight line**, as before.
- **Diminishing value**: a yearly rate (the asset's, or its class's, or twice the straight-line rate) on the carrying amount.
- **Condition-based**: what is left above the residual value, spread over the assessed remaining life from the latest condition assessment.

None depreciates below the residual value. Assets with components still depreciate component by component.

Each asset shows its method, its rate a year and its remaining useful life.

## Where an asset came from

An asset can be linked to the purchase order and the supplier invoice it came from. The asset shows both, and every transaction (acquisition, depreciation, revaluation, impairment, disposal) with the journal it posted.

## Revaluation and remaining life

After a revaluation, the new value is depreciated over what is left of the asset's life: the remaining life given, or the useful life less the years since acquisition or the last revaluation (at least one year). It is not depreciated over the whole life again.

## Importing from the infrastructure register

The council's infrastructure register (Asset Vision) stays the register for roads, drainage, footpaths and parks. A CSV from it brings its results into the financial register and the ledger, for each revaluation cycle and at year end. Each row is one action, by asset number:

| Action | What it does |
| --- | --- |
| add | A new asset in a class, at its cost, credited to works in progress, or as a contributed asset |
| revalue | The new fair value, with its gain or loss and the remaining life |
| depreciate | Depreciation the infrastructure register worked out, posted as given |
| dispose | The disposal, with proceeds and the gain or loss |

Columns: Action, Asset number, Class code, Name, Date, Amount, Fair value, Proceeds, Useful life, Remaining life, Contributed.

Each row posts on its own. The result lists every row with what it did, or why it did not (an unknown asset, an unknown action). The same file is how revaluations are uploaded in bulk. Every import is logged. A live API link to Asset Vision is not built.

## Reports

**Movements by asset type.** For any period: the carrying amount at the start, additions, assets loaded, revaluations, depreciation, impairment, disposals, and the carrying amount at the end. Summary by type, and each asset in the detail. Opening plus the movements always equals closing, because every asset transaction records how it moved the carrying amount, and assets already on the register were given an opening amount when this was introduced.

**Depreciation expense by asset type** for a period.

**Twelve-month depreciation forecast.** Month by month and by asset type, projected from today's carrying amounts on each asset's own method, for budgeting.

**Register by class.** Cost, accumulated depreciation and carrying amount for each class, drilling down to every asset with its method, rate and remaining life.

## Fleet reports

Each machine's spend is what the general ledger holds against its maintenance job, by expense account; fuel is the fuel issued to it; depreciation is what the asset register posted against its asset; income is its plant hire charged out. A department is the machine's cost centre. Each machine now records its assigned driver.

- **Fleet register.** Plant number, description, registration, department, driver, the meter at the start and end of the period and the use between, litres and litres per unit, spend and income. Filtered by department.
- **Your own fleet register layouts.** Design a layout to choose which columns the register shows and in what order, from a wider set that adds the plant group, cost centre, responsible officer, charging basis, fuel issued, units charged, depreciation, the net result and cost per unit used, and choose what it is sorted by. A layout is the officer's own until they share it, and then everyone who runs the report can use it but only its owner can change or delete it. Migration 0402.
- **Cost categories.** Fuel, depreciation, repairs and maintenance, and other running costs, per machine.
- **Expenditure and income.** By plant number, with description, registration, driver, department and expenditure by type, and totals by department.

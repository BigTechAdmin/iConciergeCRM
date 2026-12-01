# Asset Vision, the forecast and the map (WP10.15, WP10.16)

Migration 0429. Test: `db/assettest.js` section 19 and `db/budgettest.js`. Screens: Assets, then Asset Register (the map) and Renewal Forecast (Asset Vision and the combined forecast).

For infrastructure the council manages in Asset Vision, LGERP holds the financial record and Asset Vision holds the engineering one. Two files now come across from Asset Vision. Their layouts are a proposal for the council to confirm against its own Asset Vision export; the columns are found by name, so their order does not matter.

## Matching assets

Each asset can carry its **Asset Vision identifier** (on the asset, under Asset Vision identifier). A row in an Asset Vision file matches an asset by that identifier, or failing that by the LGERP asset number. One identifier belongs to one asset.

## Lifecycle data

One row per asset, with its condition (1 to 5), remaining life in years, replacement cost, cost to bring it to a satisfactory standard, and the date Asset Vision assessed it.

- Each row that matches an asset becomes a **condition assessment** with the method "asset_vision", so the asset's history shows where the figure came from.
- The latest assessment rolls onto the asset exactly as one typed in does: condition, remaining life and backlog. A replacement cost in the file updates the asset's replacement cost.
- A row that matches nothing, has no readable condition, or repeats an asset already in the same file is kept and named, never guessed onto another asset.

## The ten year forecast

The forecast from the Asset Management Plans, by asset class, financial year and kind of work (renewal, maintenance, upgrade, new or operations). The year can be written 2027, 2026/27 or FY2027; all mean the year ending 30 June 2027.

- A forecast file with any row that cannot be read is refused whole, so a forecast is never short by an amount nobody can see.
- Loading a forecast makes it the current one. Earlier forecasts are kept and listed.

## The combined forecast

For each class, the combined forecast uses Asset Vision's figures where it has a current forecast for that class, and LGERP's own renewal forecast (from each asset's remaining life) for every other class. Nothing is counted twice. It is shown by class and financial year under Renewal Forecast.

## Into the long term financial plan

The plan's register figures now include **Asset renewal forecast (Asset Management Plans)**, the combined forecast year by year, as capital spending. It is an alternative to the works program line, not an addition: both are capital spending on the same account, so a scenario can take one or the other and is refused if asked for both. It is not taken by default; an officer chooses it.

## The register on a map

Under Asset Register, **Show the register on a map** draws every asset with a location, coloured by condition from green (excellent) to red (very poor), and can be narrowed to one class. Selecting a point opens the asset. The map uses the same map service as the rest of the product, and says so on the screen if it cannot be reached.

## Privacy

None of this holds anything about a person beyond the staff member who loaded a file. Residents cannot reach any of it.

## Asset Vision by API, both ways (WP10.24, WP10.25)

Migration 0438. Test: `db/assettest.js` section 19a. Screen: **Assets → Renewal Forecast**, "Asset Vision by API".

LGERP's own asset register, condition assessments and renewal forecast do all of this without a second system, and are the recommended way. For a council that keeps Asset Vision, the connection is switched on here (it is off by default):

- **Pulled on a schedule** (every 24 hours unless set otherwise): condition and lifecycle figures per asset, and the ten year forecast. They go through exactly the same loaders as an Asset Vision file, so a pull lands the same way as a file: matched by the Asset Vision id recorded on the asset, an asset LGERP does not hold kept and named for an officer, and a forecast refused whole if any row cannot be read. Each pull is listed with the files, marked as from the API.
- **Pushed back**: LGERP's register changes since the last push (assets added, changed or disposed, and their latest condition, including condition left by a closed work order), keyed by the Asset Vision id where the asset has one, so the two registers agree.
- **Settings, not code.** Asset Vision documents its API to its own customers, so the address, the authentication (bearer token, API key header or basic), the paths and Asset Vision's field names are entered from the council's own API documentation. The key is sealed. A refused key stops the sync with Asset Vision's answer and loads nothing.

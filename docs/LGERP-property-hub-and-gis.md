# LGERP, the property as the hub, one name and address register, and the GIS

Requirements list v0.1, Release 1, module M04 (WP14). Delivered in build `m05-2026-11-01a`.

## One name and address register (WP14.01, WP14.05)

Rates, owners, sundry debtors, planning applicants and owners, permit holders, animal owners, infringements and lessees already pointed at the one register of people and organisations. Creditors and employees now do too.

- **Linked where there is no doubt.** On upgrade, a creditor is linked to the organisation that holds its ABN when exactly one active organisation holds it, however the ABN is spaced. An employee is linked to the person who holds their email when exactly one active person holds it. Anything less certain is left for an officer.
- **Linked by an officer.** The creditor's view (Accounts Payable) and the employee's record (People) show who they are on the register and offer the register's matches on ABN, email and name. A record merged into another cannot be linked; link to the one it was merged into. Linking a creditor needs Finance edit; an employee, People edit.
- **Nothing private leaves for this.** The matches never carry a creditor's bank details or an employee's tax file number.
- **Every role, in one list.** For any person or organisation, LGERP lists where they appear: owner, ratepayer, debtor, creditor, employee, applicant, animal owner, permit holder, lessee. Each role is shown only to an officer whose role opens that module, so a property officer does not learn that somebody is an employee.

**Money held in trust.** **Receivables, Trust Register** holds money the council holds for somebody else: bonds, deposits, retentions, securities and unclaimed money, each linked to the person or organisation on the register and, where it applies, to a property. Bonds taken through Fees and lease and licence bonds marked held appear by themselves, and close by themselves when the bond is refunded or no longer held. A holding is closed as released, forfeited (in whole or in part) or transferred, with the amount, the date and the reason, which the database also enforces. The property's Summary tab and a person's roles show what is held for them.

## Everything about one property, on one page (WP14.02)

The property's **Summary** tab shows, for each module, how many records there are, how many are current, the money where there is money, the most recent rows, and a button that opens the module: owners and occupiers, rates, development and building applications, permits, animals, infringement notices, orders and notices, swimming pools, fire safety, food and health premises, leases and bonds, water, sundry debts of the current owners, and money held in trust for the property or its owners.

A section the officer's role does not open, or that the council has switched off, is left out entirely, and the summary names what was left out. It is never shown as empty, because "no animals" is not something an officer without Animals access should be told.

## The land registry's address (WP14.04)

Each parcel can hold the address the land registry gives it. **Property Tools, Addresses and the Land Registry** loads them (one line per parcel: the lot or parcel number, then the registry address) and compares every property's street address with its parcels' registry address.

- The comparison reads "9 Poplar Ave" and "9 POPLAR AVENUE" as the same address. It reports a different number, postcode or word in plain words.
- A difference is fixed on the property, or accepted with a reason (a corner lot named by its other street). An accepted difference is asked about again if either address changes.
- A difference also shows on the property's Summary tab.

## Rating reviews (WP14.07)

When a decision may change a property's valuation or rating category, the rating team is asked, in **Rates, Rating Reviews**:

- an approved application that creates lots or dwellings, or is for work at or above the council's cost threshold ($100,000 to start, set under When a review is raised);
- a subdivision being certified, and a building being approved for occupation;
- a pool filled in, removed or demolished.

The review names the application or pool, the property and its assessment, and why. It is raised by the database, so every way a decision is recorded (the screen, the planning portal, an import) asks the same question, and saving a decision twice asks once. An officer can also raise one from a property's Summary tab. A review closes as changed or no change, with what was decided. Either trigger can be turned off under When a review is raised, with the rates configuration permission.

## WA application types and the clock (WP14.12)

LGERP carries WA application types beside the NSW ones, and a council offers the types of its own state. Changing the council's state in Council Identity switches them, in the same change that switches the disposal authorities. A type of the other state stays on while an application of that type is still open.

| Type | Period | Counted |
| --- | --- | --- |
| Development Approval (Planning and Development Act 2005; LPS Regulations 2015, Sch 2) | 60 days, 90 once advertised; may be treated as refused if late | Calendar days |
| Building Permit, certified (Building Act 2011) | 10 | Business days |
| Building Permit, uncertified (class 1a and 10 only) | 25 | Business days |
| Demolition Permit | 10 | Business days |
| Occupancy Permit | 10 | Business days |
| Building Approval Certificate | 10 | Business days |

A business-day clock counts from the day after lodgement and skips weekends and the council's public holidays. Stopping the clock works as it does for NSW. Each type's counting, advertised period, state and legislation can be changed in Planning, Application Types. The council should confirm these periods against the current legislation before go-live.

## Lodging through the council's own portal (WP14.09)

A council's own resident portal, as an integration client with the citizen permission, can now lodge an application for a ratepayer it has verified:

- `GET /api/integration/citizens/{linkId}/application-types` lists the types the council takes now.
- `POST /api/integration/citizens/{linkId}/applications` lodges one on the linked assessment's property, and no other: `typeCode`, `applicantName`, `applicantEmail`, `description`, and where they apply `ownerConsent`, `estimatedCost`, `numberOfDwellings`, `numberOfLots`, `numberOfStoreys` and `portalReference`.

An application that needs the owner's consent is refused without it. Sending the same portal reference again returns the application already lodged rather than lodging a second. The applicant is held as a name on the application and is matched to the register by an officer at acceptance. The portal follows it through the existing applications route, which never shows an applicant's name.

## The council's ArcGIS layers (WP14.03, WP14.06, WP14.10, WP14.11)

**Administration, GIS Integration, ArcGIS layers** sets up each of the council's feature layers (an address ending in `/FeatureServer/<n>` or `/MapServer/<n>`).

- **Live.** A layer is read from ArcGIS when a map asks for it, for the area on screen. The request is made by the API, so the layer's token stays on the server (sealed, like every other credential) and the browser never sees it.
- **Joined.** A property layer is joined on the property number, assessment number or LPI lot; an asset layer on the asset number. Each feature the officer may see the record of comes back as that record.
- **Selected by area.** On the GIS Integration screen and in Property Tools, an officer clicks the corners of an area and LGERP lists the properties, assets, applications and service requests inside it, and the features of any ticked layer, asked of ArcGIS with the same area. A service request is listed as the request, never the person who reported it. Each kind is shown only to an officer whose role opens it.
- **Both ways.** A pull moves locations from the GIS into LGERP. A push writes chosen property or asset fields into the layer (property number, street address, status, assessment number and rating category; asset number, name, status, condition, criticality and last assessed). Nothing about a person can be chosen. Each can be checked as a dry run first; every run is kept with what it changed, and a feature the GIS refuses is counted, not hidden.

## Where it lives

| | |
| --- | --- |
| Migrations | `0342_name_address_register_and_property_hub.sql`, `0343_planning_types_by_jurisdiction.sql`, `0344_gis_feature_layers.sql`, `0345_trust_register.sql` |
| Seed | `0172_wa_planning_and_building_types.sql` |
| API | `hub/`, `gis/gis-layers.*`, `integration/citizen.service.ts`, `planning/planning.service.ts` |
| Screens | Property Summary tab; Rates, Rating Reviews; Property Tools; GIS Integration; creditor and employee records |
| Tests | `db/hubtest.js`, `db/gislayertest.js` |

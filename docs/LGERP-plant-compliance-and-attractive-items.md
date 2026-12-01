# Plant service history, registration and insurance, and attractive items (WP10.14, WP10.17, WP10.19, WP10.21, WP10.23)

Migration 0408. Test: `db/assetreporttest.js` section 7. Screens: Plant, Registration, Inspections & Insurance; Assets, Attractive Items.

## Service history

Recording a service against a regime used to replace the regime's last service. **Every service is now kept**: the date, the meter reading, what was done, the cost, the job it was charged to and who did it. Repairs outside a regime are recorded the same way. Choosing a machine on the compliance screen shows its service history and its meter readings. Services recorded before this change come across as one record each.

## Registration, inspections, certification and insurance

For each machine, the council records its registration, inspections (a crane load test, say), certifications and insurance, each with a reference and the date it expires. Insurance also carries the insurer, the premium and the sum insured.

- The screen lists what expires within a chosen number of days, with the days left, overdue in red.
- **Renewing** keeps the old record, marked renewed, and starts a new one that must run past the old expiry.
- **The insurance renewal schedule** lists current policies by month of expiry with the premium and sum insured, and counts machines with no current cover.

## Reminders

Two staff reminders join the reminder settings (Administration, Reminders), switched off until the council turns them on:

- **A machine's registration, inspection, certification or insurance is about to expire** (30 days by default).
- **A machine is coming due for a service**, for regimes set by days (14 days by default). Regimes set by the odometer or hour meter stay on the Services Due list, which reads the latest meter reading.

## Attractive items

Laptops, phones, tools and cameras the council tracks but does not capitalise. Each item has a number, a description, category, make and model, serial number (no two live items share one), location, cost centre, purchase date, cost and supplier, and who holds it.

An item is **issued**, **returned**, **sighted**, **moved**, **reported lost or stolen** (with what happened), **found** or **disposed of**, and each is kept in its history. The stocktake view lists the items in use or in store that have not been sighted since a chosen date.

# Ranger services (WP13.13 to WP13.21)

Migration 0412. Test: `db/rangertest.js`. Screens: Orders & Notices, then Ranger Inspections, Compliance Cases and Brigade Volunteers.

Ranger services sit with Orders & Notices because an inspection and a case are the start of the same enforcement path an order is the end of. Anyone who can use Orders & Notices can use them.

## Licensed premises and their inspections

Kennels, catteries, boarding and other animal premises go on a register with their licence number, the property, the holder and an inspection cycle in months.

- An inspection is scheduled for a date and recorded with its result: compliant, not compliant or not inspected.
- A recorded inspection sets the premises' next inspection a cycle on.
- Premises and inspections past their date are shown as overdue, and staff get a reminder a week before each inspection (the reminder "A ranger inspection is coming due").
- A result of not compliant needs what was found. If the officer gives a date to comply by, a reinspection is scheduled for that date.

## The firebreak program

For a fire season (for example 2026/27) the ranger puts properties on the program, either by choosing them or by naming a locality, with the date the council's fire break order requires the work by.

- A property goes on a season's program once.
- Each inspection is recorded the same way as any other.
- A failed inspection produces a notice to the owner, setting out what was found and the date the work must be done by. The wording is a proposal for the council to confirm against its own fire break order.

## Penalty notices from an inspection or a case

From a failed inspection, or from a compliance case, the ranger raises a penalty notice by choosing the offence. It is created as a draft in Penalty Notices, with the property, owner and location filled in, so it is reviewed and issued the way every other notice is. It is linked back to the inspection or case. One notice per record. Raising one needs infringements.edit as well.

## Compliance cases

A case is an alleged breach worked from report to outcome, before an order or without one: noise, property maintenance, an abandoned vehicle, illegal dumping, a fire hazard, an animal nuisance or anything else.

- It records where (a property or a described location), who it is about, who complained, and what is alleged.
- Notes and evidence are added as the case goes, each with who and when.
- A site inspection can be scheduled as part of the case.
- Issuing a notice needs the date to comply by. Closing a case needs how it ended. Reopening a closed case needs a reason.
- A case can be escalated and linked to an order.

### Deadlines

The ranger's worklist shows every deadline in the next fortnight, and any already passed, across cases, orders and inspections. Staff also get reminders: "The deadline in a compliance notice is coming up" and "The period to comply with an order is ending".

## Work under an order, on the rates

When the council has carried out work because an order was not complied with, the cost can now be put on the rate assessment of the property the order is about, as a land charge ("Works carried out by the council under an order"), instead of being charged to the person. It is collected with the rates and follows the land. It is one or the other: work put on the rates cannot also be charged to the person, and the reverse. This needs orders.work, the same authority as raising the charge. Where a property has more than one assessment, the officer chooses which.

## Bushfire brigade volunteers

A register of brigade members: name, brigade, role, contact details, date joined, status and next of kin.

- Clearances, licences and certificates (a working with children check, a driver's licence, first aid) are recorded with their issue and expiry dates.
- Expired and expiring credentials for active members are listed, and staff get a reminder 30 days before each expires.
- **Medical information** is held separately. Only staff given orders.volunteer_medical can see or record it. Everyone else sees only that medical information is recorded.

## Privacy

- Residents cannot reach any of this.
- On an erasure request, inspections, cases and licensed premises are kept as investigation records for the period the disposal authority requires; the person who complained is taken off a case.
- In a refreshed test copy, volunteers' contact details and next of kin are scrambled and medical information is cleared.

## Registration reminders and the warnings view (WP13.08, WP13.09)

- **Registration reminders.** When the council switches on the reminder "A dog or cat registration is about to expire" (Administration, Reminders), the owner of an annual permit or a WA term registration is told before it runs out, by their chosen channel. Each registration is reminded once for each lead time.
- **Warnings & History** (Companion Animals). Find a person or an address and see, in one place, their animals, any dangerous, menacing or restricted declaration, the attacks and nuisance reports, and every penalty notice and caution. Live declarations, attacks, cautions and outstanding notices are drawn out as warnings at the top.

## The ranger in the field (WP13.22)

Screen: Orders & Notices, Ranger in the Field. A phone sized screen for what a ranger does away from the desk.

- **Issue a penalty notice.** Choose the offence; give where (or let the phone record the location), the registration for a vehicle offence, and the person or company it is against. The notice is created and issued in one step, at the time the ranger recorded it. If it cannot be issued as it stands (a notice handed over in person that names nobody, say), it is kept as a draft with the reason, so nothing the ranger saw is lost, and it is finished at the desk. Issuing from the phone needs infringements.edit, as at the desk.
- **Take a complaint** or **log an incident.** Each opens a compliance case with the kind of breach, where, what was alleged or found and who it is about. A complainant's name and phone are kept on the case for officers, marked not to be disclosed to the person complained about.
- **Without coverage.** Each of these is one call carrying the key the phone made. It is kept on the phone and sent when it reconnects, and recorded once however many times it is sent. The time is when the ranger recorded it, not when the phone found coverage. The screen shows how many are waiting and asks the ranger not to sign out until they have gone.
- **Location.** Read only when the ranger sends, and only if they allow it. It is kept on the notice or the case.

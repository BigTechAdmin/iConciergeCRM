# Customer App Testing, 26 November 2026: user manual

Build 47 fixes the items found in the customer app testing of 26 November 2026. Nothing new is added to the menus. The changes are to screens residents and staff already use: service requests, drafts, the concierge, venue bookings, programs, waste bookings, invoices and duplicate reports.

## Getting there

- Resident app, **Service Requests**, **New request**: the address step now lists the council's property addresses as you type.
- Resident app, **Service Requests**, open a draft: **Delete this draft** is at the foot of the edit screen.
- Resident app, **Concierge**: tell it a bin was not collected.
- Resident app, **Venues**, **Find a venue**: the venue type, event type and facility type lists start with **Select all**.
- Resident app, **Venues**, book a venue: the fee estimate, the dates of a series and the payment step.
- Resident app, **Programs**: the date of birth field on an enrolment.
- Resident app, **Waste**, **Book a collection**: the items and where they will be placed.
- Resident app, **My invoices**: **Pay this invoice** on each open invoice.
- Staff, **Service Requests**, open a request: the **Reported by N people** badge and the **Finalise** drawer.

## Everyday tasks

### Choosing the address of a service request

1. Choose **At an address** as the location.
2. Type at least three characters of the address. The council's matching property addresses are listed under **Choose the address:**.
3. Tap the address. It fills the field in full. You can still type an address that is not listed if the issue is somewhere without a property.

### Deleting a draft

1. Open the draft from **Service Requests**.
2. Tap **Delete this draft**, then **Yes, delete the draft**. Tap **Keep the draft** to change your mind.
3. Only drafts can be deleted. A request that has been lodged stays on the record.

### Reporting a missed bin through the concierge

1. Tell the concierge, for example, "My red bin wasn't collected".
2. It offers to report a missed bin collection at your address, with the next collection date for that bin.
3. Say **Yes** to lodge it. Say **No** to leave it. A question such as "When is my bin collected?" still answers with the collection days.

### Venue fees

1. Every step shows the same **Fees to pay**, worked out from the venue's hire fees.
2. A refundable bond is shown on its own line. It is not part of the card payment.
3. On a booking for several dates, every date shows the same fee. The one-off fees, such as the application fee and the insurance fee, are shown once. The dates and the one-off fees add up to the fees to pay.
4. Residents are no longer asked whether they have already paid the application fee. When one applies, the booking says so.

### Typing a date of birth

1. Type the date as DD/MM/YYYY. The slashes are put in for you, and a slash you type as well is ignored.
2. Or tap the calendar and choose the date.

### Waste booking items

1. List the items you are putting out in the **Items** field.
2. Choose where they will be placed (front kerb, rear lane, nature strip and so on) in its own question.

### Paying one invoice

1. In **My invoices**, tap **Pay this invoice** on the invoice you want to pay.
2. The amount is that invoice's balance. Enter the card details and pay.
3. The payment goes against that invoice only. **Pay my account** still pays the whole account.

### Duplicate reports

1. A resident reporting an issue that is already reported nearby is told so. They can add their report to it or report a new issue. They never see who reported it or the other person's exact address.
2. Staff see **Reported by N people** on the request.
3. When staff finalise the request, **Also finalise its linked requests** is ticked. Everyone who added their report is told of each change of status, together with the person who reported it first.

## Rules the system enforces

- A resident only ever sees their own requests, bookings, invoices and drafts.
- A resident is never told the name or exact address of another person who reported the same issue, and the notice sent to linked reporters names nobody.
- Only a draft can be deleted by a resident, and only their own.
- A single invoice can only be paid if it is open on the resident's own account and is not under query.
- The amount paid on one invoice cannot be more than its balance.
- The bond is never counted in the card payment.
- Automated messages to linked reporters follow the council's setting for automated messages. A public comment from the officer is always passed on.

## For administrators

- The missed bin offer uses the request type whose code or name says missed bin (for example, code MISSED_BIN). Without one, the concierge answers with the bin days.
- The venue type, event type and facility type lists now hold **Select all** in place of **Show all**. Either name is treated as no filter.
- Venue one-off fees are the lines named Application Fee and Public Liability Insurance Fee. Set them on the venue as before.
- Linked reporters are told through the notification centre. Email and SMS stay off until they are set up.

## Frequently asked questions

**Q: Can a resident still type an address that is not in the list?**
A: Yes. The list helps them choose a property address, but a location without a property, such as a park, can still be typed.

**Q: What happens to the photos and answers in a deleted draft?**
A: They are removed with the draft. A lodged request cannot be deleted.

**Q: Why does the concierge sometimes give bin days instead of offering a missed bin request?**
A: It offers the request when the message says a bin was missed or not collected. A question about when bins are collected gets the dates. With no missed bin request type set up, it gives the dates.

**Q: Why is the bond not in the fees to pay?**
A: The bond is refundable and is not part of the card payment, so it is shown on its own line.

**Q: Why did the first date of a series cost more before?**
A: The one-off fees were added to the first date. They are now shown once, on their own line, so every date shows the same fee.

**Q: Does paying one invoice change the other invoices?**
A: No. The payment is allocated to the invoice chosen. The others keep their balances.

**Q: Can a resident see who else reported an issue?**
A: No. They see that it has been reported and roughly where, never the other person's name or exact address.

**Q: Do linked requests have to be finalised one by one?**
A: No. The finalise drawer ticks **Also finalise its linked requests** by default, and everyone linked is told together.

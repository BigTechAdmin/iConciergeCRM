# LGERP, Microsoft 365 calendars and SharePoint

Requirements list v0.1, Release 1, WP17.15. Delivered in build `m05-2026-11-01c`.

## What it does

- **Outlook calendars.** Each appointment host can be given their Microsoft 365 mailbox. With calendars turned on, an appointment is added to that calendar when it is booked, moved when it is moved, and removed when it is cancelled or marked as a no show. An entry deleted in Outlook is put back the next time the appointment is saved.
- **SharePoint.** Documents attached on the registers the council chooses are copied to a SharePoint library, filed under a top folder, the register and the record. Removing the document in LGERP removes the copy. Failed copies are listed and can be filed again.

## Privacy

- A calendar entry carries the subject, the time, the place and the appointment number. It never carries who the appointment is with or the notes, because an Outlook calendar is outside the reach of a resident's erasure or access request.
- Registers about a person (customer, employee, hardship, applicant, candidate, WHS incident) cannot be chosen for SharePoint. LGERP refuses them.
- The host's mailbox is shown to staff only, never in the list the resident booking screen reads.
- Nothing is sent from a test or training copy: the `m365` channel is withheld by the outbound guard like email and SMS.

## Failures

A refusal or an outage at Microsoft never stops the booking or the upload. The error is kept on the appointment or the attachment, counted on the settings panel and listed there.

## Set-up

The Microsoft Graph app registration in the email settings, with the **Calendars.ReadWrite** and **Sites.ReadWrite.All** application permissions. See the Administration manual, Microsoft 365 calendars and SharePoint.

## Where it lives

| | |
| --- | --- |
| Migration | `0354_microsoft_365.sql` |
| API | `m365/` (settings, test, status, calendar sync, SharePoint copy), `email/email.service.ts` (`graphFetch`), `appointments/`, `attachments/` (copy on upload, retry, removal) |
| Screens | Administration, GIS Integration, Microsoft 365 calendars and SharePoint; Concierge, Manage Hosts |
| Tests | `db/m365test.js` |

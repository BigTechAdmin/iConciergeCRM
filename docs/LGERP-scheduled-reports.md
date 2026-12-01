# Scheduled reports (BR-22)

Migration 0409. Test: `db/reporttest.js`. Screen: Reports, Scheduled reports.

Any published list can be sent by email on a schedule:

- **daily**, **weekly** on a chosen day, or **monthly** on a day from 1 to 28 (so it falls in every month), at a chosen hour;
- as an **Excel** workbook, a **CSV** file or a **PDF** (migration 0428);
- to named members of staff.

**Permissions are the recipient's.** At each send the list is run separately for each recipient, with that person's own permissions. Somebody who could not open the list on screen is sent nothing, and the send is recorded as not permitted. Setting up a schedule needs the permission to run lists, and the person setting it up must be able to run the list themselves.

Each send is recorded: who it went to, how many rows, and whether it was sent, withheld (a test environment emails nobody) or not permitted. **Send now** runs a schedule straight away. The person who set a schedule up, or an administrator, can change, pause, resume or delete it; a recipient can see it.

A PDF is an A4 table of the list's columns, headed with the council's name and saying how many rows it holds, when it was run and that it was run with the recipient's own permissions. It is for someone who reads the report rather than works with it. Numbers are right aligned. **Download a copy** gives the person who set the schedule up the file exactly as it would be sent, run with their own permissions, so they can look at it before it goes.

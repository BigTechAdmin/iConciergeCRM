# LGERP, the councillor and the governance cluster

Build `the-councillor-and-the-governance-cluster-2026-10-05c`.

The fifth A1 cluster. Sixteen governance routes that nothing in `db/` so much as named, five of them writes, now covered by `db/govroutestest.js` at 64 checks. The route ratchet moved from **173 to 157**, and on the number that matters, from **85 to 79**.

Two questions turned out to be one question, so they are answered together here. Looking at the uncovered governance routes found four live defects on the staff side. Looking at what a serving councillor actually reads found that the app was withholding three things they are entitled to, and staying silent about a fourth.

---

## 1. Your question first: how a councillor sees what they are entitled to

A councillor does not get a second account type. They sign in to the resident app with their own login, and the platform already knows who they are because `property.customer.is_councillor` says so. From there the app shows them a Councillor section the ordinary resident never sees, and inside it the **meeting pack** for each meeting.

What the pack gives them is decided by one database function, `property.gov_may_read_pack(meeting, customer)`, re-read **on every single request** rather than carried on their sign-in token. Three conditions all have to hold right now: a portal session, the councillor flag set, and a councillor row that is active today. So a member whose term has ended loses the closed papers on their next tap, not when their token happens to expire.

Committee membership then decides the rest. Before this, every councillor read every committee's closed papers, because there was no committee membership in the data model to read instead. Now a member of the committee gets the full pack and a non-member gets the public one with a sentence saying which committee they are not a member of, rather than a blank screen. The Mayor is ex officio everywhere; the Deputy Mayor is not.

**And what was missing.** The pack carried the agenda, the reports and the attachments. On minutes it was quietly incomplete in a way that matters:

- **It said nothing at all about minutes that were not published yet.** The section simply was not there, which reads as "there are none" rather than "they are being drafted". A councillor chasing a resolution from last Tuesday had no way to tell the difference.
- **It never said whether published minutes had been CONFIRMED.** That is the whole distinction between a draft record and the record. Unconfirmed minutes are confirmed at the next meeting of that body and can be amended before then, so a councillor quoting them in public needs to know which they are holding. The pack now carries `minutesStatus` — confirmed, published but unconfirmed, or not published — and a plain sentence saying what that means, shown above the minutes themselves with "(draft)" on the heading.
- **The attendance was not there.** The first page of every set of NSW council minutes is who was in the room, who sent apologies, who arrived late and who left early. It is published. It is now in the pack, for members and non-members alike, because who was present is not the confidential part of a closed session.
- **The declarations of interest were not there.** What a member declared, under which heading, and what they then did about it — stayed in the room, left the room, did not vote. This is the record that protects them, and it was on the staff screen and not on theirs.
- **The actions arising were not there.** Whether what the council resolved is actually being done, which officer is carrying each one out, when it is due and whether it is overdue. A councillor is not being handed the task, so each action names the officer responsible.

All five were already in the database and already on the staff screens. The pack is the only place a councillor looks, so for them they did not exist.

The public tier gets the same five, filtered: a declaration made against a **closed** item is withheld, because naming the declaration names the item, and so is an action arising from a confidential resolution. The attendance is not filtered, because the council publishes it.

---

## 2. Withdrawing an agenda item destroyed its summary

This is the one I was least comfortable finding. `removeItem` wrote the withdrawal **reason** over the item's own **summary**:

```sql
UPDATE property.agenda_item SET status='withdrawn', summary = coalesce($2, summary)
```

Those are two different facts. The summary is what the item was about, printed on the business paper that had already gone out to councillors and to the public. The reason is why it came off. Writing one over the other loses the first permanently, so the published agenda's own history then reads "Withdrawn at the General Manager's request" where it used to say what the item was.

It lands hardest on exactly the item most likely to be withdrawn: a planning matter pulled after the papers went out, which somebody asks about months later.

Migration 0287 gives the two facts their own columns. Withdrawal now also refuses an item that is already withdrawn, and refuses any item once the minutes are published, because the agenda at that point is history rather than a working document.

---

## 3. Any officer with `governance.view` could silence a reviewer's objection

A review comment is an objection on the record. `addComment` tests access to the report carefully. `resolveComment` tested nothing at all, so any officer who could open the governance module could resolve a comment on any report, including a confidential one they cannot read a single word of, including one they cannot even see the title of.

It now loads the comment, finds the report behind it, runs the same access check the rest of the module runs, and refuses three ways by name: no access to the report, no access to that section, and a comment already resolved. The suite proves the refusal lands on an officer who holds `governance.view` and nothing else, and then proves the comment is still open afterwards.

---

## 4. Two smaller ones, both the same class

**An action could be linked to a record that does not exist.** `property.gov_link` points at six different registers, so it carries no foreign key on either end, and nothing was checking in its place. A resolution linked to a development application number that was never issued reads as traceability and is the opposite of it. Both ends are now checked, against the right table for the record type.

**Removing a contributor who was not on the report answered `{ ok: true }`.** The officer who tidied a report somebody else had already tidied was told it worked.

---

## 5. And a check that was lying, found by the gate itself

Not a governance defect, but it came out of this run and it is the kind worth telling you about. The service-requests suite asserts that a bulk change to the request-type catalogue writes **only** the column it was asked for, which is what stops an officer publishing forty types and silently rewriting something else about them. It compared the whole row before and after using `String(value)`.

`String()` of a date prints to the **second**. Every table in this schema carries a shared trigger that stamps `updated_at` on any write, so the trigger was moving a column the check was blind to, and the assertion came out green or red depending on whether the create and the bulk change happened to land in the same wall-clock second. On its own it passed. Under a loaded gate it failed, which is exactly how it surfaced.

A check that gives a different answer about unchanged code is worth less than no check, because it teaches you to re-run until it is green. It now excludes `updated_at` by name, with the reason written down, compares everything else at full precision, and carries a second assertion that the trigger did stamp the row, so "only one column moved" can never come to mean "the write never happened". The comparison is now sharp enough to catch a route that quietly rewrote `expiry_date` or `available_from`, which the old one was not.

---

## 6. What was checked

Gate green: **90 suites, 0 failures.**

- **Governance routes and the councillor pack: 64 checks**, covering all sixteen previously unnamed routes, both pack tiers, and the three councillor side doors.
- Re-run green alongside: Governance 414, Councillor Requests 67, Resident portal 763, Security 427, Service requests 273, resident-app module parity, audit attribution 8, route coverage 17.
- The resident PWA was re-exported, because the pack screen changed.

When you unzip it, `http://localhost:3000/health` should say `the-councillor-and-the-governance-cluster-2026-10-05c`. If it says anything else the old server window is still running: close it fully before restarting.

**Where A1 stands.** 157 routes and 79 writes, down from 263 and 141 when the ratchet was first set. Five clusters closed, every one of them finding real defects. The largest left is the Driving Range at 17 routes, 14 of them writes, which is now the biggest single block of unwatched writes in the product.

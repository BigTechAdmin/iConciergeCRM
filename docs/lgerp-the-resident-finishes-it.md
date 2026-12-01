# LGERP, the resident finishes it themselves

Build `the-resident-finishes-it-2026-10-01g`.

Three things, all of them about a resident completing something in the app instead of ringing the council.

A resident can now **correct their own permit application** up until they have paid for it. They can **pay for a venue booking without waiting for a staff member**, which is the process you have chosen. And the **other process is catered for properly**, which it was not: the per-venue "requires approval" flag has existed since migration 0113 and the resident booking path never consulted it, so a council that ticked the box got pay-now anyway and had no way to find out.

---

## 1. Editing a permit, and when that window closes

A resident could lodge a permit and then only ring the council if they had typed the wrong address. Now, while the council is still looking at it and the fee is unpaid, they can open it and change it in the same form they lodged it in.

**Two things close the window, and the reason for each matters.**

*The fee being paid.* Somebody who has paid for a permit has bought the thing described on it. Letting them then change the description, the place or the answers would let them pay for one permit and hold another.

*The council deciding it.* Lodged and under review are both still "being looked at". Approved, issued, active, refused, cancelled and expired are all decisions, and a decision is made on the words that were in front of the officer. Rewriting those words afterwards would leave a file showing an approval of something nobody approved.

A permit with no fee at all is therefore editable right up to the decision, because there is no payment to close it.

**What a resident may change, and what they may not.** The location, the description, the property and the type's own questions, all of them. Not the permit type: a different type is a different fee, a different set of questions and a different statutory power, so it is refused with the honest instruction instead, which is to withdraw it and apply again. A property still has to be one of theirs, through the same check the application uses.

**Three details that are easy to get wrong and expensive when wrong:**

* **Nothing is dropped.** The form reloads every answer, and an edit that mentions one answer leaves the other eleven alone. This product has that rule written down for draft service requests; a permit application is the place it matters most, because the thing being edited is somebody's application. The staff save path does not behave this way (it posts the whole record and blanks what it omits) and this deliberately does not reuse it.
* **An empty box is an answer.** A field the form was not told about means "keep what is stored"; one sent empty means "the resident cleared it". Those are different instructions, and a form that could not express the second one would never let anybody take something back out of a box. Which is exactly why a **required** question is then defended: clearing one is refused, so a resident cannot blank the detail the council said it could not assess the application without.
* **The window is re-checked inside the transaction, with the row locked.** The screen asks the same method the save enforces, but between the screen asking and the save arriving the fee can be receipted at the counter or an officer can approve it. Checking only outside the transaction would let a save that began a second before an approval land a second after it.

**The screen never guesses.** `canEdit` and the reason both come from the server, from the one method the save enforces, so an Edit button the save would refuse is not a state this can reach. When the window has closed the reason is shown rather than the button simply being absent, because somebody looking for an Edit button that is not there rings up to ask why.

**And the officer can see it.** Permits were the one register in this product with no activity trail at all. An application somebody can change after an officer has read it is only safe if the file says what changed, so permits now keep a history, deliberately the same shape as the one venue bookings have had since migration 0149. A resident's edit reads "Edited by the applicant, Changed: location, description", with their name and the time, and it is on the permit in the staff app.

---

## 2. Paying for a venue booking, and the two processes

**Pay now, which is what ships.** A resident books a hall and pays for it in one sitting. The booking is approved on creation, which is what raises the hire-fee invoice, and the card follows immediately. No officer is in the middle of it. That was already the behaviour, and it is now the behaviour *because a setting says so* rather than because the code did it unconditionally.

**Approve first, which is the process that was broken.** The booking is lodged as a request and waits. **No invoice is raised**, which is what makes declining it clean: there is nothing on the hirer's debtor account to cancel and nothing taken to refund. When the officer approves it, that is the moment the fee becomes payable, and the resident is told so with the amount in the message, because that notice is the only thing that brings somebody back to the app to pay.

**How a council chooses.** One council-wide setting under Venues and Fields, shipped as pay now, with a per-venue override for the single hall that is different. That is the shape tentative holds already use: a council-wide default and a nullable column on the venue meaning "inherit it". The per-venue control was a tick box before, which cannot say "inherit", and that is why it read "requires approval" on every venue any council ever created. It is a three-way now: use the council default, pay straight away, or approve first.

**One method answers it**, and every caller asks that method rather than reading either column. That is the whole fix: the two places that needed the answer had drifted, one honouring the flag and one ignoring it.

**What a resident sees when they cannot pay yet.** A sentence, not a missing button. A screen that shows a hire fee and no way to pay it, with nothing saying whether that is the process or a fault, is the most reliable way to generate a telephone call. The sentence comes from the server, because only the server knows which process the venue runs. There was a hard-coded "waiting for the council to approve this booking" line in the app, and it has been removed in favour of the server's, so the two cannot say almost the same thing in the same place.

**About your existing data.** `requires_approval` has been not-null and defaulted to true since migration 0113, and the resident path never consulted it, so a row reading true records the column's default rather than a decision anybody made. Migration 0284 therefore sets those rows to "inherit" and the council default to pay now, which is the process you have chosen. Rows reading false are kept, because false was never the default and is somebody's explicit answer. A council that genuinely wants a venue held for approval ticks it, and from this release that actually works. The upgrade was driven both ways: a pre-0284 install seeded, then migrated, and the result checked.

---

## 3. What is holding all of this

**The route ratchet caught the new staff history route** as named by nothing, and it was covered rather than listed.

**The security suite's own coverage census caught the new resident edit route** as unclassified and failed the build by name. It is in the table now as identifier bearing, so it is driven against another resident's permit twice, once by a neighbour with history and once by a stranger with none, and the response is walked for anything identifying the owner. The permit it is driven against is one that is still inside its edit window, deliberately: pointed at a decided permit the refusal would arrive because the council had already decided it, which would still arrive with the ownership check removed, and the sweep would be passing for the wrong reason. The snapshot that proves nothing of the first resident's changed during the sweep now covers their permit's description, location and answers as well as its status.

**Four new gate pass mutations**, each written in the catalogue's order: the mutation first, watched coming back NOT CAUGHT, then the assertions, then the same mutation CAUGHT.

| | What it breaks | Caught by |
|---|---|---|
| p10 | the unpaid half of the edit window, inside the transaction | 2 assertions |
| p11 | the decided half of the edit window | 4 assertions |
| v1 | the approval policy check on the resident booking path, which is the defect this release fixes | 9 assertions |
| v2 | the per-venue override, collapsing it to the council default | 10 assertions |

```
node db/gatepass.cjs p10-permit-edit-after-paying p11-permit-edit-after-decision v1-resident-booking-ignores-approval v2-venue-override-ignored
```

**One assertion had to be corrected rather than the product**, and it is worth naming because it is the clearest example of why the mutation catalogue exists. The resident portal suite said "a resident can book and is auto-approved **even for** an approval-required venue". That assertion described the behaviour rather than the rule, so it was green for as long as the flag was ignored, and it went red the moment the flag was honoured. It is now two sections: the pay-now process against a venue that inherits, and the approve-first process against a venue that overrides.

---

## 4. Driven in a browser

**The permit edit journey, 9 checks, all passing.** Sign in, open the lodged permit, the Edit control is offered, the form opens with every answer already in it rather than empty, it says why the application can still be changed and that the change is recorded for the officer, the type is read back rather than offered as a choice, the correction saves and shows on the permit. Then the fee is paid, and the Edit control is gone and replaced by the sentence saying the permit has been paid for and what to do instead.

**Both venue processes, 16 checks, all passing.** On pay now the resident is offered the Pay button straight away and there is no waiting notice, because there is no waiting. With the council set to approve first the booking is lodged as a request, no invoice is raised, the screen tells the resident the council is checking it and that they will be able to pay once it is approved, and there is no Pay button at all. An officer approves it, the notice tells the resident the fee of $165.00 can now be paid in the app, and the same screen then offers the Pay button with the waiting notice gone.

This driver got the wrong answer four times before it got the right one, and all four were the driver rather than the product: it clicked the list screen's own title, which is the element containing every booking card, so it opened the first booking instead of the one it had just made. It is recorded here for the same reason the harness mistakes in the gate pass write-up are: a measuring instrument that is wrong in a way nobody notices is worse than no measurement.

---

## 5. Suites and packaging

Gate green: **82 suites, 0 failures, 9,949 individual checks.** The resident portal suite is at 696, up 35.

Packaged and verified from a clean extract by re-hashing every shipped file against the manifest that travels inside the zip. Every one matches. The content identity is in `build-id.json` inside the zip and at `/api/health`.

When you unzip it, `http://localhost:3000/health` should say `the-resident-finishes-it-2026-10-01g`. If it says anything else the old server window is still running: close it fully before restarting.

---

## 6. Two things to decide, and one to be aware of

**The demonstration data is pay now throughout.** Every seeded venue inherits, and the council setting ships as pay now, so a resident books a hall in the demo and pays for it in the same sitting. To see the other process, change one dropdown under Venues and Fields, Settings. I did not seed a venue on the approve-first process, on the grounds that the demo should show the process you have chosen rather than two at once, but say so if you would rather it demonstrated both out of the box.

**A resident can edit, and cannot withdraw.** The edit window exists now; there is still no way for a resident to cancel their own permit application. They can cancel a venue booking and a waste collection. If somebody applies for the wrong permit type, the only honest instruction the product can give them today is to contact the council, which is the sentence it gives. Worth deciding before go-live, and it is small.

**One thing I have not changed.** An officer can still edit a permit by hand at any point in its life, including after it has been paid for and after it has been decided, and that is deliberate: a council has to be able to amend its own records, and the history now records when they do. The window in this release is the **applicant's** window, not the council's.

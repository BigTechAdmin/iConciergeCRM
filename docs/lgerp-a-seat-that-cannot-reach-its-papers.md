# LGERP, a seat that cannot reach its own papers

Build `a-seat-that-cannot-reach-its-papers-2026-10-05d`.

You published an agenda, put yourself on the elected members register, opened the resident app and there was nothing there. No section, no message, no clue. I reproduced it against a real server and it is a defect, not a configuration mistake on your part.

---

## What was actually happening

Four things have to be true before a councillor reads their own pack in the resident app:

1. a row on the elected members register **linked to a customer record**,
2. that row marked serving,
3. the customer record's own elected-member flag,
4. today inside the term dates on the seat.

Fail any one of them and the app shows **nothing and says nothing**. That silence is deliberate and it is right: an account that is not flagged as an elected member is never told the governance section exists, because telling an ordinary resident it is there is the hint this product refuses to give. The app does not even ask the server.

The problem is that the silence was also pointed at **you**. The condition easiest to miss is the customer link. It is one field at the bottom of the seat drawer, the warning about it was a flash message that is gone a moment later, and afterwards the register showed the inert seat looking exactly like a working one. So the only screen that could have told you could not, and the only screen that knew would not.

My reproduction, step by step, on the demonstration data:

| What the officer did | What the resident app did |
|---|---|
| Added the seat, no customer linked | `isCouncillor` false, no probe, nothing drawn, nothing said |
| Linked the seat to the customer record | Pack served immediately, four meetings listed, full scope |

So almost certainly your seat is not linked to the resident sign-in you were testing with, or is linked to a different customer record.

---

## The fix

**The register now says which seats cannot reach their papers.** A new "Own papers" column on Governance → Elected Members reads `Reachable` for a working seat and names the fault for one that is not: *Not linked to a sign-in*, *Term not started*, *Term ended*, *Customer link broken*, *Not serving*. Hovering gives the sentence that says what to change. A working seat gets a quiet word rather than a badge, because a badge on every row is a badge nobody reads.

**And a serving member who cannot reach their papers is called out above the grid**, by name, because that is somebody sitting in meetings without their business paper and it should not be something you have to go looking for. A former member who cannot reach theirs is just a former member, and the Term and Serving columns already say that.

**The refusal now says which of the four it is.** This was one sentence for four situations:

> This area is for serving councillors. If you have been elected recently, ask the governance team to add you to the elected members register.

It was true for exactly one of them. A member whose term has not started, a member whose term has ended and a member whose seat has been marked not serving are all **on** the register already, so that sentence sent three out of four to the governance team with the wrong question. It is also the only thing they get to read about it, because the app prints the server's own sentence where the menu entry would have been. Each state now has its own wording, saying what has to change and who changes it. The one nobody would ever guess is a seat that is fine in every respect while the customer record's flag has been cleared underneath it, which happens when somebody edits the customer in the customers module.

**The states are decided in the database, the wording in the application.** Migration 0288 adds `property.gov_councillor_block(customer_id)` for the member's end and `property.gov_seat_portal_state(councillor_id)` for the register's, both delegating "is this person serving" to the one function that has defined it since migration 0269, so none of the three can drift apart. The sentences live in `apps/api/src/governance/seat-portal-state.ts`, which is the split this module already keeps: the rule where every query plans through it, the words where they can be read and argued about.

**One smaller thing on the resident side.** If a governance officer linked the seat while the councillor had the app open, the app kept its earlier answer for the rest of the session, because the unflagged branch settles a refusal without asking the server and a refusal is final for a sign-in. They had to sign out and back in to see a section they had just been given. A verdict reached without asking the server is now re-opened the moment the flag turns true, and a verdict the server actually gave is still final.

---

## What this does not change

An ordinary resident is refused exactly as before, in words that reveal nothing: no term, no seat, no register of theirs. That is asserted, not assumed, because every one of the four new sentences admits that the councillor surface exists, and handing one of them to a resident would undo the reason the silence is there. The suite checks the plain resident gets the old general wording and none of the specific ones.

---

## And the gate caught my own change, correctly

Worth recording because it is the system working. The resident-app parity suite holds a static rule that an account never flagged as an elected member must be refused **without a sentence**, since explaining an area somebody may not enter is how they learn it is there. Adding a fourth argument to that call failed the check.

The behaviour was still right, so the check was reading the wrong thing: it matched the call text up to the closing bracket, which means it fired on an edit that did not touch the sentence at all. It now asserts what it is about, the sentence being null, and tolerates arguments after it. A guard that goes red on an unrelated edit teaches people to stop reading guards.

---

## What was checked

Gate green: **90 suites, 0 failures.**

- **Governance routes and the councillor pack: 73 checks**, up from 64. The nine new ones cover all four refusal states, the register column from both ends, that putting a seat right restores the papers, and that the resident silence stays silent.
- Re-run green alongside: Governance 414, Councillor Requests 67, Resident portal 763, Security 427, resident-app module parity.
- The resident PWA was re-exported, because the refusal fallback changed.

When you unzip it, `http://localhost:3000/health` should say `a-seat-that-cannot-reach-its-papers-2026-10-05d`. If it says anything else the old server window is still running: close it fully before restarting.

**To get yourself reading papers**, open Governance → Elected Members, look at the Own papers column on your own row, and fix whatever it names. If it says *Not linked to a sign-in*, open the seat and link it to the customer record behind the resident login you are testing with. Then reload the resident app, and My Meetings will be in the menu.

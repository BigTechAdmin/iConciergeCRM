# LGERP, the state lodges and the council is followed

Build `the-state-lodges-the-council-is-followed-2026-10-03b`.

A resident can now follow a development application or a complying development certificate in the app, and pay its fees. Lodgement stays where it belongs, on the NSW Planning Portal, and the app says so in as many words.

---

## 1. The decision that shaped the whole thing

In NSW a DA and a CDC are lodged on the **NSW Planning Portal**. That is the state's system, not the council's. A council app offering a second front door would be offering a lodgement the state never receives, and the resident would find that out weeks later when nothing had happened.

So there is no lodge route, there is no Apply button, and the suite asserts the absence of both. What the app does instead is the part a council actually owns, and it is the part the planning counter's telephone rings about:

> Where has it got to, how long will it take, what are you waiting on, and what do I owe.

The first card on the screen is where to lodge, with a link out to the Planning Portal, before anything else. Somebody who came here to apply meets that sentence before they go looking for a button that is not there. The address is a per-council setting rather than a constant, because the Planning Portal's own addresses have moved before and a council must be able to correct it without waiting for a release.

---

## 2. What a resident sees, and what they do not

**The statutory clock is the point.** A NSW application has a statutory assessment period, and the days **stop** while the council is waiting on the applicant. That is the single most misunderstood thing about an application: the resident thinks the council is sitting on it, the council thinks the resident is, and both are waiting. The screen says "0 of 40" and, when it is true, says plainly that the council is waiting on them and that is the one thing that will move it along.

**Most of the file is not theirs to read, and the server does not send it.** A council's record of an application carries other people's objections by name, another agency's internal referral advice, the assessing officer's identity and their inspection notes. The resident endpoint builds a **new object out of named columns** rather than filtering the staff one, so a field added to the register tomorrow cannot appear in an app by accident.

The suite proves that against a record that actually contains all of it: an objection is lodged by "Mrs Henrietta Objector" with her words, the Rural Fire Service responds with advice marked "not for release", an officer types a note about the applicant, and a draft condition is added. Then it checks the resident response for every one of them.

**Referrals are the one judgement call.** An applicant is entitled to know their application is with the Rural Fire Service and whether that body has come back, because it is the commonest reason an application sits. So the body and whether it has answered are shown; the answer is not.

**Conditions appear only once it is approved.** Before determination they are an officer's working draft, and a draft condition read as final is how somebody builds the wrong thing. After approval they are the applicant's own obligations and the commonest reason somebody opens the application again a year later.

---

## 3. Whose application is it

Two ways, and both are the council's own record rather than anything the resident asserts: the council recorded them as the applicant or the owner, or the council recorded them as a party with their customer record attached.

Deliberately **not** "anyone who currently owns the land". A development application on a property is a matter of public record in NSW and a council may well choose to show it to the owner, but the owner is not always the applicant, and the applicant's contact details, fees and correspondence are not the owner's business. If a council wants the owner on an application, an officer adds them, which is a decision with a person behind it.

**Then there is the one that arrives attached to nobody.** The Planning Portal's payload names a person and an address, not a council customer record, so an ingested application belongs to no one and the resident who lodged it would see nothing. "Track an application" is how they connect it.

The claim is not taken on trust and it is not taken on knowledge either. Knowing an application number proves nothing: they are sequential and they are printed on the notice stuck to the fence. What is required is that the application is against a property this council's own register says the resident **currently** holds, through the same entitlement the rates and property screens are scoped by, with `is_current` stopping a previous owner claiming an application on the house they sold.

**When it does not match, it says the same sentence every time.** Not "no such application", not "that one is not yours" — one answer that is true whether the reference is unknown, is somebody else's, or is on a property they do not own. A refusal that distinguishes those three is a lookup tool for the whole register. The suite asserts the two messages are byte for byte the same.

---

## 4. The money, which planning did not have at all

A development application fee could only be receipted at the counter, by an officer, with no card and no way to return it. That was survivable while an officer was the only person who could see an application. It stops being survivable the moment an applicant can read "$1,550 outstanding" in an app: a figure they can see and cannot pay is a bill and a telephone number.

Planning now has the three methods permits has, deliberately the same shape down to the names so an officer does not have to learn two money paths and a future reader can diff them:

- **What is owing**, read by the officer's panel and by the resident's Pay screen through the portal, so the two cannot be quoting each other different numbers.
- **A card**, through the same gateway, with the surcharge from the one council setting, a declined attempt recorded before it is raised, and the unpaid fees re-read under a row lock inside the transaction so a fee receipted at the counter a moment earlier cannot be paid twice.
- **A refund**, through the same service every other module refunds through. A refund of the whole payment reopens the fees; a part refund does not, because a planning fee is paid in full. That rule came from a real defect on the permits path, where $20 of a $120 fee and then the remaining $100 returned every cent and left the fee paid, so it is asserted here from the first day.

A **withdrawn** application is not collected on. A **refused** one is: the council did the assessment work, and the fee is for the assessment rather than for the answer.

---

## 5. One defect the design itself prevented

Nothing was found broken in the planning module, which is worth saying plainly rather than inventing a finding. What the work did close is a gap: the resident endpoints project rather than filter, and the security suite's own coverage census caught all six new routes as unclassified before they shipped. They are now in the table as identifier-bearing, so each is swept against another resident's application by a neighbour and by a stranger, and the claim route is swept with a reference the stranger legitimately knows.

---

## 6. And three items off the register

**A1, the untested writes.** The planning cluster is closed: ten routes, seven of them writes, that no suite named. The ratchet moved from **235 to 225**, and on the number that matters, from **119 to 112**. Among them were six removals — a party, a linked parcel, an inspection, a condition, a service record — none of which had ever been watched behave, and every one of which an officer reaches for when they have recorded something against the wrong person.

**A5, the accessibility report**, keeps its promise: the new section naming what has arrived since the last audit now lists the four screens this build adds.

**The two that are still open**, and honestly so. A4, the five resident screens never measured, needs the axe-core audit tooling that was installed outside this repository and is not in this environment. A7, the document migration loader against a realistic synthetic export, is a day's work on its own and is next.

---

## 7. What was checked

Gate green: **84 suites, 0 failures.**

- **Building and Planning: 231 checks**, up from 201. The card, the decline, the part-then-rest refund, and the ten routes nothing named.
- **Resident portal: 752 checks**, up from 712. The whole resident journey, and the privacy of it against a file that actually contains an objector, a referral response and an officer's note.
- **Security: 427 checks.** Six new resident routes classified and swept.
- **Driven in a browser on a phone-sized screen: 13 checks** — the Home tile, the list, the lodgement card, the detail screen with its clock and progress trail, and the pay screen.
- The resident PWA was re-exported, and both module parity and the resident boundary suite were re-run against the new bundle.

Screenshots are at `mockups/resident-development-applications.png` and `mockups/resident-development-application.png` inside the zip.

When you unzip it, `http://localhost:3000/health` should say `the-state-lodges-the-council-is-followed-2026-10-03b`. If it says anything else the old server window is still running: close it fully before restarting.

**One thing to decide.** The module ships **on**. A council that is not ready to put planning in front of residents switches it off under Administration, Modules, where it sits as "Development Applications" and names the staff Building and Planning module it depends on.

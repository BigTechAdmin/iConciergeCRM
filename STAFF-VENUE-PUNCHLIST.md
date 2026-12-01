# Venue Hire — Staff-side completeness review

A deliberate stock-take of the **staff** venue-booking module (and the engine behind it), so we can sequence the remaining work before building the resident app out further. Grounded in the current code, not memory.

**Legend:** ✅ Done and tested · 🟡 Partial / has a gap · ⛔ Missing

---

## 1. Booking lifecycle & workflow

| Capability | Status | Notes |
|---|---|---|
| Create booking (staff "Make booking") | ✅ | Venue, hirer, fee tier, times, custom fields, additional-details Yes/No. |
| Tentative / provisional hold (48h, per-venue policy) | ✅ | Hold → confirm-hold → request; expiry sweep lapses unconfirmed holds. |
| Request → Approve → Confirm → Complete | ✅ | Full status machine incl. Decline. |
| "Pay within 2 hours" hold + auto-cancel sweep | ✅ | `expirePendingPayments` releases unpaid within-2h bookings. |
| Double-booking prevention + shared-use conflicts | ✅ | Availability check excludes self on edit. |
| Cancel booking | 🟡 | Cancels + auto-refunds the **bond**, but does **not** refund a paid hire fee and has no cancellation-fee policy (see §3). |
| Cancellation reasons / audit trail | 🟡 | Stores a free-text reason; no structured reason list or cancellation policy. |
| No-show / partial-attendance handling | ⛔ | No distinct outcome; today it's Complete or Cancel. |

## 2. Money in — invoicing & payments

| Capability | Status | Notes |
|---|---|---|
| Hire-fee invoice raised to AR on approval | ✅ | Ties to GL (debtors, revenue, GST). |
| Itemised, banded fees (business vs after-hours) | ✅ | Hire + supervision + application + insurance + bond. |
| Fee categories (hire tiers) + adopted fee schedule | ✅ | Category can override venue rate / link to a schedule item. |
| Take payment (staff) via **BPOINT gateway** | ✅ | Authorise → receipt → GL; approve & decline paths; card type + last-4 only. |
| Card surcharge (council-configurable) | ✅ | Auto-applied to card, previewed; cash exempt. |
| Part-payments against the invoice | ✅ | Multiple receipts until balance clears. |
| Cash / EFTPOS / other tender types | ✅ | Non-card methods bypass the gateway. |
| Simulator + live gateway modes | ✅ | Test cards recognised; live is a config switch. |
| Payment plans / instalments | ⛔ | No scheduled instalment plan. |

## 3. Money out — refunds, bond, adjustments  ← **the main gap cluster**

| Capability | Status | Notes |
|---|---|---|
| Bond held on approval; released/forfeited on Complete | ✅ | Forfeit posts to revenue; refund reverses the hold. |
| Bond auto-refunded on cancellation | ✅ | Bond only. |
| **Refund a hire-fee payment (full)** | 🟡 | The engine supports it (`PaymentsService.refund`) but it's only reachable from the **Payments register**, not from the booking. |
| **Partial refund** | 🟡 | Supported in the engine (refund by amount); not surfaced on the booking, and no venue-specific reason. |
| **Custom-amount refund** | 🟡 | Same as partial — amount is free-entry in the engine; no booking-level action. |
| **Refund action on the booking itself** | ⛔ | No "Refund" in the booking action menu or the Payments panel — staff must leave the venue screen and find the transaction. |
| **Cancellation *with* a hire-fee refund** | ⛔ | Cancel refunds bond only; a paid hire fee is stranded (must be refunded separately in the register). |
| Cancellation fee / % retained on refund | ⛔ | No policy (e.g. keep 10% / keep booking fee). |
| Downward price edit on a **paid** booking | 🟡 | Currently **blocked** by design — needs a credit/refund path to resolve (we flagged this). |
| Credit note (rather than cash refund) | ⛔ | No AR credit-note-to-account option. |
| Waiver / concession / manual price override on hire fee | ⛔ | Only the application/insurance one-offs can be waived (via flags); no pensioner/community discount or manual override on the hire fee. |
| Refund receipt / remittance document | ⛔ | No printable refund confirmation. |

## 4. Editing & recurring series

| Capability | Status | Notes |
|---|---|---|
| Full edit — venue, hirer, fee tier, time, details | ✅ | Re-prices; re-issues the **unpaid** invoice; adjusts held bond. |
| Series edit scope — this / this & following / all | ✅ | Shared fields + time-of-day propagate; paid/clashing occurrences skipped and reported. |
| Skipped-occurrence report surfaced in the UI | 🟡 | Returned by the API; the staff drawer doesn't yet *show* which occurrences were skipped and why. |
| Add / remove a single occurrence from a series | ⛔ | Can't insert an extra date or delete one occurrence while keeping the series. |

## 5. Documents & communications

| Capability | Status | Notes |
|---|---|---|
| Booking confirmation PDF | ✅ | Reference, hirer, times, itemised lines, surcharge line. |
| Tax invoice document | 🟡 | Invoice exists in AR; no venue-branded invoice PDF from the booking. |
| Payment / receipt document | 🟡 | Receipt number recorded; no printable receipt from the booking. |
| Automated emails (approval, payment, reminder, cancellation) | ⛔ | No notification triggers on the staff side. |
| Booking/lease/hire agreement + conditions of hire | 🟡 | Free-text conditions field only; no agreement template or e-acceptance. |

## 6. Reporting & reconciliation

| Capability | Status | Notes |
|---|---|---|
| Bookings dashboard (KPIs, donuts, trend) | ✅ | Received / confirmed / tentative etc. |
| Summary + breakdown by field/venue | ✅ | |
| "Incomplete hours or fees" worklist | ✅ | Flags bookings missing hours/fees. |
| Bond reconciliation to GL (2500) | ✅ | Proves held bonds tie to the ledger. |
| Register export (Excel/PDF) | ✅ | On the Search Bookings grid. |
| Revenue / occupancy / utilisation reports | ⛔ | No venue revenue-by-period or utilisation report. |
| Refunds & write-offs report | ⛔ | Follows once refunds are booking-native. |

## 7. Admin & configuration

| Capability | Status | Notes |
|---|---|---|
| Venues, sub-venues/fields, master hierarchy | ✅ | |
| Custom booking fields (per venue) incl. Yes/No | ✅ | Required-field enforcement. |
| Venue/event/facility types (managed lookups + "Show all") | ✅ | |
| Business hours, exclusions/blackouts | ✅ | |
| Fee schedule + copy/apply-to-fields | ✅ | |
| Tentative-hold policy per venue | ✅ | |
| Payment gateway config (BPOINT, mode, secrets masked) | ✅ | |
| Card surcharge %, business hours settings | ✅ | |
| Roles / permissions for money actions (who can refund/waive) | 🟡 | `venue.edit` gates edits; refund/waive-specific permissions not yet separated. |

---

## Recommended sequence (staff-first)

**Block A — Refunds, booking-native (the thing you asked for; unblocks the most).**
1. A **Refund** action on the booking (action menu + Payments panel) that drives the existing `PaymentsService.refund`: full, **partial**, and **custom amount**, plus bond refund — with a venue reason and a printable refund confirmation.
2. **Cancel-with-refund**: cancellation offers to refund the hire fee (full or per a cancellation policy) alongside the bond, in one step.
3. **Credit/refund path for downward edits**: when an edit lowers the price on a paid booking, offer to refund/credit the difference instead of blocking.
4. (Config) A simple **cancellation-fee / retained-amount policy** so 1–2 aren't ad-hoc.

**Block B — Concessions & overrides.** Pensioner/community discount and a manual hire-fee override/waiver with a reason — common council requirement and feeds refund maths cleanly once Block A exists.

**Block C — Documents.** Venue-branded tax invoice + receipt + refund PDFs; then the hire agreement/conditions with acceptance.

**Block D — Reporting.** Revenue/occupancy/utilisation and a refunds & write-offs report — best done after A–B so the money data is complete.

**Then** bring the **resident app** up to the settled subset (browse, book, pay, view, edit, cancel — residents don't self-refund), and add notifications last so they cover the finished flows.

**Suggested immediate next step:** Block A, item 1 — the booking-native full/partial/custom refund — since the engine already supports it and it closes the biggest operational hole.

# LGERP — Statutory Rating Worked Examples (NSW)
### For review by a rating professional

This document sets out, in plain arithmetic, how LGERP calculates each statutory
rating figure, with the *Local Government Act 1993* (NSW) reference behind it and
the expected result worked by hand. Every example here is also an **automated
test** (`db/statutorytest.js`) that runs the real calculation engine on a
controlled scenario and asserts the figure to the cent — so this document and the
system are guaranteed to agree.

**What this is and isn't.** This is an *arithmetic* validation: it proves the
system computes what these rules say it should. It is **not** a legal opinion and
does not replace a rating professional's or auditor's review of how the Act is
*interpreted* (which sections apply, category eligibility, local policy). The
intent is to give that reviewer a precise, transparent statement of the maths so
their review is about interpretation, not chasing numbers.

**The controlled setup** used for every example below:

- Ordinary rate: **0.2000 cents in the dollar** (i.e. `rate_in_dollar = 0.002`),
  no base amount, **minimum $580.00**.
- Domestic waste management: **fixed $400.00**.
- Rate peg: **4.0%**.
- Pensioner concession: **50% of eligible rates & charges, capped at $250.00, of
  which the State funds 55%** (the standard NSW pensioner concession).

---

## WE-1 — Ad valorem rate, above the minimum
**Reference:** LG Act s.548 (minimum amounts), s.499 (ordinary rate); ad valorem
principle s.497(a).

Land value **$350,000** × 0.002 = **$700.00**. That exceeds the $580 minimum, so
it stands. Plus the $400 waste charge → **year total $1,100.00**.

> System result: ordinary $700.00 (minimum not applied), waste $400.00, total
> $1,100.00. ✓

## WE-2 — Minimum rate applies
**Reference:** LG Act s.548 (a council may set a minimum amount).

Land value **$200,000** × 0.002 = $400.00, which is **below** the $580 minimum, so
the ordinary rate is lifted to **$580.00**. Plus waste $400 → **total $980.00**.

> System result: ordinary $580.00 (minimum flag set), total $980.00. ✓

## WE-3 — Pensioner concession (50%, $250 cap, 55% State-funded)
**Reference:** LG Act s.575 (eligible pensioner reduction); the State subsidises a
proportion of the concession granted.

Eligible amount = ordinary $700 + waste $400 = **$1,100**. 50% = $550, which
exceeds the **$250 cap**, so the concession is **$250.00**. Of that, the State
funds 55% = **$137.50**, and the council funds the remaining **$112.50**. Net
payable by the ratepayer = 1,100 − 250 = **$850.00**.

> System result: rebate $250.00; net $850.00; government claim $137.50; council
> $112.50. ✓

## WE-4 — Rate-peg capping at 4.0%
**Reference:** LG Act s.506–508 (rate peg / special variation); IPART sets the
annual peg.

The prior year's ordinary charge was **$1,000**. The capped ceiling is
1,000 × (1 + 4.0%) = **$1,040.00**. This year's uncapped charge would be
$600,000 × 0.002 = **$1,200.00**, so it is **capped down to $1,040.00**, and the
uncapped $1,200.00 is recorded for audit.

> System result: ordinary $1,040.00 (capped flag set), uncapped $1,200.00. ✓

## WE-5 — Full exemption (non-rateable land)
**Reference:** LG Act s.555 (land that is not rateable).

Land exempt under s.555 is **not rateable at all** — no ordinary rate and no
charges. Year total = **$0.00**.

> System result: $0.00 levied. ✓

## WE-6 — Exempt from the ordinary rate only
**Reference:** LG Act s.556 (land exempt from ordinary rates but still liable for
certain charges, e.g. domestic waste).

The ordinary rate is **not** levied, but the waste charge still is. Year total =
**$400.00**.

> System result: ordinary $0.00, waste $400.00, total $400.00. ✓

## WE-7 — Postponed rates (subdivision potential)
**Reference:** LG Act s.585–590 (postponement of rates where land is valued on a
potential-use basis); the difference is postponed, not waived.

Full ordinary rate on the $800,000 value = $800,000 × 0.002 = **$1,600.00**. The
attributable (reduced) value is **$300,000**, so the **payable** ordinary rate is
$300,000 × 0.002 = **$600.00**. The remaining **$1,000.00 is postponed**.
Payable + postponed = 600 + 1,000 = **$1,600.00** = the full charge (nothing is
lost; the postponed amount is carried, to be written off after five years under
s.591 if the potential is never realised).

> System result: payable $600.00, postponed $1,000.00, and they reconcile to the
> full $1,600.00. ✓

## WE-8 — Overdue rates more than 5 years (Section 721 certificate)
**Reference:** LG Act s.721 (a rating certificate must disclose overdue rates);
the five-year mark is significant for recovery under s.713.

An assessment carrying **$900.00** of rates that first fell due **six years ago**
and remains unpaid is flagged on the Section 721 register, with the outstanding
arrears reported as **$900.00**.

> System result: flagged, arrears outstanding $900.00. ✓

---

## Notes for the reviewer

- **Interest on overdue rates (s.566)** accrues at the Minister-set maximum
  (10.5% for the modelled year) on the overdue balance from the day each
  instalment falls due. It is exercised by the rates test suite (`db/ratestest.js`)
  rather than hand-worked here because it is date-dependent; a worked interest
  example can be added on request.
- **Rounding** is to the cent throughout; instalments are apportioned so they sum
  exactly to the net levy (the last instalment takes the rounding remainder).
- **Rebate distribution** across multiple eligible charges is proportional to each
  charge, with the government/council split applied per charge, summing exactly to
  the assessment's concession.
- The section references are to the *Local Government Act 1993* (NSW) as the
  author understands it; **confirming the correct section and eligibility for each
  scenario is exactly the interpretation review this document is meant to
  support.**

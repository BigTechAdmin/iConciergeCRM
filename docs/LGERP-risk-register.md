# The risk register (WP09.03)

Migration 0430. Test: `db/risktest.js`. Screen: People & Payroll, Risk Register.

An organisational and operational risk register in the shape AS ISO 31000 describes: identify, assess, treat, monitor.

## Identify

A risk is recorded with a line saying what could happen, its causes and consequences, a category (strategic, operational, financial, compliance, reputational, work health and safety, environmental, technology, project, service delivery), whether it is organisational or operational, the team it sits with and the person who owns it. Each gets a reference (RSK0001 and on).

## Assess

Likelihood (rare to almost certain) and consequence (insignificant to catastrophic) are each rated 1 to 5, three times:

- **before the controls** (inherent);
- **with the controls in place** (residual), along with what the controls are and how well they work;
- **where the council means to get it to** (target), optionally.

The rating is likelihood times consequence, banded low (1 to 4), medium (5 to 9), high (10 to 14) or extreme (15 to 25). A risk cannot rate higher with its controls than without them. **The matrix and its bands are a proposal for the council to confirm against its own risk management framework.**

## Treat

Actions are added to a risk with an owner and a due date, and move from planned to in progress to done (dated) or cancelled (with a reason). A treatment past its due date is shown as overdue on the risk and counted on the register.

## Monitor

- Each risk is reviewed on a cycle of 1 to 36 months (six by default). A review records the likelihood and consequence found, how well the controls are working and what the review found. The risk takes the reviewed rating and its next review falls a cycle on. Every review is kept.
- A risk past its review date is shown as overdue.
- **The council's appetite.** For each category, the council sets the highest band it will accept with the controls in place. A risk above it is drawn out. Until the council sets an appetite for a category, nothing in it is called above appetite.
- **The heat map** places each open risk by its likelihood and consequence with the controls, and counts the risks in each band, above appetite, with a review overdue and with treatments overdue. Selecting a cell lists its risks.
- **Needs attention** narrows the register to risks above appetite, with a review overdue or with a treatment overdue.

A risk is closed with a reason, and then takes no new treatment or review; reopening one also needs a reason, which is recorded in its review history. Every change is in the audit trail.

## Who can use it

It sits with WHS under People & Payroll. Anyone who can read People can read it; changing it needs people.edit. Residents cannot reach it.

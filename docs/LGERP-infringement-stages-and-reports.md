# Infringement enforcement stages, notices and reports (M17)

Migration 0395. Test: `db/infstagetest.js`. Screens: Infringements, Enforcement Stages and Infringement Reports.

## The stages are the council's to set

Each stage has:

- its order;
- the number of days after the previous stage (or after the notice fell due) it begins;
- the additional fee it adds;
- the status it puts the notice in;
- the notice it sends.

A council changes them when the regulations change, without a release. Two sets are supplied as proposals, and the fees in both are placeholders to confirm:

| Jurisdiction | Stage | Days after | Fee | Status |
| --- | --- | --- | --- | --- |
| WA | Infringement notice issued | 0 | none | Served |
| WA | Final demand | 28 | $25.50 | Final demand |
| WA | Registered with the Fines Enforcement Registry | 28 | $72.00 | Registered |
| NSW | Penalty notice issued | 0 | none | Served |
| NSW | Penalty reminder notice | 21 | none | Final demand |
| NSW | Referred to Revenue NSW | 28 | $65.00 | Referred |

The council chooses its jurisdiction. Changing stages needs `admin.config`.

## Moving notices on

An unpaid notice moves to the next active stage once the days for that stage have run. When it moves:

- its status changes;
- the stage's fee is added to what is owed on its charge, so paying the notice at the counter or in the app pays the fees too;
- the fee and the stage are recorded in the notice's history;
- the stage's notice is sent.

An officer with `infringements.decide` can first see what would move as at any date, then move them. A council can also switch on moving notices once a day by themselves; it is off until the council turns it on.

A notice that is paid, withdrawn, cautioned, under review or court elected does not move. A notice at final demand or registered is still payable. Paying it in full marks it paid; a reversed payment puts it back at the stage it had reached.

## The notices

The infringement notice, the final demand and the notice of referral are printable pages showing:

- the offence, when and where;
- the penalty;
- each stage's costs with the date added;
- the amount payable.

A notice goes to the offender's in-app inbox and email where the council holds a customer record for them and they accept electronic notices. Otherwise it goes on the print run. The mail-out sends a kind of notice for the notices chosen and opens one print run of the rest. A run can also be printed without sending anything.

## The Fines Enforcement Registry lodgement file

A CSV of the unpaid notices at the registration stage. Columns:

- notice number;
- offence date, code and description;
- name, address and vehicle;
- penalty, costs and balance;
- the date registered.

The layout is a proposal to confirm with the Registry. Nothing is transmitted; the file is downloaded and lodged by the council.

## Reports

**Trial balance.** As at any date, every unpaid notice with its penalty, additional fees and balance payable, and the same by offence type with totals. Penalty plus fees equals the balance.

**Infringement listing.** For notices issued in a period, optionally for one offence: notice, offence, date, status, penalty, fees and balance. The offender's name, address and vehicle appear only when the officer asks for them, so the listing can be passed on without them. It exports to CSV either way.

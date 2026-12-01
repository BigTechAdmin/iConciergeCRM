# LGERP, your property now, the rates on proof

Build `property-links-2026-10-31a`.

## What you asked

A resident should not have to wait for the council before they can use the app. If they say they rent, they must never see the rates assessment number or be able to pay rates for that property. Put the onus on the person registering to confirm their rates assessment, without stopping them linking the property. And: how is the council supposed to verify the address on the staff side?

## How it worked before

Adding a property in the app lodged a claim. Nothing was linked until an officer opened Customers, Property Claims, found the property, satisfied themselves the resident was connected to it and pressed Approve. Until then the resident had no bin days, no zoning and could not lodge a request against their own house. The officer's drawer did not even show who the council already held as owner, so the comparison had to be made in another screen.

Two faults showed up on the way:

- **A claim was never closed when the property arrived another way.** That is the screenshot: "2 Worth St, Chullora, with the council to verify" above the same 2 Worth St, already linked. Every claim in that state is now closed by the migration, and a new one is closed the moment the resident links the property.
- **"Pay my rates" was drawn on every property**, including one the resident rents. The server never let a renter see the landlord's account, but the button sat there and opened an empty screen. It is now drawn only where the resident holds the rates account.

## How it works now

Two different things are separated, because they carry different risk.

**The property.** Bin days, zoning, service requests, waste bookings and permits against it. None of that is private to the owner, so the resident links the property themselves and has all of it immediately, at sign-up or from My Properties.

**The rates account.** Balance, ledger, notices, paying, direct debit and hardship. That is the owner's private financial affairs, so it opens only when an owner or managing agent proves they hold the rates notice. A renter or occupier never gets it, whatever they type: the server refuses, and the database itself refuses to store a renter with rates access.

What the resident does:

1. At sign-up (optional) or on Add a Property, they give the address and choose one of four plain answers: I own it (or pay the rates), I rent it, I manage it for the owner, I live here.
2. If the address matches the council's property list, it is linked straight away. Sign-up accepts "2 Worth St, Chullora" for "2 Worth Street, Chullora NSW 2190", but only when exactly one property matches, so "2 Worth St" can never land on "12 Worth St". Anything that does not match goes to the officer as a claim, exactly as before.
3. An owner or agent then enters the **assessment number and the total on their latest rates notice**, either on the same screen or later from My Properties. When both match, the rates account opens. A renter is never asked.

Why both numbers, not just the assessment number: the assessment number alone is printed on every notice and on every planning certificate, and is often sequential. Somebody who has seen one notice, or can guess, could open another owner's balance, ledger and name. Asking for the amount on the latest notice means they must actually hold the current notice. A council that wants the lighter check can choose "assessment number only" on the settings described below.

Protections around the check:

- A wrong answer never says which half was wrong, so it cannot confirm an assessment number to somebody guessing.
- Five wrong attempts lock the check for 24 hours (both are council settings). The property itself keeps working while the rates check is locked.
- Ten attempts an hour per resident across all properties, so nobody can walk the register.
- What the resident typed is never stored, because a wrong guess may be somebody else's account number.
- If no rates notice has been issued yet (a new assessment), the attempt is not counted against them; it goes to an officer instead.

A resident can change how they are connected (a renter who has bought the place) and the rates proof starts again. They can remove a property they added. A property the council holds on its own record can only be changed by the council.

## How the council verifies, on the staff side

The officer no longer stands between a resident and the app. They check afterwards, and only where a person is needed.

**Customers, Resident Property Links** (new screen). Four tabs:

- **Needs a look**, ordered by what most needs a person: a rates check the app could not make (no notice yet), a check locked after too many attempts, and a resident who proved the notice but whose **surname is not on the owner or ratepayer record**. That last case is usually a spouse, a company, or a new purchaser before the transfer is recorded, and occasionally a problem; the screen says which owners the council holds so the officer can decide.
- **Rates checks**, just the ones waiting on an officer.
- **All linked** and **Ended**.

Opening a link shows the resident, what they said they are, the rates status, the owners and assessments on the council's own records, and the full history. The officer can:

- **Confirm** it, nothing to do.
- **Query** it with a note.
- **Give rates access**, choosing the assessment, with a note of how they checked (for example "agency agreement sighted"). The resident is told.
- **Remove rates access**, with a reason.
- **Unlock** a locked check.
- **Add to the property record**, which makes the resident an owner, agent, tenant or occupier on the council's own register. This is the only way a resident's own statement becomes the council's record, and it carries the officer's name and note.
- **Remove the link**, with a reason. The resident is told the property was removed, not the reason.

**What a self-declared link is NOT.** It lives in its own table and is never written into the council's ownership record. Nothing on the staff side (the owner on a certificate, the rates roll, notices to owners, proof of residency for a parking permit) treats "the resident said so in the app" as the council's own answer.

**Customers, Property Claims** is unchanged in purpose and still holds the addresses the register could not place. Its review drawer now shows, as soon as the officer picks the property, who the council holds as owner and ratepayer and whether the assessment number the resident gave matches. A closed claim ("you linked it yourself") appears under a new **Closed** tab.

**The settings**, on the Resident Property Links screen under "How residents link properties":

| Setting | Default |
| --- | --- |
| Residents link a property themselves and use it straight away | On. Off restores the old behaviour, every property waits for an officer. |
| To open the rates account, an owner or agent must give | Assessment number and latest notice amount. Alternatives: assessment number only, or nothing online (an officer checks every one). |
| Wrong attempts before it locks | 5 |
| Locked for | 24 hours |

## The resident app folders

Your `apps/MobileApp` folder is now the one I edit. Its `package.json`, `tsconfig.json` and `.git` are untouched. The release gate still builds the resident web app from `apps/mobile`, which a hundred or so scripts and suites point at, so rather than move all of that in one delivery the two are kept as twins: source is edited in `apps/MobileApp/src` and copied to `apps/mobile/src`, never the other way. Your rename of `bootstrap.ts` to `runBootstrap.ts` (the Windows case clash with `Bootstrap.tsx`) is now in both. A new gate suite, `db/mobiletwintest.js`, fails if the two `src` folders ever differ or if two files in either differ only by case. The zip leaves out `node_modules` and `.git` as it always has, so keep your own working copy of those.

One thing worth knowing: with TypeScript 6.0.3 installed, `npx tsc` in `apps/MobileApp` stops on its own tsconfig (`baseUrl` is reported as removed). Expo's export does not type-check, so building is unaffected, but a type-check there needs `baseUrl` replaced by `"paths": {"@/*": ["./src/*"]}`. I have not changed your tsconfig.

## Where it lives

| | |
| --- | --- |
| Migration | `0325_resident_property_links.sql`: the link and its history, the view every resident read now asks, the address key, the closed claim state |
| API | `apps/api/src/customers/property-links.service.ts`; resident routes under `/api/portal/property-links`; staff routes under `/api/customers/resident-links` |
| Staff screen | `apps/web/src/ResidentPropertyLinks.tsx`; `PropertyClaims.tsx` shows the owners of record |
| Resident app | `components/PropertyLinking.tsx`, `AddPropertyScreen`, `PropertiesScreen`, `RegisterScreen` |
| Tests | `db/propertylinktest.js` (75 checks), `db/mobiletwintest.js`; the security suite now sweeps the three new routes that name a property |

The sign-up screen also stopped promising that an email address the council already holds links the new account automatically. It has not done that since that was found to be a way to take over an account.

## The requirements list

All 439 items in LGERP Combined Build Requirements v0.1 were checked against the code. Five are met today, 289 partly, 145 not at all. The register, with the evidence and the gap for each item, is `docs/LGERP-requirements-coverage-2026-10-31.md`, and as a spreadsheet alongside this delivery. Building starts with Release 1 (M01 approvals, access control and audit) in the next delivery.

# LGERP, privacy obligations in WA and NSW

Requirements list v0.1, Release 1, module M03, WP18.08. Delivered in build `m05-2026-11-01a`.

This document maps what LGERP does to the privacy law a council works under. A Western Australian council works under the **Privacy and Responsible Information Sharing Act 2024 (WA)** (the PRIS Act): its Information Privacy Principles (IPPs) apply from 1 July 2026, and its notifiable information breach scheme from 1 January 2027. A New South Wales council works under the **Privacy and Personal Information Protection Act 1998 (NSW)**, including its Mandatory Notification of Data Breach scheme (Part 6A).

Software cannot make a council compliant on its own. For each principle this sets out what LGERP provides, and what remains the council's to do. Where the council has a choice to make, it is named.

## The 11 Information Privacy Principles (WA)

| IPP | What it asks | What LGERP provides | What the council does |
| --- | --- | --- | --- |
| 1. Collection | Collect only what is needed, fairly, and tell people why | Forms and the resident app collect only the fields each service type is set up to ask for; every field is configurable, so an unneeded one can be removed. The resident app shows a privacy note wherever a choice has a privacy consequence. A customer record carries whether consent was given | Decide what each form asks; write the collection notice; keep the forms lean |
| 2. Use and disclosure | Use for the purpose collected; a secondary purpose only in limited cases, documented first | Role-based access, so an officer sees only the modules their role opens. Every read of a resident's record in the customer and property screens is logged, and every change is in the tamper-evident audit trail. Referrals to other authorities are recorded with what was sent and why | Set roles to need-to-know; document any secondary use before it happens |
| 3. Information quality | Keep it correct, complete and up to date | Address validation against the property register; duplicate customer detection and merge; residents can update their own contact details in the app | Review and correct records; run the duplicate checks |
| 4. Information security | Protect it; destroy or de-identify it when no longer needed | Encryption of credentials, MFA secrets and attachments at rest; encrypted backups; multi-factor sign-in and single sign-on; sessions that end on deprovisioning; retention review and erasure by de-identification that keeps statutory records; disposal under the State Records authorities with legal holds | Choose and enable the hosting encryption; run the retention review; keep the keyring copy safe |
| 5. Openness and transparency | A plain-language privacy policy, including any automated decision-making | The facts the policy needs: what is collected (the form configuration), where it is held, and where automated suggestions are used (see IPP 10) | Write and publish the policy |
| 6. Access and correction | Let people see and correct their information | A resident signed in to the app sees only their own requests, properties, rates and permits, scoped to their own customer record. Staff can export a person's records for an access application | Process access applications under the Freedom of Information Act 1992 (WA), which governs access for public bodies |
| 7. Unique identifiers | Assign or adopt identifiers only when needed | LGERP numbers customers, properties and assessments with its own references. It does not use a tax file number, licence or Medicare number as anybody's identifier; tax file numbers exist only on employee payroll records, where the law requires them | Avoid asking residents for government identifiers a service does not need |
| 8. Anonymity | Let people deal with the council without identifying themselves where possible | A service request can be lodged as anonymous, and staff screens then show "Anonymous" in place of the name | Decide which services can be anonymous |
| 9. Disclosures outside Australia | Only send overseas when the rules are met | LGERP runs on the council's own machines or its chosen Australian hosting. The one outbound feature that can leave Australia is the optional AI intake for service requests: when it is switched on, the text a resident types is sent to the AI provider the council configures in AI Intake Settings. It is off unless the council turns it on, it can point at any provider or endpoint the council chooses, and with it off the on-device matching does the same job without anything leaving | Decide whether to use AI intake, and with which provider and region; record that decision in the privacy policy |
| 10. Automated decision-making | Assess the risks, tell people, and offer human involvement | Automated suggestions in LGERP are suggestions: AI intake proposes a service type and address and the resident confirms or changes them, and every request is then worked by an officer. Nothing is refused, charged or decided about a person by the system alone | Assess and record the risk of any automation it switches on; say so in the privacy policy |
| 11. De-identified information | Protect it, and do not re-identify | The reporting schema for Power BI leaves out bank details, tax file numbers, dates of birth and hardship circumstances. Test and training copies can scramble contact details and mask names, addresses and identity numbers. An erased person is replaced with a marker, never restored | Control who holds a reporting login; scramble any copy that leaves the council's own staff |

## Notifiable breaches (WA from 1 January 2027, NSW since November 2023)

Both schemes ask a council to contain a suspected breach at once, assess it within 30 days, and if serious harm is likely, notify the Commissioner and the people affected as soon as practicable. Both expect a register of every breach, notified or not.

LGERP's **Privacy and Erasure, Information Breaches** is that register:

- **Recorded the moment it is suspected.** The 30 days to assess run from the suspicion, and the register shows the date the assessment is due and flags it when it is overdue.
- **The scheme follows the council.** A WA council records under the PRIS Act and a NSW council under the NSW scheme, by default. Either can be chosen for a particular breach.
- **Contained, assessed, notified.** The officer records when the breach was contained and how, the written assessment of whether serious harm is likely, and then when the Commissioner and the people affected were notified and how. Where notifying would prejudice an investigation or put someone at risk, the exception relied on is recorded instead.
- **Closed properly.** A breach assessed as likely to cause serious harm cannot be closed until both notifications, or the exception, are recorded. Every breach records what was done to stop it happening again before it closes. The database enforces the first rule as well as the screen.
- **The statement for the Commissioner.** One button produces a draft statement holding what the schemes ask for: what happened, how and when, how many people, the kinds of information, the assessment, the steps taken, what people were told and the estimated cost. The privacy officer checks it and sends it in the Commissioner's approved form.
- **It names nobody.** The register counts the people affected and lists the kinds of information. It never holds their names, so the register of a breach is not a second copy of it.
- **Who.** Anyone with Privacy can read the register. Recording, assessing and closing a breach needs **Record, assess and close information breaches**, which the Privacy Officer role holds. Every change is in the audit trail with the officer who made it.

What the council does: adopt and publish its information breach policy (WA public entities must have one, and NSW agencies must publish a data breach policy), name who assesses, and report assessed breaches in its annual report where that is required.

## Where it lives

| | |
| --- | --- |
| Migration | `0338_information_breaches.sql` |
| API | `privacy/breach.service.ts`, `privacy/breach.controller.ts` |
| Screen | Privacy and Erasure, Information Breaches |
| Tests | `db/breachtest.js` |

# iConciergeCRM, privacy obligations in Victoria

Build Specification BTC-SPEC-CRM-001, CRM-12. Delivered in build `crm-2026-11-03b`; PROS 07/01 added in `crm-2026-11-03d`. The companion of the WA and NSW document (LGERP-privacy-wa-and-nsw.md).

A Victorian council handles personal information under the **Privacy and Data Protection Act 2014 (Vic)** (the PDP Act) and its 10 **Information Privacy Principles** (IPPs). Health information is handled under the **Health Records Act 2001 (Vic)** and its 11 **Health Privacy Principles** (HPPs). Its public records are kept and disposed of under the **Public Records Act 1973 (Vic)**, through the retention and disposal authorities issued by Public Record Office Victoria (PROV).

Software cannot make a council compliant on its own. For each principle this sets out what iConciergeCRM provides, and what remains the council's to do.

## The 10 Information Privacy Principles

| IPP | What it asks | What iConciergeCRM provides | What the council does |
| --- | --- | --- | --- |
| 1. Collection | Collect only what is needed, lawfully, fairly, and tell people why, who to contact, how to get access, and what happens if they do not give it | Forms and the resident app ask only for the fields each service type is set up to ask for. A **collection notice** shows wherever the app or portal collects something: registering, reporting a problem, and making a complaint. Each is the council's own wording, or until it writes one, a Victorian default naming the PDP Act and the Health Records Act (Privacy and Erasure, Collection Notices) | Adopt or rewrite the notices; keep each form lean |
| 2. Use and disclosure | Use and disclose only for the primary purpose, or a related secondary purpose the person would expect, or as the law allows | Roles limit what each officer can open. Every opening of a customer, a request or a document is logged (Who Viewed Records), and every change is in the audit trail. Referrals to other authorities record what was sent and why. Outbound webhooks carry record ids and references, never a resident's name or contact details | Set roles to need to know; record any secondary use before it happens |
| 3. Data quality | Keep it accurate, complete and up to date | Address validation against the property register; duplicate customer detection and merge; residents keep their own contact details current in the app; the postcode is checked against the state | Review and correct records; run the duplicate checks |
| 4. Data security | Protect it from misuse, loss and unauthorised access; destroy or de-identify it when no longer needed | Encryption of credentials, second-factor seeds, connection secrets and attachments at rest; multi-factor sign-in; single sign-on by OpenID Connect or SAML 2.0; sessions ended when an account is switched off; retention review and erasure by de-identification; disposal under a loaded authority with legal holds | Choose and enable the hosting encryption; run the retention review |
| 5. Openness | A clear policy on how personal information is managed | The facts the policy needs: what is collected (the form configuration), where it is held, which AI features are switched on and with which provider (AI Features), and the collection notices | Write and publish the privacy policy |
| 6. Access and correction | Let people see and correct their information | A resident signed in to the app sees only their own requests, complaints, properties, rates and permits, scoped to their own customer record. Staff can export a person's records for an access request | Handle access requests, under the Freedom of Information Act 1982 (Vic) where that applies |
| 7. Unique identifiers | Assign or adopt identifiers only where necessary | iConciergeCRM numbers customers, properties, requests and complaints with its own references. It does not use a government identifier as anybody's identifier | Avoid asking residents for identifiers a service does not need |
| 8. Anonymity | Let people stay anonymous where lawful and practicable | A service request can be lodged anonymously, and staff screens then show "Anonymous". Help and information articles are readable without signing in | Decide which services can be anonymous |
| 9. Transborder data flows | Send personal information outside Victoria only where the rules are met | iConciergeCRM runs on the council's own machines or its chosen Australian hosting. The features that can send text elsewhere are the AI features (intake, search, suggested replies, triage), each off until the council switches it on, each pointing at the provider and region the council configures, and each logged. With them off, on-device matching does the same work and nothing leaves | Decide whether to use AI features, with which provider and region; record it in the privacy policy |
| 10. Sensitive information | Collect sensitive information (racial or ethnic origin, political opinions, religious beliefs, sexual orientation, criminal record and similar) only with consent or as the law allows | No form asks for sensitive information unless the council adds a field for it. Complaints about staff conduct and privacy are restricted to the officers who handle them | Do not add fields for sensitive information without a lawful basis |

## The Health Records Act 2001 (Vic)

Where a council holds health information (immunisation, maternal and child health, some community care and environmental health records), the 11 Health Privacy Principles apply alongside the IPPs. In iConciergeCRM:

| HPP | iConciergeCRM |
| --- | --- |
| 1. Collection | The collection notices name the Health Records Act for any health information |
| 2. Use and disclosure | Role-based access and view logging, as for IPP 2 |
| 3. Data quality | As for IPP 3 |
| 4. Data security and data retention | As for IPP 4. The Health Records Act sets minimum retention for health records; the council applies it through the disposal authority classes it assigns |
| 5. Openness | As for IPP 5 |
| 6. Access and correction | As for IPP 6 |
| 7. Identifiers | As for IPP 7 |
| 8. Anonymity | As for IPP 8 |
| 9. Transborder data flows | As for IPP 9 |
| 10. Transfer or closure of a health service | A council's own procedure; an export of a person's records is available to support it |
| 11. Making information available to another health service provider | A council's own procedure; the referral record documents what was sent |

## Privacy incidents and the Office of the Victorian Information Commissioner

Checked on 4 November 2026 against OVIC's own guidance. The PDP Act does not impose a mandatory data breach notification scheme on councils. Notifying OVIC of a privacy breach is voluntary but strongly encouraged, as soon as reasonably possible, using OVIC's information security and privacy incident notification form. OVIC's guidance is that the people affected should be told where there is a foreseeable risk of harm, unless telling them is reasonably likely to cause more harm than it would alleviate.

Two things are mandatory, and the register says so:

- **Part 4 functions.** Section 84(2)(a) excludes councils from Part 4 of the PDP Act, but a council acting as a public entity (for example a Committee of Management of a Crown land reserve, or a cemetery trust) must apply Part 4 to that function, including notifying OVIC of security incidents. OVIC's Information Security Incident Notification Scheme (version 4.0, March 2026) asks for notification as soon as practical and no later than 30 days after the incident is identified.
- **Tax file numbers.** A council holds tax file numbers as an employer, so a breach of that information falls under the Commonwealth Notifiable Data Breaches scheme: assess within 30 days and, if serious harm is likely, notify the Office of the Australian Information Commissioner and the people affected. This applies in every state.

Sources: OVIC, Managing the privacy impacts of a data breach; OVIC, Local Government Obligations under Part 4 of the PDP Act 2014 (V1.0, November 2019); OVIC, Information Security Incident Notification Scheme (V4.0, March 2026). The council's legal adviser should confirm these before the council relies on them.

iConciergeCRM's **Privacy and Erasure, Information Breaches** register handles this the same way as the NSW and WA schemes:

- A Victorian council's breaches are recorded as **Victorian privacy incident** by default (the scheme follows the council's state).
- The 30 day assessment is held as the council's own practice in Victoria (the screen says it is not a legal requirement there). The days run from the moment the breach is suspected, and the register flags an assessment that is overdue.
- When the kinds of information include tax file numbers, the record says the Commonwealth scheme also applies, and the statement repeats it.
- The officer records containment, the assessment of whether serious harm is likely, and when OVIC and the people affected were told, or the reason they were not.
- A breach assessed as likely to cause serious harm cannot be closed until both notifications, or the reason, are recorded. Every breach records what was done to stop it happening again.
- One button drafts the statement for OVIC, with what its form asks, and says that notifying is voluntary under the Victorian Act.
- The register counts the people affected and lists the kinds of information. It never holds their names.

What the council does: adopt its own data breach response plan, name who assesses, and use OVIC's form to notify.

## Retention and disposal under PROV

PROV issues the **Retention and Disposal Authority for Records of Local Government Functions (PROS 09/05)**, current until revoked, used alongside the **General Retention and Disposal Authority for Records of Common Administrative Functions** (PROS 07/01). A disposal authority in iConciergeCRM is transcribed from the publisher's own file and never typed in from memory, because a retention period that comes out short is an unlawful destruction the system would have said was fine.

**PROS 09/05, Variation 2, ships with iConciergeCRM.** It was transcribed from PROV's spreadsheet by a generator (`db/gen-vic-authority-seed.js`), by the same rules as the WA authority, and a test proves the shipped seed is exactly what the file produces:

- All 251 rows: 12 functions and their activities as headings, and 189 classes.
- 33 classes are required as State archives (transferred to PROV), such as the master set of Council minutes (8.4.1) and the register of public roads (12.1.1).
- 9 classes run from an event the file names (action completed, or superseded), such as 7.3.1, destroyed 15 years after action completed. These are sentenced automatically.
- 147 classes state their event only in words, such as "Destroy 25 years after initial registration of the dog" (1.1.1) or "Destroy 7 years after resolution". These are marked for an officer to sentence, with PROV's sentence beside them. The system does not turn words into a date.

It is in force only for a council whose state is Victoria: changing the Jurisdiction on Council Identity brings it into force and takes the NSW and WA authorities out of force (unless records are already sentenced against them). Its classes are then assigned to request types, complaints and documents, and sentencing, legal holds and disposal runs work exactly as they do for NSW and WA. Nothing is destroyed except on a disposal run the records manager approves.

**PROS 07/01 ships with iConciergeCRM too**, transcribed from PROV's file 0701var10.xlsx by its own generator (`db/gen-vic-common-authority-seed.js`), with a test that proves the shipped seed is exactly what the file produces:

- All 357 rows: 107 headings, and the classes beneath them for committees, community relations, government relations, information management, legal services, property management, publications, records, technology and the rest.
- 49 classes are required as State archives, such as the master set of minutes of an advisory committee (1.1.3). The file spells this three ways; all three are read the same.
- 53 classes run from an event the file names (action completed, or superseded), such as 1.1.2, destroyed 2 years after action completed.
- 133 classes state their event only in words and are marked for an officer to sentence. Property deeds (14.2.2) pass to the new owner when the property is sold, also on an officer's decision.
- PROV has moved financial management, contracting out, equipment and stores and fleet management to **PROS 25/06**, and personnel, industrial relations, OH&S and staff development to **PROS 24/03**. Those 13 entries, and two "use another class" cross references, are kept with PROV's words but switched off, so nothing can be sentenced to them.
- The spreadsheet stores most class numbers as numbers, so 7.10, 9.10, 14.10 and 19.10 arrive looking like 7.1, 9.1, 14.1 and 19.1. The generator restores them from the entries beneath them (7.10.1 and so on), and stops if any number is still repeated.

The file's sheet tab reads "PROS 07-01 VAR 6", while PROV's file name says variation 10. The authority is recorded under PROV's file name; the records manager should confirm the variation against PROV's website.

### PROS 25/06 and PROS 24/03, finance and human resources

Both are transcribed from PROV's files (2506.xlsx and 2403.xlsx) by `db/gen-vic-finance-hr-authority-seed.js`, which has a `--check` mode, and ship beside PROS 09/05 and PROS 07/01, in force only for a Victorian council.

- **PROS 25/06, Financial and Procurement Records:** 5 functions (financial management, procurement, asset management, contracts under seal, grant management) and 11 classes. Cardholder data (1.3) keeps PROV's 3 months and its event in words, for an officer to sentence; asset records run 30 years from the asset's disposal date.
- **PROS 24/03, Human Resources and Employee Records:** 5 functions (employment management, health wellbeing and safety, industrial relations, staff development, volunteer management) and 18 classes, 2 required as State archives. The personnel file is kept until 100 years after the employee's date of birth, medium term records 15 years after separation, and 4 classes whose event is in words (police checks, employment condition checks, expungement, public health records) are left for an officer.
- PROV's file stores some descriptions with web formatting and two characters garbled (an apostrophe and a dash); the generator decodes them and changes nothing else. In PROS 25/06 PROV's lists run their items together without a break, and that is kept as PROV wrote it.

What the council does: map its record types to PROS 09/05, PROS 07/01, PROS 25/06 and PROS 24/03 classes, and have the records manager approve each disposal run.

## Where it lives

| | |
| --- | --- |
| Migration | `0451_vic_privacy.sql` (the Victorian scheme and the collection notices); seeds `0180_vic_local_government_disposal_authority.sql` (PROS 09/05) `0181_vic_common_administrative_disposal_authority.sql` (PROS 07/01), `0182_vic_financial_procurement_disposal_authority.sql` (PROS 25/06) and `0183_vic_human_resources_disposal_authority.sql` (PROS 24/03), all generated |
| API | `privacy/breach.service.ts`, `privacy/privacy-notice.service.ts`, the portal route `GET /api/portal/privacy-notice` |
| Screens | Privacy and Erasure: Information Breaches, Collection Notices. Resident app: registering, reporting a problem, making a complaint |
| Tests | `db/crm4test.js` section 8, `db/breachtest.js`, `db/vicdisposaltest.js` |

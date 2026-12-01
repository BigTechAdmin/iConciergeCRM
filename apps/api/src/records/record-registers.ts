/* =============================================================================
 * THE REGISTERS A DOCUMENT CAN BELONG TO.
 *
 * One half of the classification key. The other half is the document type the
 * officer already chose, and together they select a row in
 * platform.record_class_map (see db/migrations/0214_record_metadata.sql for why
 * classification is DERIVED from those two facts and never typed).
 *
 * ---- Why aliases exist, and why they are folded HERE ------------------------
 *
 * `property.attachment.entity_code` and `property.hr_document.entity_code` are
 * open text written by three services and a cutover manifest, and the same
 * register already arrives under more than one spelling: 'assessment' and
 * 'rate_assessment' are the same register, so are 'da', 'development_application'
 * and 'planning_application', and so are 'request' and 'service_request' (the
 * attachments controller's ENTITY_MODULE accepts all of them).
 *
 * Left alone, a council's records manager would open the classification screen
 * and find two rows to fill in for one register — and the day somebody filled in
 * only one of them, half the DA files would be unclassified and the screen would
 * look finished. So the spellings are folded to one code before anything is
 * looked up or stored, in exactly one place, on both the capture path and the
 * backfill path.
 *
 * The labels are for the composed title and for the administration screen. They
 * are LGERP's words for its own registers, not a thesaurus: the council's own
 * terms live in record_class_map.record_class, which a records manager owns.
 * ===========================================================================*/

/** Fold the spellings of one register onto a single code. */
const REGISTER_ALIASES: Record<string, string> = {
  assessment: 'rate_assessment',
  request: 'service_request',
  da: 'planning_application',
  development_application: 'planning_application',
  planning: 'planning_application',
  // property.hr_document's entity codes are bare words ('position', 'employee')
  // that would read as registers of the whole system rather than of personnel.
  position: 'hr_position',
  employee: 'hr_employee',
  approval: 'hr_approval',
};

/**
 * What LGERP calls each register, for a composed title and for the screen.
 * A code that is not here is still a valid register — it simply has no nicer
 * name than itself, and says so rather than being dropped.
 */
export const REGISTER_LABELS: Record<string, string> = {
  property: 'Property',
  parcel: 'Parcel',
  improvement: 'Improvement',
  rate_assessment: 'Rate assessment',
  hardship_application: 'Hardship application',
  customer: 'Customer',
  permit: 'Permit',
  /* A PENALTY NOTICE'S OWN FILE. Three kinds of document land on one, and each
   * is the evidence for a different question. The OFFICER'S PHOTOGRAPHS are what
   * answers a court election — a notice contested without them is a notice the
   * council withdraws. The STATUTORY DECLARATION nominating a driver is a
   * document the council has to be able to produce when the person says they
   * sent it. And the REVIEW SUBMISSION a person posts in is what the council's
   * reasons were written against. None of them belongs on the parking permit
   * register: a dumping notice and a food premises notice are not permits. */
  infringement: 'Penalty notice',
  /* AN ANIMAL'S OWN FILE. Three kinds of document land on one and each answers
   * a different question. The DESEXING CERTIFICATE is what the reduced fee was
   * given on, and a council that cannot produce it has given a concession it
   * cannot justify. The ENCLOSURE PHOTOGRAPHS an officer brings back from a
   * dangerous dog inspection are the evidence the control requirements were
   * met or were not, which is what a prosecution for breaching them rests on.
   * And the POUND PHOTOGRAPH is how an owner identifies their animal before
   * they drive across the shire for it. */
  animal: 'Companion animal',
  /* A REGULATORY ORDER'S OWN FILE, and every document on it is the order's own
   * evidence rather than somebody else's. THE NOTICE OF INTENTION AND THE ORDER
   * AS THEY WERE SERVED, because what matters in an appeal is the document the
   * person actually received and not one regenerated afterwards. WHAT THE PERSON
   * SENT IN as representations, which is what the council's consideration was
   * written against. THE INSPECTION PHOTOGRAPHS, which are what a finding of
   * non-compliance rests on and the reason a prosecution either runs or does
   * not. And THE CONTRACTOR'S INVOICE for work the council carried out, which
   * is the basis of a debt somebody is being asked to pay.
   *
   * THE COMPLAINT THAT STARTED IT IS NOT ON THIS FILE and must not be put here.
   * It belongs on the service request, where it is already classified, because
   * a copy filed here goes out with the file and tells the recipient who
   * reported them. */
  order: 'Regulatory order',
  /* A REGULATED PREMISES' OWN FILE, and it is the premises' file rather than any
   * one inspection's: an officer walking into a cafe reads what the last visit
   * found, which means the history has to be one file that lasts as long as the
   * business does. THE INSPECTION REPORT as it was left on the premises, because
   * that document is the whole of the proof the business was told. THE
   * PHOTOGRAPHS an officer brings back, which are what a finding rests on and
   * are the one thing here a council should give its own document type and its
   * own marking: they are taken inside somebody's kitchen. THE LABORATORY
   * REPORT on a food sample, which is a third party's document, names its own
   * accreditation, and is evidence in a prosecution. And WHAT THE BUSINESS SENT
   * IN asking for a score to be reviewed, which is what the council's reasons
   * were written against.
   *
   * THE IMPROVEMENT NOTICE AND THE PROHIBITION ORDER ARE NOT ON THIS FILE. They
   * are regulatory orders, and they are filed on `order` with their own clock,
   * which runs from when that matter finished rather than from when the premises
   * closed. The inspection keeps the link; the order keeps the document. */
  premises: 'Regulated premises',
  /* A SWIMMING POOL'S OWN FILE, and the thing on it that outlives the obvious
   * usefulness of the rest is THE CERTIFICATE. A certificate of compliance, or
   * the notice of non-compliance that stood in its place on a sale, is what a
   * purchaser relied on and what the council certified, and it is on this file
   * rather than expiring off it. THE INSPECTION PHOTOGRAPHS are what a finding
   * about a gate latch rests on, and they are the one thing here a council
   * should give its own document type and its own marking: they are pictures
   * over somebody's back fence and very often have a child in them. THE
   * EXEMPTION is the document to find fast, because it says a pool may lawfully
   * stay as it is and it is the first thing anybody asks for after an incident.
   * And A PRIVATE CERTIFIER'S NOTICE, which is how most of what is on this file
   * arrived: the council did not write it and has to be able to produce it.
   *
   * THE DIRECTION UNDER THE ACT IS NOT ON THIS FILE. It is a regulatory order,
   * given through the orders module, classified on `order` with its own clock.
   * The inspection keeps the link; the order keeps the document. */
  pool: 'Swimming pool',
  /* A BUILDING'S FIRE SAFETY FILE, and it is a CHAIN rather than a set of
   * documents. Each annual statement certifies that measures installed under a
   * consent still perform to the standard that consent required, so the
   * sequence of them is the evidence a building has been maintained
   * continuously since it was built. THE SCHEDULE itself, which is what every
   * statement is assessed against and what a purchaser, a strata manager and a
   * practitioner all ring up asking for. THE STATEMENTS, which the owner must
   * also display in the building, so they are about as public as a council
   * record gets. And THE ASSESSMENT REPORTS behind them, which are the one
   * thing here that is not ordinary: a report identifying a defect in a fire
   * system in an occupied residential building is a map of how to get in and
   * where it will not alarm, and a council filing those here should give them a
   * document type with its own marking.
   *
   * THE FIRE SAFETY ORDER IS NOT ON THIS FILE. It is a development control
   * order under Schedule 5, given through the orders module. A building whose
   * schedule was created BY one keeps the reference; the order keeps the
   * document. */
  fire_safety_building: 'Building fire safety',
  planning_application: 'Planning application',
  asset: 'Asset',
  service_request: 'Service request',
  waste_booking: 'Waste booking',
  venue_booking: 'Venue hire',
  knowledge_base: 'Knowledge base',
  hr_position: 'Position',
  hr_employee: 'Employee',
  hr_approval: 'HR approval',
  whs_incident: 'WHS incident',
  timesheet: 'Timesheet',
  /* ---- A REPORT TO COUNCIL ------------------------------------------------
   * Added when councillors were given the documents a report is ABOUT in their
   * meeting pack (migration 0274, seed 0123). Those were the first gov_report
   * attachments this product has ever created, and until this entry existed they
   * were described, counted and exported under a register that was not on this
   * list: no mapping screen offered it, `disposal.class_for_register` could not
   * answer for it, and nothing could sentence it. A council's tender evaluation,
   * its legal advice and its concept plans were documents no retention authority
   * reached, in a product whose disposal module exists to make that impossible.
   * db/recordfiletest.js caught it, which is what that assertion is for.
   *
   * "Report to Council" rather than "Governance report": it is what the business
   * paper calls itself and what a records officer will look for. The register
   * holds the report and every document attached to it; the minutes, the
   * resolutions and the divisions are the MEETING's records and are not in it.
   *
   * WHAT IT IS FILED AS IS THE COUNCIL'S DECISION AND IS NOT SHIPPED. See the
   * note in db/seed/0125_governance_report_class_follows_the_committee.sql, which
   * carries the reasoning and the recommendation a records manager reads on the
   * mapping screen. In short: FA450-07.01 "Council and sub committees of Council"
   * lists "submissions and reports" and "advice and briefing papers" in its own
   * scope and is required as State archives, and that is the answer for a report to
   * Council or to a councillor-only sub committee; a report to a committee with
   * community members on it is not a sub committee of Council by FA450's own note
   * and falls to GA28-01 COMMITTEES, where the class depends on the kind of
   * committee. LGERP ships no mapping, here or anywhere.
   *
   * SO IT IS NOT MAPPED AS A REGISTER ANY MORE. Both halves of that answer have to
   * be expressible at once, for a council that has some councillor-only bodies and
   * some with community members on them, and one register-level decision cannot
   * hold two answers. migration 0277 records each committee's composition and makes
   * this a TYPED register whose types are the bodies a report can be tabled at
   * (`gov_report_body_type` in disposal/type-registry.ts), so the mapping follows
   * the committee of the meeting the report was listed on. A committee whose
   * composition has not been recorded resolves to no class at all: its reports are
   * counted as unmapped and cannot be destroyed.
   *
   * READING A REPORT'S FILE IS NOT GOVERNED BY `governance.view` ALONE. It is the
   * one register in this list where the module permission is not the whole rule,
   * because a confidential report is refused to everybody without
   * `governance.confidential`, and the NAME of a closed-session document is
   * itself a disclosure. See records/register-record-rules.ts. */
  gov_report: 'Report to Council',
  /* ---- WHAT THE COUNCIL ACTUALLY SENT A RESIDENT --------------------------
   * The sent-message archive (migration 0276) keeps the real email: the subject,
   * the sender, the address as addressed, the rendered body and the attachment
   * bytes, so a council can answer "what did you send me" exactly instead of from
   * a paraphrase. It arrived bounded by a retention horizon and covered by the
   * erasure plan, and sentenced by NOTHING — the same state `gov_report` was in
   * one delivery ago, and the same defect: a statement of account, a tax invoice,
   * a dunning notice and a certificate that no retention authority reached, in a
   * product whose disposal module exists to make that impossible. The service
   * that built the archive wrote down exactly what it needed
   * (communications/sent-message.service.ts), and this entry is one of the three
   * things on that list.
   *
   * "Outgoing correspondence" rather than "Sent emails": it is what the NSW
   * authorities call this material and what a records officer will look for, and
   * the archive's `channel` column already anticipates a second channel.
   *
   * WHAT IT HOLDS IS THE ATTACHMENTS, not the words. The rendered body lives in
   * `property.sent_message_part.content`, which is `text` so a post-erasure sweep
   * can search it, and a text column is not a stored FILE — see the long note on
   * this register's entry in storage/attachment-columns.ts, which says so rather
   * than leaving it as a silence.
   *
   * WHAT IT IS FILED AS IS THE COUNCIL'S DECISION AND IS NOT SHIPPED, exactly as
   * for a report to Council. The reasoning, and the reason this register is NOT
   * typed by the matter each message was about, is in
   * db/seed/0127_outgoing_correspondence_register_class.sql, which the mapping
   * screen shows. In short: the NSW authorities class correspondence WITH THE
   * BUSINESS IT IS ABOUT and say so in their own scope notes, so a rates reminder
   * is FA450-20.07 and a hardship decision letter is a rates record; but this
   * archive holds one row per message across every module, and the only fact on a
   * row that could name the matter is `event_key`, which its own author documents
   * as a courtesy that legitimately misses. A derivation that is right for some
   * rows and silently wrong for the rest is the failure the typed gov_report
   * register was built to avoid, so it is not made here.
   *
   * READING THIS REGISTER'S FILE OPENS ON `disposal.view` ALONE, deliberately.
   * There is no communications module permission to name — the timeline is
   * polymorphic and every request against it is gated by the module of the record
   * it concerns — so naming one here would have been a guess, and a guessed module
   * fails OPEN. See the note beside it in disposal/type-registry.ts. */
  outgoing_correspondence: 'Outgoing correspondence',
  /* ---- THE PAPER BEHIND THE MONEY ----------------------------------------
   * Seven registers, added together because the gap was one gap: until now a
   * council could attach a document to a property, a rate assessment, a permit,
   * a development application, an asset, a request, a booking, a position and a
   * report to Council, and to nothing at all in finance or procurement.
   *
   * That is the wrong way round from how a council actually works. The supplier's
   * own invoice is the most-filed document in a council's finance team, and it
   * was the one document this product had nowhere to put: the bill register held
   * OUR numbers for it and no copy of the thing itself, so approving a payment
   * meant trusting a keyed figure against a piece of paper in somebody else's
   * drawer. A manual journal is only as good as the working behind it. A purchase
   * order is answered by a delivery docket. A contract IS a document, and the
   * register of them held a title and a value.
   *
   * Each of these is a FILE and not a part, because each is a thing an auditor
   * asks for by its own number. Two sub-objects ARE parts and are in
   * records/file-parts.ts: a goods receipt belongs on the purchase order's file,
   * and a tender response on the tender's.
   *
   * WHAT THEY ARE FILED AS IS THE COUNCIL'S DECISION AND IS NOT SHIPPED, on the
   * same terms as every other register here. db/seed/0135 carries one fallback
   * row each and the reasoning a records manager reads on the mapping screen: in
   * NSW this material falls across several GA28 classes rather than to one, and a
   * shipped mapping would be a guess made on a council's behalf about records
   * with a statutory minimum retention behind them. */
  ar_invoice: 'Sundry invoice',
  ap_invoice: 'Supplier bill',
  pcard_txn: 'Purchasing card transaction',
  job: 'Works job',
  gl_journal: 'Journal',
  purchase_requisition: 'Purchase requisition',
  purchase_order: 'Purchase order',
  procurement_tender: 'Tender',
  procurement_contract: 'Contract',

  /* ---- THE THREE REGISTERS, migration 0305 ------------------------------
   * Four files, and each one is a thing somebody asks for by its own number.
   *
   * THE INTERMENT is the one that is different from everything else on this
   * list: the application and the certificate of disposal belong on a register
   * entry that is retained as a State archive and is never destroyed, so its
   * file is never sentenced for destruction either. The sentencing screen says
   * so rather than offering a retention period a council could shorten.
   *
   * THE RIGHT OF BURIAL carries the deed or the receipt a family produces
   * decades later to prove they hold the plot, which is the document the
   * council is most often asked to find and least often can.
   *
   * THE LEASE carries the executed agreement, the certificates of currency and
   * the rent review correspondence.
   *
   * THE LEGAL DOCUMENT is the only register here whose whole purpose is the
   * document, which is why the record also says where the paper original is:
   * a scanned deed is not the instrument.
   *
   * What they are filed as is the council's decision and is not shipped, on the
   * same terms as everything else here. */
  cemetery_interment: 'Interment',
  cemetery_right: 'Right of burial',
  lease_agreement: 'Lease or licence',
  legal_document: 'Legal document',

  /* ---- DEVELOPER CONTRIBUTIONS, migration 0461 ---------------------------
   * THE PLANNING AGREEMENT FILE: the executed agreement, the explanatory note,
   * the exhibition material and the registration on title. And A SECURITY: the
   * copy of a bank guarantee or bond and its release or call letters. Two files
   * because a security can be held against a work in kind with no agreement. */
  planning_agreement: 'Planning agreement',
  contribution_security: 'Contributions security',
  /* COMMUNITY GRANTS, migration 0504: the application, its supporting documents, progress reports and the acquittal. */
  grant_application: 'Community grant application',
  sg_application: 'Sportsground seasonal allocation application',
};

/**
 * Every register the shipped seed must carry a fallback class-map row for. The
 * administration screen compares this list against the map and names the ones
 * that are missing, so "every register has a fallback" is something a council
 * can SEE rather than something a seed file once claimed.
 */
export const KNOWN_REGISTERS: string[] = Object.keys(REGISTER_LABELS);

/** Fold to the canonical code. Case- and space-insensitive, because these
 *  strings come out of citext columns and out of a council's own manifest. */
export function normaliseRegister(raw: string | null | undefined, fallback: string): string {
  const k = String(raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!k) return fallback;
  return REGISTER_ALIASES[k] ?? k;
}

export function registerLabel(code: string): string {
  return REGISTER_LABELS[code] ?? code;
}

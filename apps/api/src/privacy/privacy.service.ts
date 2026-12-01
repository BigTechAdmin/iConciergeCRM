import { Injectable, Logger, OnModuleInit, BadRequestException, ConflictException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { AttachmentStorageService } from '../storage/attachment-storage.service';
import { APP_BUILD } from '../version';
import {
  erasurePlan, PlanEntry, NOTICE, SWEEP_MARK, NO_PERSONAL_CONTENT,
  PERSONAL_DATA_REGISTER, PERSONAL_COLUMN_PATTERN, CENSUS_SCHEMAS,
} from './erasure.plan';
import { ERASURE_RULES, ErasureRule } from './erasure.rules';
import { RegisterCount } from '../common/register-cap';

/* =============================================================================
 * PrivacyService — resident erasure and de-identification.
 *
 * ERASE THE PERSON, KEEP THE TRANSACTION. The whole of this file is that one
 * sentence made specific: erasure.plan.ts says which side of the line each field
 * falls on, erasure.rules.ts says when the council is not permitted to cross it
 * at all, and this file records the workflow, previews it, runs it and evidences
 * it.
 *
 * -----------------------------------------------------------------------------
 * WHY THE PREVIEW AND THE EXECUTION ARE THE SAME CODE
 *
 * Erasure is irreversible. There is no undo, no restore-from-a-row, nothing to
 * put back — that is the point of it. So the officer who authorises it has to be
 * shown exactly what will happen, and the thing they are shown must be produced
 * by the same code that then does it. `buildPlan()` is called by the preview and
 * by the execution, and both write their output as `erasure_target` rows —
 * phase='preview' and phase='result' — so afterwards you can put the two side by
 * side, row for row, and see that they agree. The self-test does exactly that.
 *
 * This is the same discipline the notification audience uses: one SQL expression
 * shared by the preview and the send, because there is no un-send.
 *
 * -----------------------------------------------------------------------------
 * WHY IT RUNS AS ONE TRANSACTION, INSIDE A JOB
 *
 * A resident with a long history touches a lot of rows, and a big council's
 * audit log is the largest table in the database — so this is background work,
 * and it belongs in `platform.job` where it is durable, retried and visible.
 *
 * But it is ONE transaction, not a resumable series of chunks, and that is
 * deliberate. A half-erased resident is both a privacy failure and a data
 * integrity failure, and — more to the point — there is no honest way to resume
 * from the middle: the identifiers a resume would need to finish the job are the
 * very things the first half destroyed. Restartability therefore comes from
 * atomicity: a failed run leaves the database exactly as it was, and the job
 * queue runs it again from the beginning with the identifiers intact. Running it
 * twice on a person already erased is harmless, and the self-test proves it.
 *
 * -----------------------------------------------------------------------------
 * SEGREGATION OF DUTIES
 *
 * The officer who DECIDES an erasure may not be the officer who EXECUTES it.
 * This is an irreversible, unlogged-by-nature destruction of council records
 * carried out at the request of a member of the public, and one person holding
 * both halves is exactly the shape of every records-destruction problem an
 * auditor ever finds. The rule is enforced in `execute()` with a message a
 * person can act on, not as a database constraint that would fire on a
 * half-filled row with an unreadable name. In a council small enough that this
 * is inconvenient, the second person is the records manager or the General
 * Manager — which is the right control for an irreversible act anyway.
 * ========================================================================== */

/** Text-ish column types worth scanning for an identifier. */
const TEXTY = new Set(['text', 'character varying', 'character', 'citext', 'jsonb', 'json']);

/**
 * Free-text columns swept across the WHOLE table, not just this person's rows.
 *
 * A resident's name turns up in text that has no link to their customer record
 * at all: an officer's note on somebody else's service request, a generated
 * letter, an imported spreadsheet row, a cached API response. Nothing structural
 * can find those; only the words can.
 */
const GLOBAL_SWEEP: Array<{ entity: string; columns: string[]; why: string }> = [
  { entity: 'property.communication', columns: ['subject', 'body'], why: 'Correspondence filed against any record' },
  { entity: 'property.sr_comment', columns: ['body', 'author_name'], why: 'Comments on any service request' },
  { entity: 'property.service_request', columns: ['description', 'location_text', 'notes', 'rating_comment'], why: 'Requests lodged by anyone' },
  { entity: 'property.document', columns: ['title', 'body'], why: 'Generated letters and notices' },
  { entity: 'property.attachment', columns: ['file_name'], why: 'File names' },
  { entity: 'property.sr_attachment', columns: ['filename', 'uploaded_name'], why: 'File names on service requests' },
  { entity: 'property.appointment', columns: ['subject', 'notes'], why: 'Appointment subjects' },
  { entity: 'property.venue_booking', columns: ['event_name', 'purpose', 'decision_notes'], why: 'Venue bookings made by anyone' },
  { entity: 'property.waste_booking', columns: ['description', 'location_text'], why: 'Waste bookings made by anyone' },
  { entity: 'property.customer_contact', columns: ['name', 'email', 'phone', 'notes'], why: 'This person listed as somebody ELSE\'s agent or contact' },
  { entity: 'property.notification_message', columns: ['title', 'body', 'merge'], why: 'Message content, and the values its wording filled in' },
  { entity: 'property.engagement_answer', columns: ['value'], why: 'Survey answers by anyone' },
  { entity: 'property.engagement_comment', columns: ['body'], why: 'Engagement comments by anyone' },
  /* The process schema was outside the census and outside this sweep until the
     audit found it, so an erasure ran, reported success, and left the resident's
     name in the "About" line of every process run started against their matter. */
  { entity: 'process.instance', columns: ['subject_label', 'cancelled_reason'], why: 'What a process run is about, as an officer typed it' },
  { entity: 'process.instance_step', columns: ['notes', 'outcome'], why: 'Officer notes on a step of a run' },
  { entity: 'process.instance_step_event', columns: ['notes'], why: 'The trail of what was done at each step' },
  { entity: 'property.portal_feedback', columns: ['message'], why: 'App feedback from anyone' },
  { entity: 'property.range_notification', columns: ['subject', 'body', 'recipient'], why: 'Range messages' },
  { entity: 'property.hardship_application', columns: ['reason', 'decision_reason', 'conditions', 'recommended_relief'], why: 'Hardship decision text' },
  { entity: 'property.rate_assessment', columns: ['notes'], why: 'Assessment notes' },
  { entity: 'property.rate_receipt', columns: ['notes'], why: 'Receipt notes' },
  { entity: 'property.payment_transaction', columns: ['notes', 'regarding', 'payment_for'], why: 'Payment narrations' },
  { entity: 'property.fee_charge', columns: ['regarding', 'waiver_reason'], why: 'Fee narrations' },
  { entity: 'property.ar_invoice', columns: ['description'], why: 'Invoice descriptions' },
  { entity: 'property.ar_transaction', columns: ['narration', 'reference'], why: 'Debtor transaction narrations' },
  { entity: 'property.permit', columns: ['description', 'notes', 'location'], why: 'Permit text' },
  { entity: 'property.da_submission', columns: ['summary'], why: 'DA submission text' },
  { entity: 'imports.import_row', columns: ['raw', 'mapped', 'error_message'], why: 'Imported spreadsheet rows still held from a data load, and the per-row errors that quote the value back' },
  // The migration ledger is a second copy of whatever register was loaded, held
  // outside every access control that protects the real tables and with no
  // foreign key to them. import_row.raw was already swept; the other two were
  // not, and both hold the same words: the raw uploaded FILE, in slices, and the
  // prior values of every row an update changed.
  { entity: 'imports.import_chunk', columns: ['content'], why: 'The raw text of an upload still being staged — a customer file is every resident\'s name, address, email and phone' },
  { entity: 'imports.import_artifact', columns: ['before_data'], why: 'The undo log\'s copy of the values a load overwrote' },
  // The verbatim record of the chamber. The MINUTES are the statutory record and
  // are exempt below; a transcript is a working reference, and a resident named
  // in a debate is reachable here and nowhere else.
  { entity: 'property.gov_transcript', columns: ['raw_text'], why: 'Meeting transcripts — the verbatim record of everything said in the chamber' },
  { entity: 'property.gov_transcript_segment', columns: ['speaker', 'body'], why: 'Transcript segments, which is the copy that actually gets read and searched' },
  { entity: 'property.gov_report_comment', columns: ['body'], why: 'Reviewers\' working comments on draft council reports' },
  { entity: 'property.gov_action', columns: ['title', 'detail', 'completion_note'], why: 'Actions arising from a resolution, assigned to an officer' },
  { entity: 'property.gov_link', columns: ['note'], why: 'Notes on cross-references from council business to a record' },
  { entity: 'property.ar_dunning_action', columns: ['email', 'note'], why: 'Debt reminders sent to anyone' },
  { entity: 'property.community_campaign_recipient', columns: ['to_address', 'error'], why: 'Campaign messages sent to anyone' },
  { entity: 'property.community_contact', columns: ['notes'], why: 'Notes on a stakeholder contact record' },
  { entity: 'platform.job', columns: ['payload', 'result'], why: 'Queued and completed background work (an email job holds the message)' },
  { entity: 'platform.idempotency_key', columns: ['response_body'], why: 'Cached API responses from replayed offline writes' },
  { entity: 'platform.login_event', columns: ['login_name', 'full_name'], why: 'Sign-in history, if the person was also a staff user' },
];

/**
 * Places the sweep must NOT touch, and why.
 *
 * A blanket text sweep would quietly undo the `retain` decisions — it would go
 * and cut the applicant's name out of a development application that the council
 * has just told the resident, in writing, it is required to keep. An exemption
 * list is how a retain decision stays a decision instead of being overrun by a
 * regular expression.
 */
const SWEEP_EXEMPT: Array<{ entity: string; why: string }> = [
  { entity: 'property.da_application', why: 'Public register under the Environmental Planning and Assessment Act 1979 — the applicant name is published information the council is required to hold.' },
  { entity: 'property.da_party', why: 'Named parties on the public planning register.' },
  { entity: 'property.certificate', why: 'A s.10.7 / s.603 certificate is a statutory representation made to a named person; within the limitation period, who was told what is its whole evidentiary value.' },
  { entity: 'property.whs_incident', why: 'A work health and safety record must be kept for five years and must not be edited without a safety reason. Mentions are reported for human review instead (rule WHS_INCIDENT_NAMED).' },
  // ---- The penalty notice, and the three records that are part of it ------
  // Exempt for the reason the planning register is: erasure.plan.ts has already
  // decided to KEEP these (rule PENALTY_NOTICE_STATUTORY_RECORD), and a blanket
  // text sweep would quietly overrule that decision — cutting the name out of a
  // notice the council has just told the resident, in writing, that it has to
  // keep because Revenue NSW is enforcing it. The exemption is what makes the
  // certificate say "this record keeps your name, under this Act" instead of
  // leaving the notice under "occurrences remaining", where it reads as an
  // erasure that did not finish. Seven years after the matter is finished the
  // plan's second entry clears the person off the notice outright.
  { entity: 'property.infringement', why: 'A penalty notice served on a named person under the Fines Act 1996. Its service starts the statutory period to pay, seek a review or elect a court, and once referred it is enforced by Revenue NSW rather than by the council — so the name is the council\'s only answer to "who was served, with what, on which day" while the matter is live elsewhere. De-identified seven years after the matter finished, which is FA450-17.02\'s own trigger (minimum of 7 years after action completed, user-defined Completed Date). See the PENALTY_NOTICE_STATUTORY_RECORD entries in erasure.plan.ts.' },
  { entity: 'property.infringement_event', why: 'The dated history of one penalty notice: issued, served, reminded, reviewed, withdrawn, referred. It is the evidence of WHEN each statutory step happened, and a step whose detail has been edited is a step that cannot be proved. Part of the notice, kept and disposed of with it.' },
  { entity: 'property.infringement_review', why: 'The statutory review of a penalty notice (Fines Act 1996 s.24): the ground it was asked on, what the person said, and the council\'s decision with its reasons. The reasons were sent to that person, so they are a representation the council made and not notes it may tidy up afterwards. Part of the notice, kept and disposed of with it.' },
  // ---- Companion animals: the records that are about an ANIMAL -----------
  // Exempt because erasure.plan.ts has decided to KEEP them (rules
  // ANIMAL_IS_NOT_THE_PERSON and ANIMAL_ATTACK_RECORD), and a blanket text
  // sweep would quietly overrule that: it would cut a resident's surname out of
  // the breed field of a dog called after them, out of the description of the
  // animal that bit somebody, and out of the record of who authorised a
  // destruction. The animal rows themselves ARE de-identified by the plan; what
  // is exempt is the free text the council's own record is made of.
  { entity: 'property.animal', why: 'The register of an ANIMAL. Its microchip number is the council\'s answer to "was this dog registered", "was it ever declared dangerous" and "was it the one in the pound", none of which is a question about the owner, so the number and the registration survive and the plan clears the LINK to the person instead. A declared dangerous dog keeps that link too, because the control requirements bind its owner. See the ANIMAL_IS_NOT_THE_PERSON entries in erasure.plan.ts.' },
  { entity: 'property.animal_incident', why: 'A dog attack or nuisance report. It names somebody who was HURT, who is usually not the person asking to be erased, it is reportable to the Office of Local Government, and it is the evidence a dangerous dog declaration rests on if it is appealed. FA450-02.02 keeps the impounding and destruction records behind it for five years after the matter is finished. A mention is REPORTED for an officer to decide on, record by record, rather than swept (rule ANIMAL_ATTACK_RECORD) \u2014 the same answer property.whs_incident gets.' },
  { entity: 'property.animal_impound', why: 'The pound: what was seized, when, whether its owner could be found, how long it was held, and exactly one outcome. FA450-02.02 "Management of programs" names "collection, impounding, destruction or sale of stray animals" and "records of searches for owners" and keeps them for a minimum of 5 years after action completed. The fields that carry a name \u2014 who the animal was released to, who authorised a destruction, which vet advised it \u2014 are the council\'s answer to an audit asking why an animal was destroyed, and an animal destroyed with nobody named on the record is the entry that audit stops on.' },
  { entity: 'property.animal_registration', why: 'A registration or an annual permit: the category it was charged under, the money taken for it, and whether it was entered on the NSW Companion Animals Register. A financial record about an ANIMAL, disposed of with the animal\'s own file.' },
  { entity: 'property.animal_event', why: 'The dated history of one animal: registered, identified, declared, impounded, reclaimed, deceased. It is the evidence of WHEN each step happened, and a step whose detail has been edited is a step that cannot be proved. Part of the animal\'s record, kept and disposed of with it.' },
  { entity: 'property.dangerous_dog', why: 'The declaration register. A declaration under the Companion Animals Act is a statutory decision with a notice of intention, an objection period, control requirements enforceable against the owner, and an appeal to the Local Court. Sweeping a name out of its grounds would damage the council\'s own case on appeal, and the grounds are what a court asks for first.' },
  { entity: 'property.infringement_nomination', why: 'A nomination of the driver, by statutory declaration, and whether the council accepted it. It names a THIRD PARTY the council then issued a notice to, so sweeping the resident out of it would not be erasing the resident\'s record at all — and "we nominated in time and heard nothing" is the commonest complaint about this process, which only a dated record answers. Part of the notice, kept and disposed of with it.' },
  // ---- Regulatory orders: the instrument and its proof of service ---------
  // Exempt on exactly the terms the penalty notice is: erasure.plan.ts has
  // already decided to KEEP these while the matter is live (rule
  // REGULATORY_ORDER_STATUTORY_RECORD), and a blanket text sweep would quietly
  // overrule that decision by cutting the name out of the grounds, the terms
  // and the reasons of a document the council served on that person and may
  // have to defend. The rows ARE de-identified by the plan, seven years after
  // the matter actually finished; what is exempt is the free text the
  // instrument is made of. The one column that is NOT the instrument,
  // `notes`, is swept by the plan for the person being erased.
  { entity: 'property.regulatory_order', why: 'An order given to a named person: the circumstances relied on, the terms, and the reasons, all of which were on the document that was served. An appeal lies to the Land and Environment Court and a council whose own copy of the order had been edited could not defend it. Where the council carried out the work there is a debt as well. The plan keeps it named while the matter is live and clears the person off it seven years after the matter finished (rule REGULATORY_ORDER_STATUTORY_RECORD); the officer\'s own `notes` column is swept rather than exempt.' },
  { entity: 'property.order_representation', why: 'What a person said when the council told them an order was coming, and what the council made of it. "The council did not consider my representations" is the ground an order is set aside on, and this row is the whole of the answer to it, so it is not edited quietly. De-identified with the order it belongs to.' },
  { entity: 'property.order_service', why: 'The proof that a notice of intention or an order was served: on whom, where, when and how. The period for compliance runs from service, so a record of service that could be edited is a period nobody can prove. `served_on_name` is a snapshot of the name as it stood on the day, not a link to the register, for the same reason property.da_breach_service keeps one.' },
  { entity: 'property.order_inspection', why: 'What an officer found when they went and looked, which is what a finding of non-compliance rests on and the reason a prosecution either runs or does not. A finding whose detail has been edited is a finding that cannot be relied on, and the names on it are the officers’ own.' },
  { entity: 'property.order_work', why: 'Work the council carried out because an order was not complied with, and the basis on which it got onto the land: the occupier’s recorded consent, or the reference of an order of the Land and Environment Court. Section 200 of the Local Government Act prevents a council entering residential premises, so erasing the name of whoever consented would leave the council with a record of an entry it could no longer justify.' },
  { entity: 'property.order_event', why: 'The dated history of one order: served, representations received, considered, decided, given, inspected, extended. It is the evidence of WHEN each step happened, which is what every argument about an order turns on. Part of the order’s record, kept and disposed of with it.' },
  // ---- Regulated premises: the records that are about a BUSINESS ----------
  // Exempt on the same terms the animal records are, and for a reason that is
  // easy to state once and hard to see from inside a sweep: erasure.plan.ts has
  // decided to KEEP these (rule REGULATED_PREMISES_INSPECTION_RECORD) because
  // the file belongs to the PREMISES and not to whoever owns it this year. A
  // blanket text sweep would cut a resident's surname out of the trading name of
  // the cafe named after them, out of the finding that cost a kitchen its stars,
  // and out of the reasons the council gave for refusing to raise a score. The
  // rows ARE de-identified by the plan, seven years after the premises closes;
  // what is exempt is the free text the inspection record is made of. The
  // columns that are NOT part of that record — `notes` on both tables, and
  // whoever happened to be on shift — are swept or cleared by the plan.
  { entity: 'property.premises', why: 'The register of a regulated PREMISES. Its trading name, its kind and its address are what makes an inspection history readable, and none of them is a question about the proprietor, so they survive and the plan clears the LINK to the person instead. A trading food business with nobody named on it is a business the council cannot serve a notice on or charge a fee to, so the name is kept while it trades and for seven years after it closes (rule REGULATED_PREMISES_INSPECTION_RECORD). The officer\'s own `notes` column is swept rather than exempt.' },
  { entity: 'property.premises_inspection', why: 'What an officer found when they walked into a kitchen, and the report they left behind. It is the whole of the proof the business was told, it is the basis of the score on the certificate in the window, and it is evidence if the premises is prosecuted. A finding whose detail has been edited is a finding that cannot be relied on. The names on it are the officer\'s own and the person who was handed the report, and that second one is cleared by the plan with the rest of the file rather than swept.' },
  { entity: 'property.premises_inspection_item', why: 'One breach, in one assessment area, with the points it cost and whether it was critical. The score is DERIVED from these rows, so a sweep that edited one would change what a rating means after the fact and leave a review of that score with nothing to review. There is no person here: a breach is about a premises.' },
  { entity: 'property.premises_rating_review', why: 'The review of a score: the ground it was asked on, what the business argued, and the council\'s decision with its reasons. The reasons were sent to that business, so they are a representation the council made and not notes it may tidy up afterwards — and a review decided against a business is the record that business is most likely to come back about. Part of the premises\' file, kept and disposed of with it.' },
  { entity: 'property.premises_event', why: 'The dated history of one premises: opened, inspected, rated, certificate issued, review requested, review decided, closed. It is the evidence of WHEN each step happened, and a council that could not show when a rating was superseded could not explain why a certificate in a window is the one it is. Part of the premises\' record, kept and disposed of with it.' },
  // ---- Pool barriers and fire safety: the records about a PLACE ------------
  // Exempt because erasure.plan.ts has decided to KEEP them (rules
  // SWIMMING_POOL_SAFETY_RECORD and FIRE_SAFETY_STATEMENT_RECORD), and a blanket
  // text sweep would quietly overrule that in the two worst available ways: it
  // would cut a resident's surname out of the GROUNDS of an exemption that says
  // a pool barrier may lawfully stay as it is, and out of the STANDARD OF
  // PERFORMANCE on a fire safety schedule, which is a specification and not a
  // sentence about anybody. Both of those are documents somebody reads after an
  // incident. The rows ARE de-identified by the plan, seven years after the pool
  // is filled in or the building stops having a schedule; what is exempt is the
  // free text the instruments are made of. The columns that are NOT part of an
  // instrument — `notes` on all four registers, and whoever happened to be
  // present at an inspection — are swept or cleared by the plan.
  { entity: 'property.pool', why: 'The register of a SWIMMING POOL. Where it is, what the barrier is, what class of premises it is at and whether the council has ever certified it are facts about a place, and a certificate of compliance is a document a PURCHASER relies on. A pool with nobody named on it is a pool the council can neither certify nor enforce against, so the name is kept while the pool is in the ground and for seven years after it is filled in (rule SWIMMING_POOL_SAFETY_RECORD). The EXEMPTION GROUNDS are the reason this entry matters: they say a barrier may lawfully stay as it is, they are the first document anybody asks for after a drowning, and a sweep through them would leave a decision nobody could defend. The officer\'s own `notes` column is swept rather than exempt.' },
  { entity: 'property.pool_inspection', why: 'What an officer or a private certifier found at a barrier, and the certificate or the notice that followed. The council did not write all of these: a certifier inspects, issues and forwards, and the certifier\'s NAME AND ACCREDITATION are kept as they stood on the day, because "who said this pool was safe" is the first question asked after a drowning and today\'s accreditation is not an answer to it. A finding whose detail had been edited is a finding nobody could rely on, and a purchaser may have relied on the certificate. Whoever was PRESENT at the inspection is cleared by the plan with the rest of the file rather than swept.' },
  { entity: 'property.pool_defect', why: 'One matter that did not comply, with the steps required to put it right. Both halves are the NOTICE the owner was given, which the Act requires to state the fault and the steps, so a sweep through either would edit a document already served. There is no person here: a gate latch is about a gate.' },
  { entity: 'property.pool_event', why: 'The dated history of one pool: registered, inspected, certified, exempted, the exemption revoked, filled in. It is the evidence of WHEN each step happened, and a council that could not show when a certificate stopped being current could not explain what it told a purchaser. Part of the pool\'s record, kept and disposed of with it.' },
  { entity: 'property.fire_safety_building', why: 'The register of a BUILDING with a fire safety schedule. Its name, its class and the document that created its schedule are facts about a building, and the schedule is what a purchaser, a strata manager and a practitioner all ask the council for. The obligation to lodge is the owner\'s and a fire safety order is served on a named person, so the name is kept while the building has a schedule (rule FIRE_SAFETY_STATEMENT_RECORD). The officer\'s own `notes` column is swept rather than exempt, and the MANAGING AGENT is cleared by the plan.' },
  { entity: 'property.fire_safety_measure', why: 'One essential fire safety measure and the STANDARD OF PERFORMANCE it has to meet. A specification rather than a sentence about anybody: "AS 2419.1, at the flow and pressure in the consent" names no person and is what every statement about this building is assessed against. A sweep through it would change what a statement was certifying, after the fact.' },
  { entity: 'property.fire_safety_statement', why: 'What an owner lodged, on whose assessment, and what the council made of it. The ACCREDITED PRACTITIONER named on it is a professional acting in their professional capacity, is named on the face of the statement, and is NOT removed by anybody\'s erasure: "who certified that these sprinklers worked" is the first question asked after a fire. The council\'s own `returned_reason` was SENT TO THE OWNER as its reason for not accepting their statement, so it is a representation the council made rather than notes it may tidy up. The sequence of accepted statements is the evidence a building has been maintained continuously since it was built; destroy the middle of it and the chain is gone.' },
  { entity: 'property.fire_safety_event', why: 'The dated history of one building: registered, its schedule keyed, a statement received, accepted or returned, an order given. It is the evidence of WHEN each step happened, which is what every argument about an overdue statement turns on. Part of the building\'s record, kept and disposed of with it.' },
  { entity: 'property.property', why: 'The property register holds the LAND\'s address, not the person\'s.' },
  { entity: 'property.parcel', why: 'Land titles are a public register.' },
  { entity: 'property.employee', why: 'Employment records are a different retention regime and a different lawful basis; a staff erasure is not a resident erasure.' },
  { entity: 'property.range_ball_movement', why: 'An append-only balance ledger with an immutability trigger. It cannot be edited without removing a control that exists to stop a ledger being rewritten, so a mention here is reported for an officer to deal with rather than forced.' },
  { entity: 'property.street', why: 'The street register. `full_name` here is the STREET\'s name — "Poplar Avenue, Armidale NSW 2350" — and a resident whose surname happens to be a street name must not have the register swept out from under it. Land, not people, like property.property and property.parcel.' },
  // ---- The governance module: the statutory record of a council meeting ----
  // These are NOT exempt because they are inconvenient to sweep. They are the
  // record the Local Government Act 1993 s.375 requires a council to keep and
  // confirm, classed as retained permanently under the local government
  // disposal authority. A minute quietly edited after confirmation is not a
  // minute; a resolution the council can no longer read is not a resolution.
  // The mention is reported on the certificate instead, so the resident is told
  // which record keeps their name and under which Act — the same answer the
  // planning register gets. The TRANSCRIPT is deliberately NOT in this list: it
  // is a working reference, not the record, it is swept, and it has its own
  // retention (see MaintenanceService).
  { entity: 'property.gov_minutes', why: 'Minutes of a council meeting. Local Government Act 1993 s.375 requires them to be kept and confirmed at a later meeting; the local government disposal authority (FA450) retains them permanently as State archives.' },
  { entity: 'property.gov_minute_item', why: 'The official wording of a minute for one item of business. Part of the minutes (LGA 1993 s.375).' },
  { entity: 'property.gov_minutes_version', why: 'Version snapshots of the minutes — the evidence of what an amendment amended. Destroying them would leave amendments that cannot be checked.' },
  { entity: 'property.gov_minute_amendment', why: 'The previous and new wording of a minute the council resolved to amend, which is the proof the amendment was resolved rather than typed.' },
  { entity: 'property.gov_resolution', why: 'What a council actually resolved. A resolution naming a person names them because the council resolved it that way (LGA 1993 s.375).' },
  { entity: 'property.agenda_item', why: 'The business before the council at a meeting, kept with the minutes it belongs to, including the s.10A ground on which an item was considered in closed session.' },
  { entity: 'property.gov_report', why: 'A report to council: the advice a decision was taken on, with its authorisation chain and determination.' },
  { entity: 'property.gov_report_section', why: 'The body of a council report, section by section. Same record as the report.' },
  { entity: 'property.gov_report_version', why: 'Version snapshots of a council report — how an edit to an authorised report is proved.' },
  { entity: 'property.gov_publication', why: 'The evidence of what the council published, when, at what visibility and by whom.' },
  { entity: 'property.gov_interest_declaration', why: 'A councillor\'s declared pecuniary or non-pecuniary interest, against the item it was declared on. LGA 1993 Part 4 and the Model Code of Conduct require it to be recorded and disclosed, and it is what makes a division lawful — a vote taken with an undeclared interest is voidable. Information about the holder of a public office in that capacity; not editable to satisfy a request from the councillor or anybody else.' },
  { entity: 'property.gov_vote', why: 'How each councillor voted. LGA 1993 s.375A requires a division on a planning matter to be recorded and made public.' },
  { entity: 'property.gov_meeting_attendance', why: 'Who was present, an apology or absent — the record quorum is judged against and the basis of a s.234 vacancy for non-attendance.' },
  // ---- The disposal register: the evidence that a destruction was lawful ----
  // Added with `disposal` to the verification sweep (see SWEEP_SCHEMAS). These
  // are not new decisions — erasure.plan.ts has classified both as
  // `statutory_keep` since 0215 — they are that decision repeated where the
  // verification can read it, so a resident is TOLD on their certificate which
  // record keeps their information and why, instead of the entry landing under
  // "occurrences remaining" and reading as an erasure that did not finish.
  { entity: 'disposal.item', why: 'The disposal register: what was destroyed, under which authority and class, who authorised it and when. After a lawful destruction this row is the only evidence the destruction was lawful, and it keeps the document title — which carries a property address by design — because a destruction register that cannot say what it destroyed answers neither an audit nor a GIPA application for a record that no longer exists. Permanent, and itself a State record.' },
  { entity: 'disposal.hold', why: 'Why a disposal was frozen: "GIPA application by <name>", "litigation — <matter>". Kept after release, because the question a hold answers at audit is not "what is frozen now" but "why was this not destroyed in 2027", and a deleted hold cannot answer it.' },
  { entity: 'property.councillor', why: 'The elected members register. Who held office, in which ward and for what term is published under the Local Government Act 1993, and every minute, division and declared interest in the meetings module is written against it — sweeping the name out of it would leave a public record of decisions taken by nobody. See the PUBLIC_OFFICE_RECORD entry in erasure.plan.ts. The same person\'s RESIDENT record is erased as normal; what survives here is the office.' },
];

/**
 * The schemas the post-erasure verification searches.
 *
 * DERIVED from the census rather than written out a second time, because the
 * two lists had already drifted and a list kept in step by hand drifts again.
 * The census covers `disposal` deliberately — the disposal register keeps
 * document titles, and a document title carries a property address by design —
 * and this list did not, so the one schema the plan singles out as permanently
 * holding residents' addresses was the one schema the "does anything remain?"
 * check never looked at. The verification can only ever run once, inside the
 * erasure, because afterwards the identifiers no longer exist to search for.
 *
 * `audit` is the one addition, and has to be: it is a single table with its own
 * structural and text scrub inside the erasure rather than a census entry, but
 * the verification is the check that looks EVERYWHERE, including at the places
 * the erasure has already claimed to deal with.
 *
 * `records` is in neither list, and that is a decision rather than the same
 * oversight repeated: it holds `records.file_parent` and nothing else — which
 * child register hangs off which parent, and what to call the part. No
 * identifier, no contact detail, no free-text field an officer can type a name
 * into. Nothing to find.
 */
const SWEEP_SCHEMAS: readonly string[] = [...CENSUS_SCHEMAS, 'audit'];

type Identifiers = { values: string[]; regex: string | null };

/* The row ceiling the erasure register applies, named once so the list read and
   the count endpoint beside it cannot drift apart. */
const ERASURE_CAP = 500;

@Injectable()
export class PrivacyService implements OnModuleInit {
  private readonly log = new Logger('PrivacyService');

  constructor(
    private readonly tenant: TenantService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
    private readonly storage: AttachmentStorageService,
  ) {}

  onModuleInit(): void {
    // The job payload carries ONLY the request id. Everything the run needs it
    // reads live from the database — deliberately, because platform.job rows are
    // kept after completion and a payload holding the resident's name would be a
    // copy of exactly what is being erased, sitting in a table nobody thinks of.
    this.registry.register('privacy.erase', async ({ council, payload }) => this.runErasure(council, payload?.requestId));
  }

  // =========================================================================
  //  Small helpers
  // =========================================================================
  private lit(s: string): string { return `'${String(s).replace(/'/g, "''")}'`; }

  /** The rules catalogue, for the staff screen: named, explained, quotable. */
  rules() {
    return ERASURE_RULES.map((r) => ({
      code: r.code, title: r.title, effect: r.effect,
      overridable: r.overridable, basis: r.basis, remedy: r.remedy ?? null,
    }));
  }

  /** What the erasure will NOT touch, and why — published alongside the rules. */
  exemptions() { return SWEEP_EXEMPT; }

  /**
   * The personal data register: every table that holds personal information but
   * has no key back to the resident register, and what was decided about it.
   *
   * Published because a decision to KEEP a statutory record is only a decision
   * if somebody can read it — on the staff screen, and on the certificate that
   * tells a resident which records survive their erasure and under which Act.
   */
  register() {
    return Object.entries(PERSONAL_DATA_REGISTER)
      .map(([entity, e]) => ({ entity, ...e }))
      .sort((a, b) => a.entity.localeCompare(b.entity));
  }

  // =========================================================================
  //  The plan
  // =========================================================================
  /**
   * Build the plan for one customer: what would be erased, what would be kept,
   * how many rows each decision touches, and every rule that fires.
   *
   * Called by the preview AND by the execution. The only difference between them
   * is that the execution then applies it.
   */
  private async buildPlan(c: PoolClient, customerId: string, tombstone: string, ids: Identifiers) {
    // ---- 1. Validate the plan against the catalogue -----------------------
    // The merge learned this lesson the expensive way: a hand-written list of
    // customer-referencing tables silently stopped being complete and nothing
    // failed. Here, incompleteness would mean certifying an erasure that did not
    // happen, so an unclassified table is a hard block rather than a skip.
    const refs = (await c.query(
      `SELECT n.nspname || '.' || t.relname AS "table", a.attname AS "column"
         FROM pg_constraint con
         JOIN pg_class t   ON t.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_class ft  ON ft.oid = con.confrelid
         JOIN pg_namespace fn ON fn.oid = ft.relnamespace
         JOIN unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
         JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
        WHERE con.contype = 'f'
          AND fn.nspname = 'property' AND ft.relname = 'customer'
          AND array_length(con.conkey, 1) = 1
        ORDER BY 1, 2`)).rows as Array<{ table: string; column: string }>;

    const plan = erasurePlan();
    const planned = new Set(plan.map((p) => p.entity));
    const unclassified = refs.filter((r) =>
      !planned.has(r.table) && !NO_PERSONAL_CONTENT[`${r.table}.${r.column}`]);

    // ---- 1b. The SECOND axis: personal information with no key to follow ---
    // A foreign key to property.customer is the right question for the resident
    // register and blind to the three ways personal information arrives without
    // one — a shadow copy of the register (imports.import_row.raw), a separate
    // identity matched only by email, and a polymorphic entity_code/record_id
    // edge. Derived on the same catalogue, on the same three mechanical rules
    // every run, so nobody has to remember to update a list. See the census
    // note in erasure.plan.ts.
    const census = await this.censusCandidates(c);
    const unregistered = census.filter((t) => !planned.has(t.entity) && !PERSONAL_DATA_REGISTER[t.entity]);

    // ---- 2. Validate every column the plan names actually exists ----------
    // A renamed column would otherwise mean the erasure quietly did nothing to
    // it and still reported success.
    // The type map covers the GLOBAL_SWEEP tables as well as the plan's own.
    // A jsonb column has to be rewritten as `regexp_replace(col::text, …)::jsonb`
    // and a text one must NOT be, so a column whose type is unknown is a column
    // the sweep would get wrong — and `imports.import_row.raw` is exactly that
    // case: swept globally, named in no plan entry, and jsonb.
    const typeTargets = [...new Set([...planned, ...GLOBAL_SWEEP.map((g) => g.entity)])];
    const cols = (await c.query(
      `SELECT table_schema || '.' || table_name AS t, column_name AS c, data_type AS dt
         FROM information_schema.columns
        WHERE table_schema || '.' || table_name = ANY($1)`,
      [typeTargets])).rows as Array<{ t: string; c: string; dt: string }>;
    const known = new Map<string, Set<string>>();
    const typeOf = new Map<string, string>();
    for (const r of cols) {
      if (!known.has(r.t)) known.set(r.t, new Set());
      known.get(r.t)!.add(r.c);
      typeOf.set(`${r.t}.${r.c}`, r.dt);
    }
    const missing: string[] = [];
    for (const e of plan) {
      if (!known.has(e.entity)) { missing.push(e.entity); continue; }
      for (const col of e.columns || []) {
        if (!known.get(e.entity)!.has(col)) missing.push(`${e.entity}.${col}`);
      }
    }

    // ---- 3. Count what each decision would touch --------------------------
    // A `sweep` is counted with the SAME predicate the sweep itself uses — the
    // person's identifiers actually appearing in one of the columns — not just
    // "rows belonging to this person". Counting the looser thing would make the
    // preview promise changes the execution then would not make, and the whole
    // point of building both from one function is that they cannot disagree.
    const entries: Array<PlanEntry & { rows: number; seq: number }> = [];
    let seq = 0;
    for (const e of plan) {
      let rows = 0;
      if (known.has(e.entity)) {
        let where = e.where;
        const params: any[] = [customerId];
        if (e.action === 'sweep') {
          const cols = (e.columns || []).filter((col) => known.get(e.entity)!.has(col));
          if (!ids.regex || !cols.length) { entries.push({ ...e, rows: 0, seq: seq++ }); continue; }
          params.push(ids.regex);
          where = `(${e.where}) AND (${cols.map((col) => `COALESCE(${col}::text,'') ~* $2`).join(' OR ')})`;
        }
        const r = await c.query(`SELECT count(*)::int AS n FROM ${e.entity} WHERE ${where}`, params);
        rows = Number(r.rows[0]?.n || 0);
      }
      entries.push({ ...e, rows, seq: seq++ });
    }

    // ---- 4. Run every named rule ------------------------------------------
    const findings = await this.runRules(c, customerId, unclassified, unregistered);

    return {
      entries, findings, unclassified, unregistered, census, missing, typeOf, tombstone,
      catalogueTables: new Set(refs.map((r) => r.table)).size,
      classifiedTables: planned.size,
      registeredTables: Object.keys(PERSONAL_DATA_REGISTER).length,
    };
  }

  /**
   * Every table in the business schemas that the CATALOGUE says may hold
   * personal information, on three rules and no list.
   *
   *   named  a column named like a person — customer_id, full_name, email,
   *          phone, mobile, sent_to, date_of_birth, … (PERSONAL_COLUMN_PATTERN).
   *          Deliberately over-inclusive: a false positive costs one line in the
   *          register, a false negative is somebody's address nobody remembered.
   *   ledger every table in the `imports` schema. The migration ledger holds
   *          whatever register was loaded through it, and NOTHING about its own
   *          column names says so — `raw` is a jsonb blob that happens to be
   *          every resident in the council.
   *   poly   an entity_code + record_id pair, which is how this codebase spells
   *          a link it could not express as a foreign key. property.communication
   *          and property.attachment are both reached that way, and both had to
   *          be named by hand in the plan because nothing found them.
   *
   * Returns the table and WHICH rule caught it, so a person reading the block
   * can see why they are being asked about it.
   */
  private async censusCandidates(c: PoolClient): Promise<Array<{ entity: string; why: string; columns: string }>> {
    const r = await c.query(
      `WITH cols AS (
         SELECT c.table_schema AS s, c.table_name AS t, c.column_name AS col
           FROM information_schema.columns c
           JOIN information_schema.tables tb
             ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
            AND tb.table_type = 'BASE TABLE'
          WHERE c.table_schema = ANY($1)
       ),
       named AS (
         SELECT s, t, 'a column named like a person' AS why,
                string_agg(col, ', ' ORDER BY col) AS columns
           FROM cols WHERE col ~ $2 GROUP BY s, t
       ),
       ledger AS (
         SELECT DISTINCT s, t, 'in the migration ledger, which holds whatever register was loaded' AS why,
                '(whole table)'::text AS columns
           FROM cols WHERE s = 'imports'
       ),
       poly AS (
         SELECT DISTINCT s, t, 'a polymorphic entity_code / record_id link, which no foreign key expresses' AS why,
                'entity_code, record_id'::text AS columns
           FROM cols WHERE col = 'entity_code'
            AND (s, t) IN (SELECT s, t FROM cols WHERE col = 'record_id')
       ),
       -- The fourth rule, and the one that finds the governance module. A row
       -- that points at property.employee, property.councillor or
       -- property.applicant is a row ABOUT A NAMED PERSON even when not one of
       -- its own columns is called anything person-shaped: gov_vote is a
       -- councillor id and the word "against"; gov_interest_declaration is a
       -- councillor id and the nature of their pecuniary interest. The customer
       -- register is not in this list because it has its own rule above, with
       -- its own block.
       person_fk AS (
         SELECT DISTINCT n.nspname AS s, t.relname AS t,
                'a foreign key to another register OF PEOPLE (' || ft.relname || ')' AS why,
                '(row is about a named person)'::text AS columns
           FROM pg_constraint con
           JOIN pg_class t ON t.oid = con.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
           JOIN pg_class ft ON ft.oid = con.confrelid
           JOIN pg_namespace fn ON fn.oid = ft.relnamespace
          WHERE con.contype = 'f' AND fn.nspname = 'property'
            AND ft.relname IN ('employee', 'councillor', 'applicant')
            AND n.nspname = ANY($1) AND t.relname <> ft.relname
       ),
       all_hits AS (SELECT * FROM named UNION ALL SELECT * FROM ledger
                    UNION ALL SELECT * FROM poly UNION ALL SELECT * FROM person_fk)
       SELECT s || '.' || t AS entity,
              string_agg(DISTINCT why, '; ') AS why,
              string_agg(DISTINCT columns, ' / ') AS columns
         FROM all_hits GROUP BY 1 ORDER BY 1`,
      [CENSUS_SCHEMAS, PERSONAL_COLUMN_PATTERN]);
    return r.rows as Array<{ entity: string; why: string; columns: string }>;
  }

  /** Evaluate every named rule against this customer. */
  private async runRules(
    c: PoolClient, customerId: string,
    unclassified: Array<{ table: string; column: string }>,
    unregistered: Array<{ entity: string; why: string; columns: string }> = [],
  ) {
    const out: Array<{ code: string; title: string; effect: string; overridable: boolean;
                       basis: string; remedy: string | null; count: number; fired: boolean; detail: string }> = [];

    for (const rule of ERASURE_RULES) {
      let n = 0;
      // The references a rule's own SQL returned alongside its count, where it
      // returns any. A finding that says how many records are beyond this
      // system's reach without saying WHICH ones leaves a records officer with a
      // number and no way to act on it — and the finding is what is stored on
      // the request and printed on the certificate, so if the references do not
      // travel with the count here, they are never available again.
      let refs = '';
      if (rule.sql) {
        const r = await c.query(rule.sql, [customerId]);
        n = Number(r.rows[0]?.n || 0);
        refs = String(r.rows[0]?.refs ?? '');
      } else if (rule.code === 'WHS_INCIDENT_NAMED') {
        const ids = await this.identifiers(c, customerId);
        if (ids.regex) {
          const r = await c.query(
            `SELECT count(*)::int AS n FROM property.whs_incident
              WHERE COALESCE(description,'') ~* $1 OR COALESCE(location,'') ~* $1 OR COALESCE(treatment,'') ~* $1`,
            [ids.regex]);
          n = Number(r.rows[0]?.n || 0);
        }
      } else if (rule.code === 'AUDIT_TRAIL_RETAINED') {
        const r = await c.query(
          `SELECT count(*)::int AS n FROM audit.audit_log
            WHERE entity_table = 'customer' AND record_id = $1::text`, [customerId]);
        n = Number(r.rows[0]?.n || 0);
      }
      out.push({
        code: rule.code, title: rule.title, effect: rule.effect, overridable: rule.overridable,
        basis: rule.basis, remedy: rule.remedy ?? null, count: n,
        fired: rule.effect === 'block' ? n > 0 : n > 0 || rule.code === 'AUDIT_TRAIL_RETAINED',
        detail: rule.explain(n, refs),
      });
    }

    // The integrity rule. It is not in erasure.rules.ts because its input is the
    // shape of the database rather than the person's records — but it reads and
    // behaves exactly like the others, and it is the one that stops an erasure
    // being certified against a plan that has fallen behind the schema.
    out.unshift({
      code: 'UNCLASSIFIED_TABLE',
      title: 'A table referencing customers is not classified in the erasure plan',
      effect: 'block', overridable: false,
      basis: 'System integrity. A table added since the plan was written would keep the resident\'s information after the council had certified that it was gone. The person who adds the table decides what happens to it.',
      remedy: 'Classify it in apps/api/src/privacy/erasure.plan.ts — erase, keep, or list it in NO_PERSONAL_CONTENT with a reason.',
      count: unclassified.length,
      fired: unclassified.length > 0,
      detail: unclassified.length
        ? `Not classified: ${unclassified.map((u) => `${u.table}.${u.column}`).join(', ')}`
        : 'Every table that references a customer is classified.',
    });

    // The second integrity rule, and the one that catches what a foreign key
    // cannot. UNCLASSIFIED_TABLE asks "does anything point at this person?";
    // this asks "does anything hold a person at all?" — which is the question
    // the migration ledger, the stakeholder CRM and the meeting transcript all
    // answer yes to without a key to follow.
    out.unshift({
      code: 'UNCLASSIFIED_PERSONAL_DATA',
      title: 'A table that holds personal information is not classified anywhere',
      effect: 'block', overridable: false,
      basis: 'System integrity. Personal information gets into this database without a foreign key to the resident register in three ways — a shadow copy of a whole register (the migration ledger), a separate identity matched only by an email address, and a polymorphic entity_code/record_id edge. None of them is visible to the customer-reference check, and all three have already happened here. The catalogue is asked directly instead, so a table added next year is found by the same three rules that found these.',
      remedy: 'Decide what happens to it and write the decision down: an entry in erasurePlan() if a resident erasure should reach it, or an entry in PERSONAL_DATA_REGISTER (apps/api/src/privacy/erasure.plan.ts) saying it is a statutory record, a staff record, a third party, on a retention, or not personal at all — with the reason.',
      count: unregistered.length,
      fired: unregistered.length > 0,
      detail: unregistered.length
        ? `Not classified: ${unregistered.map((u) => `${u.entity} (${u.why})`).join('; ')}`
        : 'Every table the catalogue says may hold personal information is classified — in the erasure plan, or in the personal data register with the reason it needs no erasure.',
    });
    return out;
  }

  /**
   * The person's identifying values, as one case-insensitive regular expression.
   *
   * These are the only things a text sweep can look for, and their limits are
   * worth being honest about: a nickname, a misspelling or a maiden name that
   * was never stored will not be found by any of this, and the certificate says
   * so rather than implying a completeness nobody can deliver.
   *
   * Word boundaries (\y) matter — without them a first name like "Ann" would be
   * cut out of the middle of "Announcement". Phone numbers are matched with
   * optional separators so "0401270189" and "0401 270 189" both go.
   *
   * NOTHING here is ever written to a table, a job payload or a log. The values
   * live in memory for the length of one erasure and nowhere else.
   */
  private async identifiers(c: PoolClient, customerId: string): Promise<Identifiers> {
    const cust = (await c.query(
      `SELECT full_name, first_name, middle_names, last_name, business_name,
              email::text AS email, phone, mobile, postal_line1, postal_line2, customer_number
         FROM property.customer WHERE id = $1`, [customerId])).rows[0];
    if (!cust) return { values: [], regex: null };

    const extra = (await c.query(
      `SELECT (SELECT string_agg(email::text, '|') FROM property.portal_account WHERE customer_id = $1) AS portal,
              (SELECT string_agg(name, '|') FROM property.ar_debtor WHERE customer_id = $1) AS debtor,
              (SELECT string_agg(email::text || '|' || COALESCE(full_name,'') || '|' || COALESCE(username::text,''), '|')
                 FROM property.engagement_participant
                WHERE email = (SELECT email FROM property.customer WHERE id = $1)) AS engage`,
      [customerId])).rows[0];

    const raw: string[] = [
      cust.full_name, cust.first_name, cust.last_name, cust.business_name,
      cust.email, cust.phone, cust.mobile, cust.postal_line1, cust.postal_line2,
      ...String(extra?.portal || '').split('|'),
      ...String(extra?.debtor || '').split('|'),
      ...String(extra?.engage || '').split('|'),
    ].filter(Boolean) as string[];

    // Middle names on their own are too weak to sweep for; as part of the full
    // name they are already covered.
    const seen = new Set<string>();
    const values: string[] = [];
    for (const v of raw) {
      const t = String(v).trim();
      // No quotes or backslashes: these values are also substituted into jsonb
      // payloads, and a stray quote would corrupt the document rather than
      // redact it. Nothing legitimate in a name or an address needs them.
      if (/["\\]/.test(t)) continue;
      if (t.length < 3) continue;
      const key = t.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key); values.push(t);
    }
    // The customer NUMBER is deliberately not swept: it is the council's own
    // reference, it is kept on purpose, and sweeping it would cut the erasure's
    // own evidence out of the ledger.
    if (!values.length) return { values: [], regex: null };

    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const parts = values.map((v) => {
      const digits = v.replace(/\D/g, '');
      // A phone number: match it however it happens to be punctuated.
      if (digits.length >= 8 && digits.length === v.replace(/[\s()+-]/g, '').length) {
        return digits.split('').join('[\\s()+-]?');
      }
      // A name or address: tolerate any run of whitespace between the words.
      return esc(v).replace(/\s+/g, '\\s+');
    });
    return { values, regex: `\\y(${parts.join('|')})\\y` };
  }

  // =========================================================================
  //  Preview (the same plan, described)
  // =========================================================================
  /** What an erasure of this customer would do. Reads only; changes nothing. */
  async preview(council: string, customerId: string, requestNumber?: string) {
    return this.tenant.withUser(council, null, async (c) => {
      const cust = (await c.query(
        `SELECT id, customer_number AS "customerNumber", full_name AS "fullName",
                erased_at AS "erasedAt", is_active AS "isActive"
           FROM property.customer WHERE id = $1`, [customerId])).rows[0];
      if (!cust) throw new NotFoundException('Customer not found');
      const tombstone = this.tombstoneLabel(requestNumber);
      const ids = await this.identifiers(c, customerId);
      const built = await this.buildPlan(c, customerId, tombstone, ids);
      return this.describe(cust, built);
    });
  }

  private tombstoneLabel(requestNumber?: string) {
    // Carries the request number and nothing else. It is a pointer to the
    // DECISION, not to the person — and the decision record is itself
    // de-identified when the erasure completes, so following it leads to who
    // authorised the erasure and when, never to who was erased.
    return requestNumber ? `[Erased resident ${requestNumber}]` : '[Erased resident]';
  }

  private describe(cust: any, built: Awaited<ReturnType<PrivacyService['buildPlan']>>) {
    const erased = built.entries.filter((e) => e.action !== 'keep' && e.rows > 0);
    const kept = built.entries.filter((e) => e.action === 'keep');
    const blockers = built.findings.filter((f) => f.effect === 'block' && f.fired);
    const retained = built.findings.filter((f) => f.effect === 'retain' && f.fired);
    const review = built.findings.filter((f) => f.effect === 'review' && f.fired);
    const shape = (e: any) => ({
      seq: e.seq, entity: e.entity, label: e.label, action: e.action,
      columns: e.columns || [], rows: e.rows, reason: e.reason, rule: e.rule ?? null,
    });
    return {
      customer: {
        id: cust.id, customerNumber: cust.customerNumber, name: cust.fullName,
        alreadyErased: !!cust.erasedAt, erasedAt: cust.erasedAt ?? null,
      },
      tombstone: built.tombstone,
      // Everything that changes, in the order it will happen.
      willErase: erased.map(shape),
      // Stated as loudly as what goes: a preview that only lists deletions lets
      // a resident believe more was destroyed than actually was.
      willKeep: kept.map(shape),
      rowsToChange: erased.reduce((s, e) => s + e.rows, 0),
      tablesToChange: new Set(erased.map((e) => e.entity)).size,
      findings: built.findings,
      blockers, retained, review,
      canProceed: blockers.length === 0,
      planIntegrity: {
        // "Does the plan still cover this database?" — the catalogue's count of
        // tables that reference a customer, against the number the plan
        // classifies, so the two can be compared at a glance and by a test.
        catalogueTables: built.catalogueTables,
        classifiedTables: built.classifiedTables,
        planEntries: built.entries.length,
        unclassified: built.unclassified,
        missingColumns: built.missing,
        // The second axis: every table the catalogue says may hold personal
        // information, and whether anybody has decided about it.
        censusTables: built.census.length,
        registeredTables: built.registeredTables,
        unregistered: built.unregistered,
        ok: built.unclassified.length === 0 && built.missing.length === 0
            && built.unregistered.length === 0,
      },
      personalDataRegister: built.census.map((t) => {
        const inPlan = built.entries.find((e) => e.entity === t.entity);
        const reg = PERSONAL_DATA_REGISTER[t.entity];
        return {
          entity: t.entity, foundBy: t.why, columns: t.columns,
          disposition: reg?.disposition ?? (inPlan ? 'erasure_plan' : 'UNCLASSIFIED'),
          label: reg?.label ?? inPlan?.label ?? t.entity,
          retention: reg?.retention ?? null,
          reason: reg?.reason ?? inPlan?.reason ?? 'Nobody has decided about this table.',
        };
      }),
      sweepExemptions: SWEEP_EXEMPT,
      // Published so the drift that hid `disposal` from the verification for two
      // releases is visible on the screen rather than only in a source file.
      verificationSchemas: SWEEP_SCHEMAS,
      globalSweepTables: GLOBAL_SWEEP.map((g) => ({ entity: g.entity, columns: g.columns, why: g.why })),
    };
  }

  // =========================================================================
  //  The workflow
  // =========================================================================
  /* One predicate for the erasure register and the count beside it. */
  private listWhere(opts: { status?: string }) {
    const params: any[] = []; const where: string[] = [];
    if (opts.status) { params.push(opts.status); where.push(`r.status = $${params.length}`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  /**
   * How many erasure requests the filters really match, and how many are still
   * OPEN, against the 500 the register shows.
   *
   * A right-to-erasure register is not like the others here: it is the evidence
   * that the council answered privacy requests, and the evidence that it answered
   * them IN TIME. The order already puts live work first, so the 500 that came back
   * were the requests still moving and the executed history was what fell away.
   * That is the better half to lose, and it still loses the half somebody comes to
   * this screen for: a resident asking what happened to their earlier request, or a
   * privacy officer assembling the annual return.
   *
   * `open` is counted in the database over the whole set, because it is the number
   * that says whether anything is sitting past its statutory clock, and a figure
   * taken from the visible 500 can only ever say things are calmer than they are.
   *
   * The five user and customer joins in the list are there to put names on rows and
   * none can change the row count, so the count reads the request table alone.
   */
  async listCount(council: string, opts: { status?: string } = {}): Promise<RegisterCount & { open: number }> {
    const { wsql, params } = this.listWhere(opts);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n,
              count(*) FILTER (WHERE r.status IN ('draft','verified','assessed','approved'))::int AS open
         FROM property.erasure_request r
        ${wsql}`, params);
    return { total: Number(r?.n || 0), cap: ERASURE_CAP, open: Number(r?.open || 0) };
  }

  async list(council: string, opts: { status?: string } = {}) {
    const { wsql, params } = this.listWhere(opts);
    return this.tenant.query(council,
      `SELECT r.id, r.request_number AS "requestNumber", r.status, r.source,
              r.customer_id AS "customerId", r.customer_number AS "customerNumber",
              c.full_name AS "customerName", c.erased_at AS "customerErasedAt",
              r.created_at AS "createdAt", r.decided_at AS "decidedAt", r.decision,
              r.executed_at AS "executedAt", r.certificate_number AS "certificateNumber",
              r.error,
              vu.display_name AS "verifiedBy", au.display_name AS "assessedBy",
              du.display_name AS "decidedBy", eu.display_name AS "executedBy"
         FROM property.erasure_request r
         LEFT JOIN property.customer c ON c.id = r.customer_id
         LEFT JOIN platform.app_user vu ON vu.id = r.verified_by
         LEFT JOIN platform.app_user au ON au.id = r.assessed_by
         LEFT JOIN platform.app_user du ON du.id = r.decided_by
         LEFT JOIN platform.app_user eu ON eu.id = r.executed_by
        ${wsql}
        ORDER BY (r.status IN ('draft','verified','assessed','approved')) DESC, r.created_at DESC
        LIMIT ${ERASURE_CAP}`, params);
  }

  async getOne(council: string, id: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT r.*, c.full_name AS "customerName", c.erased_at AS "customerErasedAt",
              c.legal_hold_until AS "legalHoldUntil", c.legal_hold_reason AS "legalHoldReason",
              vu.display_name AS "verifiedByName", au.display_name AS "assessedByName",
              du.display_name AS "decidedByName", eu.display_name AS "executedByName"
         FROM property.erasure_request r
         LEFT JOIN property.customer c ON c.id = r.customer_id
         LEFT JOIN platform.app_user vu ON vu.id = r.verified_by
         LEFT JOIN platform.app_user au ON au.id = r.assessed_by
         LEFT JOIN platform.app_user du ON du.id = r.decided_by
         LEFT JOIN platform.app_user eu ON eu.id = r.executed_by
        WHERE r.id = $1`, [id]);
    if (!rows.length) throw new NotFoundException('Erasure request not found');
    const r = rows[0];
    const [events, targets] = await Promise.all([
      this.tenant.query(council,
        `SELECT event, detail, actor_name AS "actorName", at FROM property.erasure_event
          WHERE request_id = $1 ORDER BY at, event`, [id]),
      this.tenant.query(council,
        `SELECT phase, seq, entity, label, action, columns, rows_affected AS "rows", reason, rule_code AS "rule"
           FROM property.erasure_target WHERE request_id = $1 ORDER BY phase DESC, seq`, [id]),
    ]);
    return {
      id: r.id, requestNumber: r.request_number, status: r.status, source: r.source,
      customerId: r.customer_id, customerNumber: r.customer_number, customerName: r.customerName,
      customerErasedAt: r.customerErasedAt,
      legalHoldUntil: r.legalHoldUntil, legalHoldReason: r.legalHoldReason,
      requesterName: r.requester_name, requesterContact: r.requester_contact,
      requesterRelation: r.requester_relation, identityEvidence: r.identity_evidence,
      grounds: r.grounds,
      verifiedAt: r.verified_at, verifiedBy: r.verifiedByName, verificationMethod: r.verification_method,
      assessedAt: r.assessed_at, assessedBy: r.assessedByName, assessmentNotes: r.assessment_notes,
      findings: r.findings, overrides: r.overrides,
      decision: r.decision, decisionReason: r.decision_reason, decidedAt: r.decided_at, decidedBy: r.decidedByName,
      executedAt: r.executed_at, executedBy: r.executedByName, error: r.error,
      preview: r.preview, result: r.result,
      certificateNumber: r.certificate_number, certificateAt: r.certificate_at,
      events, targets,
    };
  }

  private async event(c: PoolClient, requestId: string, actorId: string | null, event: string, detail: any = {}) {
    const name = actorId
      ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id = $1`, [actorId])).rows[0]?.display_name
      : null;
    await c.query(
      `INSERT INTO property.erasure_event (request_id, event, detail, actor_id, actor_name)
       VALUES ($1,$2,$3::jsonb,$4,$5)`,
      [requestId, event, JSON.stringify(detail ?? {}), actorId, name || (actorId ? null : 'System')]);
  }

  /** Record a request. Nothing is verified, assessed or done yet. */
  async create(council: string, userId: string | null, dto: any) {
    const customerId = String(dto?.customerId || '').trim();
    if (!customerId) throw new BadRequestException('Choose the resident this request is about');
    const source = dto?.source === 'retention' ? 'retention' : 'request';
    if (source === 'request' && !String(dto?.requesterName || '').trim()) {
      throw new BadRequestException('Record who asked — a request with no requester cannot be verified later');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const cust = (await c.query(
        `SELECT id, customer_number, erased_at FROM property.customer WHERE id = $1`, [customerId])).rows[0];
      if (!cust) throw new NotFoundException('Customer not found');
      let r;
      try {
        r = await c.query(
          `INSERT INTO property.erasure_request
             (customer_id, customer_number, source, requester_name, requester_contact,
              requester_relation, identity_evidence, grounds, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           RETURNING id, request_number`,
          [customerId, cust.customer_number, source, dto?.requesterName || null,
           dto?.requesterContact || null, dto?.requesterRelation || 'self',
           dto?.identityEvidence || null, dto?.grounds || null, userId]);
      } catch (e: any) {
        // uq_erasure_request_live: one live request per person. Two officers each
        // running one would each plan against a database the other was changing.
        if (e?.code === '23505') throw new ConflictException('There is already an erasure request in progress for this resident.');
        throw e;
      }
      const id = r.rows[0].id;
      await this.event(c, id, userId, 'received', { source, alreadyErased: !!cust.erased_at });
      return { id, requestNumber: r.rows[0].request_number, status: 'draft' };
    });
  }

  /**
   * Record that the person's identity was checked.
   *
   * A separate step with its own permission because erasing the wrong person on
   * the word of somebody who rang up is the failure that cannot be repaired.
   */
  async verify(council: string, userId: string | null, id: string, dto: any) {
    const method = String(dto?.method || '').trim();
    if (!method) throw new BadRequestException('Record HOW the identity was checked (in person, verified document, portal login, …)');
    return this.tenant.withUser(council, userId, async (c) => {
      const r = (await c.query(`SELECT status FROM property.erasure_request WHERE id = $1`, [id])).rows[0];
      if (!r) throw new NotFoundException('Erasure request not found');
      if (!['draft', 'verified'].includes(r.status)) throw new BadRequestException('This request has moved past identity verification.');
      await c.query(
        `UPDATE property.erasure_request
            SET status = 'verified', verified_by = $2, verified_at = now(),
                verification_method = $3, identity_evidence = COALESCE($4, identity_evidence)
          WHERE id = $1`, [id, userId, method, dto?.evidence || null]);
      await this.event(c, id, userId, 'identity_verified', { method });
      return { id, status: 'verified' };
    });
  }

  /**
   * Assess the request: run every named rule, build the preview from the same
   * code the execution will use, and store both on the request.
   */
  async assess(council: string, userId: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, userId, async (c) => {
      const req = (await c.query(
        `SELECT id, request_number, customer_id, status, source FROM property.erasure_request WHERE id = $1`, [id])).rows[0];
      if (!req) throw new NotFoundException('Erasure request not found');
      if (['completed', 'refused', 'withdrawn', 'executing'].includes(req.status)) {
        throw new BadRequestException('This request has already been concluded.');
      }
      if (req.source === 'request' && req.status === 'draft') {
        throw new BadRequestException('Verify the person\'s identity before assessing the request.');
      }

      const cust = (await c.query(
        `SELECT id, customer_number AS "customerNumber", full_name AS "fullName",
                erased_at AS "erasedAt", is_active AS "isActive"
           FROM property.customer WHERE id = $1`, [req.customer_id])).rows[0];
      const ids = await this.identifiers(c, req.customer_id);
      const built = await this.buildPlan(c, req.customer_id, this.tombstoneLabel(req.request_number), ids);
      const preview = this.describe(cust, built);

      // The preview goes BACK to the officer with the resident's name on it —
      // they are about to authorise an irreversible act and need to see who it
      // is about. The copy STORED on the request does not. This row survives the
      // erasure as evidence, so a name inside it would be the workflow quietly
      // keeping the one thing the workflow exists to destroy.
      const storedPreview = { ...preview, customer: { ...preview.customer, name: undefined } };

      // Overrides an officer has consciously applied. Only rules the catalogue
      // marks overridable can appear — a statutory block is not a checkbox.
      const overrides = this.normaliseOverrides(dto?.overrides);
      const stillBlocked = preview.blockers.filter((b) => !overrides.some((o) => o.code === b.code));

      await c.query(
        `UPDATE property.erasure_request
            SET status = 'assessed', assessed_by = $2, assessed_at = now(),
                assessment_notes = $3, findings = $4::jsonb, overrides = $5::jsonb, preview = $6::jsonb
          WHERE id = $1`,
        [id, userId, dto?.notes || null, JSON.stringify(built.findings),
         JSON.stringify(overrides), JSON.stringify(storedPreview)]);

      // The plan is written out row by row so it can be compared, afterwards,
      // with what execution actually did.
      await c.query(`DELETE FROM property.erasure_target WHERE request_id = $1 AND phase = 'preview'`, [id]);
      for (const e of built.entries) {
        await c.query(
          `INSERT INTO property.erasure_target (request_id, phase, seq, entity, label, action, columns, rows_affected, reason, rule_code)
           VALUES ($1,'preview',$2,$3,$4,$5,$6,$7,$8,$9)`,
          [id, e.seq, e.entity, e.label, e.action, e.columns || [], e.rows, e.reason, e.rule || null]);
      }
      await this.event(c, id, userId, 'assessed', {
        blockers: stillBlocked.map((b) => b.code),
        overrides: overrides.map((o) => o.code),
        rowsToChange: preview.rowsToChange,
      });
      return { ...preview, id, requestNumber: req.request_number, status: 'assessed', overrides, blockers: stillBlocked, canProceed: stillBlocked.length === 0 };
    });
  }

  private normaliseOverrides(raw: any): Array<{ code: string; reason: string }> {
    const list = Array.isArray(raw) ? raw : [];
    const out: Array<{ code: string; reason: string }> = [];
    for (const o of list) {
      const code = String(o?.code || '').trim();
      const reason = String(o?.reason || '').trim();
      const rule: ErasureRule | undefined = ERASURE_RULES.find((r) => r.code === code);
      if (!rule) throw new BadRequestException(`Unknown rule '${code}'`);
      if (!rule.overridable) {
        throw new BadRequestException(`${rule.title} cannot be set aside — ${rule.basis}`);
      }
      if (reason.length < 10) throw new BadRequestException(`Setting aside "${rule.title}" needs a written reason.`);
      out.push({ code, reason });
    }
    return out;
  }

  /** Approve or refuse. Both are recorded; a refusal needs a reason. */
  async decide(council: string, userId: string | null, id: string, dto: any) {
    const decision = dto?.decision;
    if (!['approve', 'refuse'].includes(decision)) throw new BadRequestException('Choose approve or refuse');
    const reason = String(dto?.reason || '').trim();
    if (decision === 'refuse' && reason.length < 10) {
      throw new BadRequestException('A refusal has to say why — the resident may complain to the Privacy Commissioner, and "no" is not an answer the council can defend.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const req = (await c.query(
        `SELECT id, status, findings, overrides FROM property.erasure_request WHERE id = $1`, [id])).rows[0];
      if (!req) throw new NotFoundException('Erasure request not found');
      if (req.status !== 'assessed') throw new BadRequestException('Assess the request before deciding it.');
      if (decision === 'approve') {
        const overrides = (req.overrides || []) as Array<{ code: string }>;
        const blocked = ((req.findings || []) as any[])
          .filter((f) => f.effect === 'block' && f.fired && !overrides.some((o) => o.code === f.code));
        if (blocked.length) {
          throw new BadRequestException(
            `This erasure is blocked: ${blocked.map((b) => b.title).join('; ')}. Clear or set aside each one first.`);
        }
      }
      await c.query(
        `UPDATE property.erasure_request
            SET status = $2, decision = $3, decision_reason = $4, decided_by = $5, decided_at = now()
          WHERE id = $1`,
        [id, decision === 'approve' ? 'approved' : 'refused', decision, reason || null, userId]);
      await this.event(c, id, userId, decision === 'approve' ? 'approved' : 'refused', { reason: reason || null });
      return { id, status: decision === 'approve' ? 'approved' : 'refused' };
    });
  }

  /** The resident changed their mind. Not a refusal — its own end state. */
  async withdraw(council: string, userId: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, userId, async (c) => {
      const req = (await c.query(`SELECT status FROM property.erasure_request WHERE id = $1`, [id])).rows[0];
      if (!req) throw new NotFoundException('Erasure request not found');
      if (['completed', 'executing'].includes(req.status)) throw new BadRequestException('This erasure has already run.');
      await c.query(`UPDATE property.erasure_request SET status = 'withdrawn' WHERE id = $1`, [id]);
      await this.event(c, id, userId, 'withdrawn', { note: dto?.note || null });
      return { id, status: 'withdrawn' };
    });
  }

  /**
   * Hand the approved erasure to the job queue.
   *
   * This is where segregation of duties is enforced, and where the last check
   * that the blockers are still clear happens — an assessment is a snapshot, and
   * a resident can raise a new service request or fall behind on their rates
   * between the decision and the button.
   *
   * It is also where the FINDINGS are brought up to date, for the same reason and
   * a sharper one. The certificate prints `findings` — it is where a retained
   * record is named for the resident and for the records officer who has to
   * action it — and it was being printed as it stood at ASSESSMENT. That was
   * survivable while findings changed slowly. It is not now: EDRMS_CUSTODY_RECORD
   * reports the EDRMS record numbers a records officer has to carry the request
   * into, and the drop-folder writer transfers custody continuously, on a
   * schedule, with nobody watching. A document whose custody passed between the
   * assessment and the button would be absent from the certificate altogether —
   * so the resident would be told the erasure reached every document the council
   * holds, and one of them would be sitting in the EDRMS with nobody told to go
   * and deal with it. The certificate outlives the request; it has to say what
   * was true when the erasure ran.
   */
  async execute(council: string, userId: string | null, id: string) {
    const enqueued = await this.tenant.withUser(council, userId, async (c) => {
      const req = (await c.query(
        `SELECT id, request_number, customer_id, status, decided_by, findings, overrides
           FROM property.erasure_request WHERE id = $1`, [id])).rows[0];
      if (!req) throw new NotFoundException('Erasure request not found');
      if (req.status !== 'approved') throw new BadRequestException('Only an approved request can be executed.');
      if (userId && req.decided_by && userId === req.decided_by) {
        throw new ForbiddenException(
          'The officer who approved an erasure cannot also carry it out. This is an irreversible destruction of council records — a second authorised officer has to run it.');
      }
      // Re-check the blocks against the database as it is NOW, not as it was
      // when the decision was taken.
      const built = await this.buildPlan(c, req.customer_id, this.tombstoneLabel(req.request_number), await this.identifiers(c, req.customer_id));
      const overrides = (req.overrides || []) as Array<{ code: string }>;
      const blocked = built.findings.filter((f) => f.effect === 'block' && f.fired && !overrides.some((o) => o.code === f.code));
      if (blocked.length) {
        throw new BadRequestException(
          `Something has changed since this was approved: ${blocked.map((b) => b.title).join('; ')}. Re-assess the request.`);
      }

      // What the refresh actually moved, worked out BEFORE the overwrite — the
      // assessed copy is about to stop existing and this is the only chance to
      // say what it said.
      const changes = findingChanges((req.findings || []) as StoredFinding[], built.findings);

      // `findings` is refreshed and NOTHING ELSE IS. `overrides` is the assessing
      // officer's own record of a blocking rule they consciously set aside, with
      // their written reason, and `preview` and `assessment_notes` are the
      // snapshot the decision was taken on — all three are evidence of what a
      // person decided and none of them is this code's to rewrite. Only the
      // machine-derived counts move.
      await c.query(
        `UPDATE property.erasure_request
            SET status = 'executing', executed_by = $2, findings = $3::jsonb
          WHERE id = $1`,
        [id, userId, JSON.stringify(built.findings)]);
      await this.event(c, id, userId, 'execution_started', { findingsRefreshed: true, findingsChanged: changes.length });
      // A separate event only where something MOVED, because that is the one a
      // person will look for: "the certificate does not match the assessment" has
      // to have an answer, with the rule, the number before and the number now.
      if (changes.length) await this.event(c, id, userId, 'findings_refreshed', { changes });
      return true;
    });
    if (!enqueued) return { id, status: 'approved' };
    // Enqueued after the transaction commits, so a worker can never pick the job
    // up before the row that says it is running is visible.
    const job = await this.jobs.enqueue(council, 'privacy.erase', { requestId: id },
      { maxAttempts: 3, priority: 10, userId });
    await this.tenant.query(council, `UPDATE property.erasure_request SET job_id = $2 WHERE id = $1`, [id, job.id]);
    return { id, status: 'executing', jobId: job.id };
  }

  // =========================================================================
  //  Execution
  // =========================================================================
  /**
   * Do it. One transaction; the job queue provides durability and retry.
   *
   * The order is not arbitrary:
   *
   *   1. read the identifiers (they are about to stop existing)
   *   2. build the plan — the SAME builder the preview used
   *   3. capture the row ids of everything that will be deleted, so the audit
   *      scrub can still find their history afterwards
   *   4. apply the plan: deletes, clears, tombstones, tokens, redactions
   *   5. sweep the free text that belongs to this person
   *   6. sweep the free text that does not — other people's records that mention
   *      them by name
   *   7. scrub the audit log LAST, so it also covers the audit rows written by
   *      steps 4 to 6, including the row recording the tombstoning itself
   *   8. verify: search for the identifiers again and count what is left
   *   9. write the evidence, and erase the request's own copy of the person
   */
  async runErasure(council: string, requestId: string) {
    if (!requestId) throw new Error('privacy.erase job with no requestId');
    const req = (await this.tenant.query<any>(council,
      `SELECT id, request_number, customer_id, status, executed_by, source
         FROM property.erasure_request WHERE id = $1`, [requestId]))[0];
    if (!req) throw new Error(`Erasure request ${requestId} not found`);
    if (req.status === 'completed') return { alreadyDone: true };

    const actor = req.executed_by || null;
    const filesToRemove: Array<{ storage: string; key: string }> = [];

    try {
      const result = await this.tenant.withUser(council, actor, async (c) => {
        // The audit sweep is a scan of the largest table in the database. The
        // pool's 30-second statement timeout is right for a web request and
        // wrong for this; a privacy erasure that times out half way is the one
        // outcome worse than a slow one. LOCAL, so it dies with the transaction.
        await c.query(`SET LOCAL statement_timeout = '15min'`);

        const tombstone = this.tombstoneLabel(req.request_number);
        // (1)
        const ids = await this.identifiers(c, req.customer_id);
        // (2)
        const built = await this.buildPlan(c, req.customer_id, tombstone, ids);
        if (built.unclassified.length) {
          throw new Error(`Erasure plan is incomplete: ${built.unclassified.map((u) => u.table + '.' + u.column).join(', ')}`);
        }
        if (built.unregistered.length) {
          throw new Error(`Personal data register is incomplete: ${built.unregistered.map((u) => u.entity).join(', ')}`);
        }
        if (built.missing.length) {
          throw new Error(`Erasure plan names columns that do not exist: ${built.missing.join(', ')}`);
        }

        const applied: Array<{ seq: number; entity: string; label: string; action: string;
                               columns: string[]; rows: number; reason: string; rule: string | null }> = [];
        // The audit scrub needs to know which rows existed, including the ones
        // about to be deleted.
        const touched = new Map<string, Set<string>>();
        const remember = (entity: string, rowIds: string[]) => {
          if (!touched.has(entity)) touched.set(entity, new Set());
          for (const r of rowIds) touched.get(entity)!.add(r);
        };

        // (3) + (4)
        for (const e of built.entries) {
          const rows = await this.applyEntry(c, e, req.customer_id, tombstone, req.id, ids, remember, filesToRemove);
          applied.push({ seq: e.seq, entity: e.entity, label: e.label, action: e.action,
                         columns: e.columns || [], rows, reason: e.reason, rule: e.rule || null });
        }

        // (6) the unscoped sweep
        let globalHits = 0;
        if (ids.regex) {
          for (const g of GLOBAL_SWEEP) {
            globalHits += await this.sweepColumns(c, g.entity, g.columns, null, ids.regex, built.typeOf);
          }
        }

        // (7) the audit log
        /* The one act besides sealing and retention that the append-only guard
           lets change an audit row (migration 0326). Only the before/after copies
           may move, and each row changed is stamped redacted_at, so the integrity
           check reports a redaction under an erasure rather than tampering. */
        await c.query(`SELECT set_config('app.audit_redaction', 'on', true)`);
        const auditStructural = await this.scrubAuditStructural(c, built.entries, touched);
        const auditSwept = ids.regex ? await this.scrubAuditText(c, ids.regex) : 0;
        await c.query(`SELECT set_config('app.audit_redaction', 'off', true)`);

        // (8) verification — the search that actually proves it
        const verification = ids.regex ? await this.finalSweep(c, ids.regex) : { scannedTables: 0, scannedColumns: 0, remaining: [] as any[] };

        return { applied, globalHits, auditStructural, auditSwept, verification, identifierCount: ids.values.length };
      });

      // Files come out of the store after the database transaction has
      // committed. A file delete cannot be rolled back, so doing it inside would
      // mean a failed transaction had already destroyed the file the surviving
      // row still points at. This way the worst case is an orphan file, which is
      // the direction the storage service already errs in.
      let filesRemoved = 0;
      for (const f of filesToRemove) {
        try { await this.storage.remove(f.storage as any, f.key); filesRemoved++; } catch { /* logged inside */ }
      }

      // (9) evidence, and the request's own copy of the person
      return await this.tenant.withUser(council, actor, async (c) => {
        await c.query(`DELETE FROM property.erasure_target WHERE request_id = $1 AND phase = 'result'`, [requestId]);
        for (const a of result.applied) {
          await c.query(
            `INSERT INTO property.erasure_target (request_id, phase, seq, entity, label, action, columns, rows_affected, reason, rule_code)
             VALUES ($1,'result',$2,$3,$4,$5,$6,$7,$8,$9)`,
            [requestId, a.seq, a.entity, a.label, a.action, a.columns, a.rows, a.reason, a.rule]);
        }
        const summary = {
          rowsChanged: result.applied.reduce((s, a) => s + (a.action === 'keep' ? 0 : a.rows), 0),
          rowsKept: result.applied.filter((a) => a.action === 'keep').reduce((s, a) => s + a.rows, 0),
          tablesChanged: new Set(result.applied.filter((a) => a.action !== 'keep' && a.rows > 0).map((a) => a.entity)).size,
          globalTextSweepRows: result.globalHits,
          auditRowsRedacted: result.auditStructural,
          auditRowsSwept: result.auditSwept,
          filesRemoved,
          identifiersSearched: result.identifierCount,
          verification: result.verification,
          build: APP_BUILD,
        };
        const certNumber = `EC-${req.request_number.replace(/^ER-/, '')}`;
        await c.query(
          `UPDATE property.erasure_request
              SET status = 'completed', executed_at = now(), result = $2::jsonb,
                  certificate_number = $3, certificate_at = now(),
                  -- The workflow's OWN copy of the person goes too. A privacy
                  -- process that permanently files the name and the identity
                  -- evidence of every resident who ever asked to be forgotten
                  -- has moved the problem, not solved it. What stays is the
                  -- decision: who verified, who assessed, who approved, who ran
                  -- it, when, and on what grounds it was allowed.
                  requester_name = NULL, requester_contact = NULL,
                  identity_evidence = NULL, grounds = NULL, error = NULL
            WHERE id = $1`,
          [requestId, JSON.stringify(summary), certNumber]);
        await this.event(c, requestId, actor, 'completed', {
          rowsChanged: summary.rowsChanged, tablesChanged: summary.tablesChanged,
          remaining: result.verification.remaining.length,
        });
        await this.event(c, requestId, null, 'request_record_de_identified', {
          note: 'The requester name, contact details, identity evidence and grounds recorded on this request have been erased.',
        });
        return summary;
      });
    } catch (e: any) {
      await this.tenant.query(council,
        `UPDATE property.erasure_request SET status = 'failed', error = $2 WHERE id = $1`,
        [requestId, String(e?.message || e).slice(0, 2000)]);
      await this.tenant.withUser(council, actor, async (c) =>
        this.event(c, requestId, actor, 'failed', { error: String(e?.message || e).slice(0, 500) }));
      this.log.error(`Erasure ${requestId} failed: ${e?.message || e}`);
      throw e;
    }
  }

  /** Apply one plan entry. Returns the number of rows it changed. */
  private async applyEntry(
    c: PoolClient, e: PlanEntry & { rows: number; seq: number }, customerId: string,
    tombstone: string, requestId: string, ids: Identifiers,
    remember: (entity: string, rowIds: string[]) => void,
    files: Array<{ storage: string; key: string }>,
  ): Promise<number> {
    if (e.action === 'keep') return e.rows;

    /* Remember the row identities BEFORE anything changes, so the audit scrub
     * can still find the history of rows this step is about to delete.
     *
     * ---- WHY THERE IS A SAVEPOINT HERE, AND WHY THE CATCH WAS NOT ENOUGH ---
     * Not every table in the plan has an `id` column: a 1:1 extension row is
     * keyed by the thing it extends (property.parking_permit is keyed by
     * permit_id), and so is a composite-key join table. The intention here has
     * always been "ask, and if the table has no id, carry on" — the comment said
     * so — but a bare try/catch cannot deliver it, because in PostgreSQL a
     * statement that errors ABORTS THE WHOLE TRANSACTION. Catching the
     * JavaScript error leaves the connection in a state where every later
     * statement fails with "current transaction is aborted", which is exactly
     * what happened the first time a plan entry named a table with no id: the
     * erasure stopped at that entry, reported an aborted transaction, and
     * applied NOTHING, with the real cause swallowed by this catch.
     *
     * A SAVEPOINT is the only thing that makes the catch mean what it says. The
     * probe runs inside one; on failure the savepoint is rolled back and the
     * surrounding transaction is untouched, so the erasure continues and such a
     * table is covered by the text sweep as the comment always promised.
     *
     * The savepoint is released on success so a hundred-entry plan does not
     * accumulate a hundred live savepoints on one connection. */
    await c.query('SAVEPOINT erasure_id_probe');
    try {
      const r = await c.query(`SELECT id::text AS id FROM ${e.entity} WHERE ${e.where}`, [customerId]);
      remember(e.entity, r.rows.map((x: any) => x.id));
      await c.query('RELEASE SAVEPOINT erasure_id_probe');
    } catch {
      /* A table with no `id` column: the text sweep still covers it. */
      await c.query('ROLLBACK TO SAVEPOINT erasure_id_probe');
      await c.query('RELEASE SAVEPOINT erasure_id_probe');
    }

    // Which stored FILES this step destroys, read BEFORE the rows change — after
    // a delete there is nothing left pointing at them, and after a clear the
    // pointer column has been reset. Collected for `clear` as well as `delete`
    // because the venue certificate of currency is destroyed by a clear: the
    // booking survives, the hirer's insurance PDF does not, and since 0212 those
    // bytes may be on a file share rather than in the row. The files themselves
    // are removed after the transaction commits — see the caller.
    if ((e.action === 'delete' || e.action === 'clear') && e.files) {
      const f = await c.query(
        `SELECT ${e.files.storageCol} AS s, ${e.files.keyCol} AS k FROM ${e.entity} WHERE ${e.where}`, [customerId]);
      for (const row of f.rows) if (row.k) files.push({ storage: row.s, key: row.k });
    }

    if (e.action === 'delete') {
      const r = await c.query(`DELETE FROM ${e.entity} WHERE ${e.where}`, [customerId]);
      return r.rowCount || 0;
    }

    if (e.action === 'sweep') {
      if (!ids.regex) return 0;
      // Scoped sweep: this person's own rows.
      const types = new Map<string, string>();
      const cols = (await c.query(
        `SELECT column_name AS c, data_type AS dt FROM information_schema.columns
          WHERE table_schema || '.' || table_name = $1`, [e.entity])).rows;
      for (const x of cols) types.set(`${e.entity}.${x.c}`, x.dt);
      return this.sweepColumns(c, e.entity, e.columns || [], { where: e.where, param: customerId }, ids.regex, types);
    }

    // clear / tombstone / token / redact — all an UPDATE with a SET clause.
    const set = (e.set || (e.columns || []).map((col) => `${col} = NULL`).join(', '))
      .replace(/TOMBSTONE/g, this.lit(tombstone))
      .replace(/NOTICE_LIT/g, this.lit(NOTICE))
      .replace(/REQUEST_ID/g, this.lit(requestId) + '::uuid');
    if (!set.trim()) return 0;
    const r = await c.query(`UPDATE ${e.entity} SET ${set} WHERE ${e.where}`, [customerId]);
    return r.rowCount || 0;
  }

  /**
   * Cut the person's identifiers out of free text, leaving the text.
   *
   * This is the difference between a council that can still say what it did
   * about a pothole and one whose service-request history is a column of blanks.
   */
  private async sweepColumns(
    c: PoolClient, entity: string, columns: string[],
    scope: { where: string; param: string } | null, regex: string,
    types: Map<string, string>,
  ): Promise<number> {
    // ONE statement per entry, rewriting every column at once, so the number it
    // returns is a count of ROWS CHANGED — the same thing the preview counted.
    // Column by column it would return a count of column-updates instead, and a
    // row whose name appears in three fields would be reported as three; the
    // preview and the result would then disagree for no reason anyone reading
    // them could work out.
    const cols = columns.filter((col) => types.has(`${entity}.${col}`));
    if (!cols.length) return 0;
    const params: any[] = scope ? [scope.param, regex, SWEEP_MARK] : [regex, SWEEP_MARK];
    const p = (n: number) => `$${(scope ? 1 : 0) + n}`;
    const sets = cols.map((col) => {
      const dt = types.get(`${entity}.${col}`);
      const isJson = dt === 'jsonb' || dt === 'json';
      const repl = `regexp_replace(${col}::text, ${p(1)}, ${p(2)}, 'gi')${isJson ? '::jsonb' : ''}`;
      // NULL in, NULL out: regexp_replace(NULL) is NULL, which would fail on a
      // NOT NULL column and silently blank a nullable one.
      return `${col} = CASE WHEN ${col} IS NULL THEN NULL ELSE ${repl} END`;
    });
    const match = cols.map((col) => `COALESCE(${col}::text,'') ~* ${p(1)}`).join(' OR ');
    const where = [scope ? `(${scope.where})` : null, `(${match})`].filter(Boolean).join(' AND ');
    try {
      const r = await c.query(`UPDATE ${entity} SET ${sets.join(', ')} WHERE ${where}`, params);
      return r.rowCount || 0;
    } catch (err: any) {
      // A trigger that makes a table append-only (the range ball ledger has one)
      // will refuse the update. That is the table telling us it is an immutable
      // financial ledger; it is reported, not forced.
      if (err?.code === '23514' || /immutable|append.?only|read.?only|cannot be (changed|modified)/i.test(err?.message || '')) {
        this.log.warn(`Sweep skipped ${entity} (${cols.join(', ')}): ${err.message}`);
        return 0;
      }
      throw err;
    }
  }

  /**
   * The audit log, part one: STRUCTURAL.
   *
   * audit.audit_log holds a full jsonb copy of every audited row change — old
   * and new. That makes it the single most common way an erasure is got wrong:
   * every table above can be scrubbed perfectly and the resident's name is still
   * sitting in `old_data` under `first_name`, alongside a complete copy of the
   * row as it was the day before.
   *
   * It is not deleted. The audit log is the council's accountability record and
   * destroying it to satisfy a privacy request would trade one obligation for
   * another. Instead, for every row of every table the plan touched, the
   * personal COLUMNS inside the jsonb are replaced by the notice and everything
   * else is left exactly as it was — so the history still shows that a change
   * happened, when, by whom, and which columns moved, with the values gone.
   *
   * This runs LAST, so it also covers the audit rows written by the erasure
   * itself — including the one recording the customer row being tombstoned,
   * whose `old_data` is a complete copy of the person.
   */
  private async scrubAuditStructural(
    c: PoolClient, entries: Array<PlanEntry & { seq: number }>, touched: Map<string, Set<string>>,
  ): Promise<number> {
    let n = 0;
    // One pass per (table, column-set), keyed by the record ids we captured —
    // which is an index lookup on idx_audit_record, not a scan.
    const byEntity = new Map<string, Set<string>>();
    for (const e of entries) {
      if (e.action === 'keep' || !(e.columns || []).length) continue;
      if (!byEntity.has(e.entity)) byEntity.set(e.entity, new Set());
      for (const col of e.columns!) byEntity.get(e.entity)!.add(col);
    }
    for (const [entity, cols] of byEntity) {
      const ids = [...(touched.get(entity) || [])];
      if (!ids.length) continue;
      const [schema, table] = entity.split('.');
      const r = await c.query(
        `UPDATE audit.audit_log a
            SET old_data = CASE WHEN a.old_data IS NULL THEN NULL ELSE
                  COALESCE((SELECT jsonb_object_agg(k, CASE WHEN k = ANY($3) THEN to_jsonb($4::text) ELSE v END)
                              FROM jsonb_each(a.old_data) AS e(k, v)), a.old_data) END,
                new_data = CASE WHEN a.new_data IS NULL THEN NULL ELSE
                  COALESCE((SELECT jsonb_object_agg(k, CASE WHEN k = ANY($3) THEN to_jsonb($4::text) ELSE v END)
                              FROM jsonb_each(a.new_data) AS e(k, v)), a.new_data) END
          WHERE a.entity_schema = $1 AND a.entity_table = $2 AND a.record_id = ANY($5)`,
        [schema, table, [...cols], NOTICE, ids]);
      n += r.rowCount || 0;
    }
    return n;
  }

  /**
   * The audit log, part two: the TEXT SWEEP.
   *
   * The structural pass handles the columns the plan knows about, on the rows it
   * knows about. It cannot handle a name that is inside a free-text value, or an
   * audit row belonging to somebody else's record that happens to quote this
   * person. Two statements, matching on the identifiers, replacing them in place
   * inside the jsonb.
   *
   * These are the two expensive statements in the whole operation — a regular
   * expression over the largest table in the database. That is why an erasure is
   * background work, and why the statement timeout is lifted for it.
   */
  private async scrubAuditText(c: PoolClient, regex: string): Promise<number> {
    let n = 0;
    for (const col of ['old_data', 'new_data']) {
      const r = await c.query(
        `UPDATE audit.audit_log
            SET ${col} = regexp_replace(${col}::text, $1, $2, 'gi')::jsonb
          WHERE ${col} IS NOT NULL AND ${col}::text ~* $1`,
        [regex, SWEEP_MARK]);
      n += r.rowCount || 0;
    }
    return n;
  }

  /**
   * The final sweep: search the WHOLE database for the identifiers again.
   *
   * Everything above is a claim. This is the test of it, and it is run inside
   * the erasure rather than afterwards for one unavoidable reason: afterwards,
   * the identifiers no longer exist, so nobody — including this code — can ever
   * search for them again. If it is not checked here it cannot be checked.
   *
   * Every text, citext, varchar and jsonb column in the business schemas is
   * scanned, one query per table with the columns OR'd together. Tables the
   * council is REQUIRED to keep the name in (the planning register, certificates
   * within the limitation period, WHS records) are reported separately rather
   * than counted as failures — a certificate that says "nothing remains" when
   * the council has just explained that the DA register does would be false.
   */
  private async finalSweep(c: PoolClient, regex: string) {
    const cols = (await c.query(
      `SELECT c.table_schema || '.' || c.table_name AS t, c.column_name AS col, c.data_type AS dt
         FROM information_schema.columns c
         JOIN information_schema.tables tb
           ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
        WHERE c.table_schema = ANY($1::text[])
        ORDER BY 1, c.ordinal_position`, [SWEEP_SCHEMAS])).rows as Array<{ t: string; col: string; dt: string }>;

    const byTable = new Map<string, string[]>();
    for (const r of cols) {
      if (!TEXTY.has(r.dt)) continue;
      if (!byTable.has(r.t)) byTable.set(r.t, []);
      byTable.get(r.t)!.push(r.col);
    }
    const exempt = new Set(SWEEP_EXEMPT.map((s) => s.entity));
    const remaining: Array<{ entity: string; rows: number; exempt: boolean; why?: string }> = [];
    let scannedTables = 0, scannedColumns = 0;
    for (const [t, list] of byTable) {
      scannedTables++; scannedColumns += list.length;
      const test = list.map((col) => `COALESCE(${col}::text,'') ~* $1`).join(' OR ');
      const r = await c.query(`SELECT count(*)::int AS n FROM ${t} WHERE ${test}`, [regex]);
      const n = Number(r.rows[0]?.n || 0);
      if (n > 0) {
        const ex = exempt.has(t);
        remaining.push({ entity: t, rows: n, exempt: ex, why: ex ? SWEEP_EXEMPT.find((s) => s.entity === t)?.why : undefined });
      }
    }
    return { scannedTables, scannedColumns, remaining };
  }

  // =========================================================================
  //  Evidence
  // =========================================================================
  /**
   * The certificate.
   *
   * WHAT IS NOT ON IT is the interesting half. It carries no name, no email, no
   * phone number and no address — because a certificate is filed, emailed and
   * photocopied, and one carrying "we have erased all information about Gloria
   * Jean of 9 Poplar Avenue" would re-create, in a document that outlives the
   * database, precisely the record it is certifying the destruction of.
   *
   * The resident is identified by the request number they were given when they
   * asked, and by the council's own customer reference. The council pairs it
   * with its own correspondence; nobody who finds the certificate on its own
   * learns anything.
   */
  async certificate(council: string, id: string) {
    const r = await this.getOne(council, id);
    if (r.status !== 'completed') throw new BadRequestException('This erasure has not been carried out, so there is nothing to certify.');
    const council_ = (await this.tenant.query<any>(council, `SELECT name, code FROM platform.council LIMIT 1`))[0];
    const result: any = r.result || {};
    const targets = (r.targets as any[]).filter((t) => t.phase === 'result');
    const findings = (r.findings as any[]) || [];

    return {
      certificateNumber: r.certificateNumber,
      issuedAt: r.certificateAt,
      council: council_?.name || council,
      statute: 'Privacy and Personal Information Protection Act 1998 (NSW), Information Protection Principle 5 (s.12(c))',
      request: {
        reference: r.requestNumber,
        source: r.source === 'retention' ? 'Council-initiated (no longer required)' : 'Requested by the individual',
        receivedAt: (r.events as any[]).find((e) => e.event === 'received')?.at ?? null,
      },
      // The subject, without identifying them: the council's own reference and
      // the marker now standing in for their name.
      subject: {
        councilReference: r.customerNumber,
        recordNowReads: this.tombstoneLabel(r.requestNumber),
        note: 'This certificate deliberately contains no name, address, email address or telephone number. It identifies the record by the council\'s reference and the request number given to the applicant.',
      },
      people: {
        identityVerifiedBy: r.verifiedBy ?? null, verifiedAt: r.verifiedAt,
        verificationMethod: r.verificationMethod ?? null,
        assessedBy: r.assessedBy ?? null, assessedAt: r.assessedAt,
        approvedBy: r.decidedBy ?? null, approvedAt: r.decidedAt,
        carriedOutBy: r.executedBy ?? null, carriedOutAt: r.executedAt,
        segregationOfDuties: 'The officer who approved this erasure did not carry it out.',
      },
      erased: targets.filter((t) => t.action !== 'keep' && t.rows > 0)
        .map((t) => ({ record: t.label, action: t.action, columns: t.columns, rows: t.rows, reason: t.reason })),
      retained: targets.filter((t) => t.action === 'keep')
        .map((t) => ({ record: t.label, rows: t.rows, reason: t.reason, rule: t.rule }))
        .concat(findings.filter((f) => f.effect === 'retain' && f.fired)
          .map((f) => ({ record: f.title, rows: f.count, reason: `${f.basis} ${f.detail}`, rule: f.code }))),
      overridesApplied: (r.overrides as any[]) || [],
      totals: {
        rowsChanged: result.rowsChanged ?? 0,
        tablesChanged: result.tablesChanged ?? 0,
        rowsRetained: result.rowsKept ?? 0,
        auditRecordsRedacted: (result.auditRowsRedacted ?? 0) + (result.auditRowsSwept ?? 0),
        filesDestroyed: result.filesRemoved ?? 0,
      },
      verification: {
        identifiersSearched: result.identifiersSearched ?? 0,
        tablesScanned: result.verification?.scannedTables ?? 0,
        columnsScanned: result.verification?.scannedColumns ?? 0,
        occurrencesRemaining: (result.verification?.remaining || []).filter((x: any) => !x.exempt),
        occurrencesRemainingInRetainedRecords: (result.verification?.remaining || []).filter((x: any) => x.exempt),
        statement: 'After the erasure, every text and JSON column in the business schemas was searched again for the identifiers that had just been destroyed. This is done during the erasure because afterwards the identifiers no longer exist and the search can never be repeated.',
      },
      limits: [
        'This certifies the contents of this system only. Backups taken before this date still contain the information until they age out under the council\'s backup retention.',
        'Information already exported, printed, or sent to another agency or supplier is outside this system and outside this certificate.',
        'The search is for the identifiers the council held. A nickname, a maiden name or a misspelling that was never recorded here cannot be searched for.',
        'The erasure is irreversible. The replaced values were overwritten in place; no copy was retained by this process, and nothing in it can be recomputed from what remains.',
      ],
      systemBuild: result.build || APP_BUILD,
    };
  }

  // =========================================================================
  //  Legal hold
  // =========================================================================
  /**
   * Record or lift a legal hold. It sits on the CUSTOMER, not on a request,
   * because the council learns about a subpoena long before anybody asks to be
   * erased, and the hold has to be there waiting when they do.
   */
  async setLegalHold(council: string, userId: string | null, customerId: string, dto: any) {
    const until = dto?.until ? String(dto.until) : null;
    const reason = String(dto?.reason || '').trim();
    if (until && reason.length < 5) throw new BadRequestException('Record what the hold is for.');
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `UPDATE property.customer SET legal_hold_until = $2::date, legal_hold_reason = $3, updated_by = $4
          WHERE id = $1 RETURNING id`, [customerId, until, until ? reason : null, userId]);
      if (!r.rowCount) throw new NotFoundException('Customer not found');
      return { id: customerId, legalHoldUntil: until, legalHoldReason: until ? reason : null };
    });
  }

  // =========================================================================
  //  Retention-driven erasure
  // =========================================================================
  /**
   * "We no longer need this" — the path the Act actually requires, as opposed to
   * the one a resident triggers.
   *
   * It is the SAME machinery: a candidate becomes an erasure_request with
   * source='retention', is assessed against the same rules, decided by the same
   * two people and executed by the same code, so a retention disposal is
   * evidenced exactly as well as a resident request.
   *
   * WHAT A COUNCIL STILL HAS TO DECIDE, and no software can decide for it:
   *
   *   • The retention PERIOD, per class of record, from its own disposal
   *     authority (FA450 for NSW local government). "No activity for seven years"
   *     is the parameter below; it is not a legal answer, it is a placeholder
   *     for one.
   *   • What counts as ACTIVITY. Owning land is obvious. Is an unclaimed
   *     credit? A closed service request from 2019? A subscription to a
   *     newsletter nobody sends?
   *   • WHO AUTHORISES a bulk disposal. Under the State Records Act this is a
   *     disposal decision, not a privacy one, and it usually needs the records
   *     manager and a delegation from the General Manager.
   *   • Whether the disposal has to be entered in the council's own DISPOSAL
   *     REGISTER as well as here.
   *   • Whether residents are told BEFORE their record is disposed of.
   *
   * So this returns candidates and refuses to act on them by itself. A council
   * that wants it automated can schedule the same endpoints; nothing here will
   * quietly decide a disposal policy on its behalf.
   */
  async retentionCandidates(council: string, opts: { years?: number; limit?: number } = {}) {
    const years = Math.max(1, Math.min(30, Number(opts.years) || 7));
    const limit = Math.max(1, Math.min(500, Number(opts.limit) || 100));
    const rows = await this.tenant.query<any>(council,
      `SELECT c.id, c.customer_number AS "customerNumber", c.full_name AS "name",
              c.created_at AS "createdAt", c.updated_at AS "updatedAt",
              (SELECT max(greatest(sr.created_at, sr.updated_at)) FROM property.service_request sr WHERE sr.customer_id = c.id) AS "lastRequest",
              (SELECT count(*) FROM property.property_role pr WHERE pr.customer_id = c.id AND pr.is_current) AS "currentLinks",
              (SELECT COALESCE(sum(ra.balance),0) FROM property.rate_assessment ra WHERE ra.ratepayer_customer_id = c.id AND ra.status='active') AS "ratesBalance",
              (SELECT COALESCE(sum(d.balance),0) FROM property.ar_debtor d WHERE d.customer_id = c.id) AS "arBalance"
         FROM property.customer c
        WHERE c.erased_at IS NULL
          AND c.kind = 'person'
          AND (c.legal_hold_until IS NULL OR c.legal_hold_until < current_date)
          AND c.updated_at < now() - ($1 || ' years')::interval
          AND NOT EXISTS (SELECT 1 FROM property.property_role pr WHERE pr.customer_id = c.id AND pr.is_current)
          AND NOT EXISTS (SELECT 1 FROM property.rate_assessment ra WHERE ra.ratepayer_customer_id = c.id AND ra.status='active' AND ra.balance > 0)
          AND NOT EXISTS (SELECT 1 FROM property.ar_debtor d WHERE d.customer_id = c.id AND d.balance > 0)
          AND NOT EXISTS (SELECT 1 FROM property.service_request sr WHERE sr.customer_id = c.id AND sr.finalised_date IS NULL AND sr.deleted_at IS NULL)
        ORDER BY c.updated_at
        LIMIT ${limit}`, [String(years)]);
    return {
      years, count: rows.length, candidates: rows,
      councilMustDecide: [
        'The retention period for each class of record, from the council\'s own disposal authority (FA450). The period used here is a parameter, not a legal answer.',
        'What counts as activity on a record.',
        'Who holds the delegation to authorise a disposal under the State Records Act 1998, and whether that is the same person who may approve a privacy erasure.',
        'Whether the disposal must also be entered in the council\'s disposal register.',
        'Whether residents are notified before a record is disposed of.',
      ],
      note: 'Candidates only. Each one still becomes an erasure request, is assessed against the same named rules, is decided by one officer and carried out by another, and produces its own certificate.',
    };
  }
}

/** A finding as it was stored on the request at assessment. Only the fields the
 *  comparison below reads: the rest of the shape belongs to runRules(). */
type StoredFinding = { code: string; title?: string; count?: number; fired?: boolean; detail?: string };

/**
 * WHAT MOVED BETWEEN THE ASSESSMENT AND THE BUTTON.
 *
 * Recorded on the request's own event trail so that "the certificate does not
 * match the assessment" is a question with an answer on the record, rather than
 * a discrepancy a privacy officer finds years later and cannot explain. The
 * comparison is on `fired` and `count` only — `detail` is the sentence rendered
 * from the count, so a rule whose wording changed with a code release would
 * otherwise report itself as a change in the council's circumstances, which is
 * exactly the false alarm that teaches people to ignore the trail.
 */
function findingChanges(before: StoredFinding[], after: StoredFinding[]):
  Array<{ code: string; title: string; wasFired: boolean; nowFired: boolean; wasCount: number; nowCount: number }> {
  const was = new Map(before.map((f) => [f.code, f]));
  const out: Array<{ code: string; title: string; wasFired: boolean; nowFired: boolean; wasCount: number; nowCount: number }> = [];
  for (const now of after) {
    const then = was.get(now.code);
    const wasFired = !!then?.fired;
    const wasCount = Number(then?.count ?? 0);
    const nowFired = !!now.fired;
    const nowCount = Number(now.count ?? 0);
    // A rule the assessment never ran at all (a rule added since) counts as a
    // change: it has no `then`, and reporting it as unchanged would hide the one
    // case where the certificate gained a whole finding.
    if (!then || wasFired !== nowFired || wasCount !== nowCount) {
      out.push({ code: now.code, title: String(now.title ?? now.code), wasFired, nowFired, wasCount, nowCount });
    }
  }
  return out;
}

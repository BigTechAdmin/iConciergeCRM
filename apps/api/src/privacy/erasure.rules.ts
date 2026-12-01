/* =============================================================================
 * erasure.rules.ts — the named rules that decide whether an erasure may run,
 * and what has to survive it.
 *
 * WHY THESE ARE NAMED RULES AND NOT AN `if` IN THE SERVICE
 *
 * A council cannot erase its way out of a legal obligation, and it must not
 * refuse a valid request out of vagueness either. Both failures look the same
 * from the outside: "no". The difference is whether the council can say WHICH
 * obligation, under WHICH Act, affecting HOW MANY records — and whether the
 * resident can read that answer and check it.
 *
 * So every reason an erasure is blocked or narrowed is a rule with a CODE, a
 * TITLE, a STATUTORY BASIS and a COUNT. The staff screen shows them; the
 * decision quotes them; the certificate lists what survived and why. Nothing
 * refuses silently.
 *
 * WHY THE RULES ARE CODE AND NOT A CONFIGURATION TABLE
 *
 * A rule in a table is a rule a council can switch off. "Do not erase somebody
 * who still owes rates" is not a preference. The rules that CAN legitimately be
 * set aside are marked `overridable`, and setting one aside requires the
 * privacy.assess permission and a written reason that is stored on the request
 * and printed on the certificate.
 *
 * THREE EFFECTS
 *
 *   block   the erasure cannot run at all while this is true
 *   retain  the erasure runs, but this category of record keeps its identifying
 *           content, and the resident is told so — whether because the council is
 *           required to keep it, or because it is held in a system this one
 *           cannot reach and the request has to be carried across by hand
 *   review  the erasure runs; a human has to look at something first, because
 *           the system found a possible mention it cannot resolve by itself
 *
 * The statutory references are the ones a NSW council works to. They are
 * starting points a records manager confirms against the council's own
 * disposal authority — not legal advice, and the screen says so.
 * ========================================================================== */

/* The two rules at the foot of the BLOCKS section come from the disposal
 * schedule. The SQL lives with the disposal code because it is built from the
 * SAME candidate query the due list and the disposal run use — a second opinion
 * here about what is held or what is due is exactly how a record gets destroyed
 * by one path while another says it is safe. See
 * apps/api/src/disposal/run/erasure-conflict.sql.ts for the reasoning. */
import {
  EDRMS_CUSTODY_COUNT_SQL, HOLD_CONFLICT_COUNT_SQL, RETENTION_CONFLICT_COUNT_SQL,
} from '../disposal/run/erasure-conflict.sql';

export type RuleEffect = 'block' | 'retain' | 'review';

export interface ErasureRule {
  code: string;
  title: string;
  effect: RuleEffect;
  /** Can an authorised officer set this aside with a written reason? */
  overridable: boolean;
  /** The obligation, in one sentence a person can read. */
  basis: string;
  /**
   * SQL returning a single integer column `n`, with $1 = the customer id.
   *
   * A rule whose finding has to NAME the records it counted returns a second
   * column `refs` as well — one readable string of references. A count that a
   * person cannot act on is a number that worries them and tells them nothing,
   * and the references have to travel with the count because the finding is what
   * reaches the certificate; there is no second query later to go and get them.
   */
  sql?: string;
  /**
   * What the count means, rendered with the number. `refs` is whatever that
   * rule's own SQL put in its `refs` column, and is empty for the rules that
   * name nothing.
   */
  explain: (n: number, refs: string) => string;
  /** What the officer can DO about it (blocks only). */
  remedy?: string;
}

export const ERASURE_RULES: ErasureRule[] = [
  // ===========================================================================
  // BLOCKS — a legal obligation the council cannot erase its way out of
  // ===========================================================================
  {
    code: 'LEGAL_HOLD',
    title: 'A legal hold is recorded against this record',
    effect: 'block',
    overridable: false,
    basis: 'A court order, subpoena, GIPA access application or investigation by the Ombudsman or ICAC. Destroying records that are the subject of a legal process is a separate offence, and no privacy right cures it.',
    sql: `SELECT count(*)::int AS n FROM property.customer
           WHERE id = $1 AND legal_hold_until IS NOT NULL AND legal_hold_until >= current_date`,
    explain: (n) => n ? 'A legal hold is in force on this record.' : 'No legal hold is recorded.',
    remedy: 'The erasure can only proceed after the hold lapses or is lifted by the officer who recorded it. Record the request as received and revisit it then — do not refuse it.',
  },
  {
    code: 'RATES_BALANCE_OUTSTANDING',
    title: 'Rates are still owing',
    effect: 'block',
    overridable: false,
    basis: 'Local Government Act 1993 s.602 — the council must keep a rate record naming the person rateable for the land, and an unpaid balance is a debt recoverable in court under s.712.',
    sql: `SELECT count(*)::int AS n FROM property.rate_assessment
           WHERE ratepayer_customer_id = $1 AND status = 'active' AND balance > 0`,
    explain: (n) => n === 1 ? '1 assessment still has a balance owing.' : `${n} assessments still have a balance owing.`,
    remedy: 'The balance has to be paid, written off or transferred to another ratepayer before the person can be erased.',
  },
  {
    code: 'SUNDRY_DEBT_OUTSTANDING',
    title: 'A sundry debtor account is still in debit',
    effect: 'block',
    overridable: false,
    basis: 'The council cannot pursue a debt it has removed the debtor from, and writing the debt off instead is a financial decision with its own delegation.',
    sql: `SELECT count(*)::int AS n FROM property.ar_debtor WHERE customer_id = $1 AND balance > 0`,
    explain: (n) => `${n} debtor account${n === 1 ? '' : 's'} with a balance owing.`,
    remedy: 'Settle or write off the account first — a write-off is a finance decision, not a privacy one.',
  },
  {
    code: 'DEBT_RECOVERY_ACTIVE',
    title: 'A debt-recovery matter is live',
    effect: 'block',
    overridable: false,
    basis: 'Local Government Act 1993 s.712 and the council\'s own hardship and recovery policy. A live arrangement or a recovery step taken in the last twelve months is an ongoing legal process.',
    sql: `SELECT (
            (SELECT count(*) FROM property.payment_arrangement pa
               JOIN property.rate_assessment ra ON ra.id = pa.assessment_id
              WHERE ra.ratepayer_customer_id = $1 AND pa.status = 'active')
          + (SELECT count(*) FROM property.recovery_action rc
               JOIN property.rate_assessment ra ON ra.id = rc.assessment_id
              WHERE ra.ratepayer_customer_id = $1
                AND rc.action_date > current_date - interval '12 months')
          )::int AS n`,
    explain: (n) => `${n} live arrangement${n === 1 ? '' : 's'} or recent recovery action.`,
    remedy: 'Close the recovery matter first. If it has concluded, record the outcome so the twelve-month window can run.',
  },
  {
    code: 'PROPERTY_OWNERSHIP_CURRENT',
    title: 'The person still owns or is rateable for land in this area',
    effect: 'block',
    overridable: false,
    basis: 'Local Government Act 1993 s.602. While a person is the rateable person for land, the council is required to hold a rate record naming them. Erasing them would put the council in breach of a different Act than the one being complied with.',
    sql: `SELECT count(*)::int AS n FROM property.property_role
           WHERE customer_id = $1 AND is_current AND role IN ('owner','ratepayer')`,
    explain: (n) => `${n} current ownership or ratepayer link${n === 1 ? '' : 's'}.`,
    remedy: 'This is not refusable and it is not permanent: it lapses when the person ceases to be the rateable person (they sell, or the link is ended). Tell the resident that plainly, with the reason.',
  },
  {
    code: 'REGISTERED_PROPRIETOR',
    title: 'The person is a registered proprietor of a land title',
    effect: 'block',
    overridable: false,
    basis: 'The land titles register records who holds each title. A register that no longer named the holder of a title could not say who owns the land, and only a registered dealing (a transfer, a transmission) changes the holder.',
    sql: `SELECT count(*)::int AS n FROM property.land_title_proprietor WHERE customer_id = $1 AND ended_dealing_id IS NULL`,
    explain: (n) => `${n} title${n === 1 ? '' : 's'} currently held.`,
    remedy: 'This lapses when a registered dealing ends the holding (the person transfers the land, or a transmission on death is registered). Tell the person that plainly, with the reason.',
  },
  {
    code: 'WORKERS_COMP_CLAIM',
    title: 'The person has an open workers compensation claim',
    effect: 'block',
    overridable: false,
    basis: 'An open claim is being decided or paid for the worker. Erasing the worker would leave the scheme unable to decide the claim, pay it, or say whom it paid.',
    sql: `SELECT count(*)::int AS n FROM property.wc_claim WHERE worker_customer_id = $1 AND status IN ('lodged','accepted')`,
    explain: (n) => `${n} open workers compensation claim${n === 1 ? '' : 's'}.`,
    remedy: 'This lapses when the claim is declined or closed. Tell the person that plainly, with the reason.',
  },
  {
    code: 'REGISTERED_BUSINESS_NAME',
    title: 'The person holds a registered business name',
    effect: 'block',
    overridable: false,
    basis: 'The business name register says who trades under each name. A register entry with no holder could not answer who is behind a business, which is what the register is for.',
    sql: `SELECT count(*)::int AS n FROM property.biz_name_holder h JOIN property.biz_name b ON b.id = h.biz_name_id WHERE h.customer_id = $1 AND h.to_date IS NULL AND b.status IN ('pending','registered')`,
    explain: (n) => `${n} business name${n === 1 ? '' : 's'} held.`,
    remedy: 'This lapses when the name is cancelled, lapses, or passes to another holder. Tell the person that plainly, with the reason.',
  },
  {
    code: 'LIQUOR_LICENCE_IN_FORCE',
    title: 'The person holds, or manages, a liquor licence in force',
    effect: 'block',
    overridable: false,
    basis: 'A liquor licence is an authority granted to a named licensee, with a named approved manager, and enforced against them (conditions, inspections, suspension) while it runs.',
    sql: `SELECT ((SELECT count(*) FROM property.liq_licence WHERE customer_id = $1 AND status IN ('current','suspended')) + (SELECT count(*) FROM property.liq_nominee n JOIN property.liq_licence l ON l.id = n.licence_id WHERE n.customer_id = $1 AND n.to_date IS NULL AND l.status IN ('current','suspended')))::int AS n`,
    explain: (n) => `${n} liquor licence${n === 1 ? '' : 's'} held or managed.`,
    remedy: 'This lapses when the licence expires, is cancelled or surrendered, or another nominee is approved. Tell the person that plainly, with the reason.',
  },
  {
    code: 'DRIVER_LICENCE_IN_FORCE',
    title: 'The person holds a driver licence in force',
    effect: 'block',
    overridable: false,
    basis: 'A driver licence is an authority granted to a named person and enforced against them (demerit points, suspensions) while it runs. An anonymous licence cannot be enforced or relied on at a roadside check.',
    sql: `SELECT count(*)::int AS n FROM property.dl_licence WHERE customer_id = $1 AND status IN ('current','suspended','disqualified')`,
    explain: (n) => `${n} driver licence${n === 1 ? '' : 's'} in force.`,
    remedy: 'This lapses when the licence expires, is cancelled or is surrendered. Tell the person that plainly, with the reason.',
  },
  {
    code: 'PERMIT_IN_FORCE',
    title: 'A permit or approval is in force',
    effect: 'block',
    overridable: false,
    basis: 'A permit is an authorisation granted TO A NAMED PERSON, and it is enforceable against that person while it operates. An anonymous approval cannot be enforced and cannot be relied on.',
    sql: `SELECT count(*)::int AS n FROM property.permit
           WHERE applicant_customer_id = $1 AND status IN ('issued','active')
             AND (expiry_date IS NULL OR expiry_date >= current_date)`,
    explain: (n) => `${n} permit${n === 1 ? '' : 's'} currently in force.`,
    remedy: 'Wait for the permit to expire, or surrender/transfer it. The permit record is de-identified automatically once it is no longer in force.',
  },
  {
    code: 'SERVICE_REQUEST_OPEN',
    title: 'An open service request needs a reply',
    effect: 'block',
    overridable: true,
    basis: 'Not a statutory obligation — a practical one. The council cannot finish a job for somebody it has just removed its ability to contact.',
    sql: `SELECT count(*)::int AS n FROM property.service_request
           WHERE customer_id = $1 AND finalised_date IS NULL
             AND deleted_at IS NULL AND is_draft = false`,
    explain: (n) => `${n} service request${n === 1 ? '' : 's'} still open.`,
    remedy: 'Close or finalise the request, or set this rule aside with a reason if the resident has said they do not want a reply.',
  },
  {
    code: 'ACTIVE_BOOKING',
    title: 'A booking or appointment is still in the future',
    effect: 'block',
    overridable: true,
    basis: 'Practical. Erasing the person removes the contact details the council needs to tell them the hall has flooded.',
    sql: `SELECT (
            (SELECT count(*) FROM property.venue_booking
              WHERE customer_id = $1 AND start_at > now() AND status NOT IN ('cancelled','declined'))
          + (SELECT count(*) FROM property.waste_booking
              WHERE customer_id = $1 AND collection_date >= current_date AND status NOT IN ('cancelled'))
          + (SELECT count(*) FROM property.appointment
              WHERE customer_id = $1 AND start_at > now() AND status NOT IN ('cancelled','no_show'))
          )::int AS n`,
    explain: (n) => `${n} future booking${n === 1 ? '' : 's'} or appointment${n === 1 ? '' : 's'}.`,
    remedy: 'Cancel them, or let them pass, or set this rule aside with a reason.',
  },
  {
    code: 'COUNCILLOR_OR_MAYOR',
    title: 'The record is flagged as a councillor or the mayor',
    effect: 'block',
    overridable: true,
    basis: 'A councillor\'s dealings with the council are records of the holder of a public office — including the pecuniary interest register and councillor requests — and are retained under the council\'s disposal authority regardless of any request.',
    sql: `SELECT count(*)::int AS n FROM property.customer
           WHERE id = $1 AND (is_councillor OR is_mayor)`,
    explain: (n) => n ? 'This record is flagged as a councillor or mayor.' : 'Not a councillor record.',
    remedy: 'If the person has ceased to hold office and the office-holder records are held elsewhere, an authorised officer may set this aside with a reason.',
  },
  {
    /* WHY THIS BLOCK EXISTS AT ALL.
     *
     * Until sentencing (0215) nothing in this product knew what a retention
     * period was, so an erasure destroyed the resident's files and the question
     * never arose. It arises now: a record sentenced to be kept until 2031 and
     * destroyed today at a resident's request is destroyed unlawfully, and
     * nothing on the certificate would have said so.
     *
     * The alternative — refusing quietly — is no better, so this is a block the
     * council ANSWERS rather than one it obeys: the conflict is stated with the
     * class, the authority and the date the retention ends, and an officer with
     * privacy.assess may set it aside with a written reason that is stored on the
     * request and printed on the certificate. Overridable, because whether a
     * particular record is genuinely under the class it was sentenced to is a
     * records judgement made with the authority in front of you — and because a
     * block nobody can clear would make every erasure impossible on a council
     * that has sentenced its holdings properly. */
    code: 'STATUTORY_RETENTION_UNEXPIRED',
    title: 'Some of this person\'s records are under a retention that has not expired',
    effect: 'block',
    overridable: true,
    basis: 'State Records Act 1998 (NSW) s.21 — a State record may only be destroyed under an approved disposal authority, and destroying one before its authorised retention has ended is an offence. PPIP Act 1998 (NSW) s.25 — an agency is not required to comply with a privacy principle where another Act requires it to act otherwise.',
    sql: RETENTION_CONFLICT_COUNT_SQL,
    explain: (n) => (n
      ? `${n} record${n === 1 ? '' : 's'} the erasure would destroy ${n === 1 ? 'is' : 'are'} sentenced to be kept longer. `
        + 'Open Disposal → Erasure conflicts for the class, the authority and the date each one clears.'
      : 'Nothing this person holds is under an unexpired retention.'),
    remedy: 'Tell the resident which categories survive and until when — the disposal screen gives the date. If the council decides the retention does not in fact apply to these records, set this aside with a written reason; it is printed on the erasure certificate.',
  },
  {
    /* A hold beats a due date, always — and it beats an erasure too. The
     * LEGAL_HOLD rule above reads `customer.legal_hold_until`, a flag on the
     * customer row that knows nothing about the holds a records officer places
     * from the disposal screen; a GIPA application frozen as a container hold
     * over that person's property file would not have stopped an erasure. Not
     * overridable: this is somebody else's live legal process, and no privacy
     * right cures destroying records that are the subject of one. */
    code: 'DISPOSAL_HOLD_IN_FORCE',
    title: 'A disposal hold covers this person\'s records',
    effect: 'block',
    overridable: false,
    basis: 'A GIPA access application, litigation, an investigation or an audit freezes disposal of what it covers regardless of any other obligation. Destroying records that are the subject of a legal process is a separate offence.',
    sql: HOLD_CONFLICT_COUNT_SQL,
    explain: (n) => (n
      ? `${n} hold${n === 1 ? '' : 's'} or held record${n === 1 ? '' : 's'} cover this person.`
      : 'No disposal hold covers this person\'s records.'),
    remedy: 'The erasure can proceed once the hold is released by the officer who placed it, or once it expires. Record the request as received and revisit it then — do not refuse it.',
  },

  // ===========================================================================
  // RETAIN — the erasure runs, but these keep their identifying content
  // ===========================================================================
  {
    code: 'DEVELOPMENT_APPLICATION_PUBLIC_RECORD',
    title: 'Development applications stay on the public register, with the applicant named',
    effect: 'retain',
    overridable: false,
    basis: 'Environmental Planning and Assessment Act 1979 — applications and determinations are held on a public register, and the applicant\'s name is part of what is published. This is information the council is required to make public, not information it chose to keep.',
    sql: `SELECT count(*)::int AS n FROM property.da_application a
           WHERE a.applicant_customer_id = $1 OR a.owner_customer_id = $1
              OR EXISTS (SELECT 1 FROM property.da_party dp WHERE dp.application_id = a.id AND dp.customer_id = $1)`,
    explain: (n) => `${n} development application${n === 1 ? '' : 's'} will keep the applicant name. Private contact details on them are still removed.`,
  },
  {
    code: 'PLANNING_AGREEMENT_PUBLIC_REGISTER',
    title: 'Planning agreements stay on the public register, with their parties named',
    effect: 'retain',
    overridable: false,
    basis: 'Environmental Planning and Assessment Act 1979, Part 7 Division 7.1. A planning agreement is publicly exhibited before it is entered into and the council keeps a register of the agreements it has entered into, so the parties to one are on a public record. The council cannot erase its way out of that obligation.',
    sql: `SELECT count(*)::int AS n FROM property.planning_agreement_party WHERE customer_id = $1`,
    explain: (n) => `${n} planning agreement part${n === 1 ? 'y' : 'ies'} will keep the party's name on the planning agreements register.`,
  },
  {
    code: 'FINANCIAL_RECORD_RETAINED',
    title: 'Receipts, invoices and ledger postings survive',
    effect: 'retain',
    overridable: false,
    basis: 'State Records Act 1998 s.21 and the council\'s disposal authority; Local Government (General) Regulation accounting records. A receipt appears in a reconciled general ledger — removing it would unbalance a set of accounts that has been signed off.',
    sql: `SELECT (
            (SELECT count(*) FROM property.rate_receipt r
               JOIN property.rate_assessment a ON a.id = r.assessment_id
              WHERE a.ratepayer_customer_id = $1 OR r.paid_by_customer_id = $1)
          + (SELECT count(*) FROM property.payment_transaction WHERE customer_id = $1)
          + (SELECT count(*) FROM property.fee_charge WHERE customer_id = $1)
          )::int AS n`,
    explain: (n) => `${n} financial record${n === 1 ? '' : 's'} survive with the payer de-identified: the amount, date, receipt number and ledger posting are untouched.`,
  },
  {
    code: 'LEGACY_ARCHIVE_RETAINED',
    title: 'Records brought across from the old system survive',
    effect: 'retain',
    overridable: false,
    basis: 'State Records Act 1998 s.21 (WA: State Records Act 2000) and the council\'s disposal authority. The legacy archive is the council\'s own record of what its previous system held; it is destroyed through the disposal process, not rewritten on request.',
    sql: `SELECT count(*)::int AS n FROM property.legacy_archive_record WHERE customer_id = $1`,
    explain: (n) => `${n} record${n === 1 ? '' : 's'} from the old system stay in the archive, read only and seen only by staff who may see that module; the link to the customer record now points at an erased record.`,
  },
  {
    code: 'RANGER_COMPLIANCE_RECORD',
    title: 'A ranger inspection or compliance case keeps the name of the person it was about',
    effect: 'retain',
    overridable: false,
    basis: 'Local Government Act 1995 (WA) and Bush Fires Act 1954 (WA); Local Government Act 1993 (NSW) and Companion Animals Act 1998 (NSW). An inspection, a firebreak notice and a compliance case are investigation records against a named owner or occupier. FA450-17.02 "Inspections and investigations" keeps them for a minimum of 7 years after action completed.',
    sql: `SELECT ((SELECT count(*) FROM property.ranger_inspection WHERE customer_id = $1)
               + (SELECT count(*) FROM property.compliance_case WHERE customer_id = $1 OR complainant_customer_id = $1)
               + (SELECT count(*) FROM property.ranger_premises WHERE customer_id = $1))::int AS n`,
    explain: (n) => `${n} ranger inspection, case or licensed premises record${n === 1 ? '' : 's'} stay on the register for the period the disposal authority keeps them; the link now points at an erased record.`,
  },
  {
    code: 'RATES_RECORD_STATUTORY',
    title: 'The rate record for the land survives',
    effect: 'retain',
    overridable: false,
    basis: 'Local Government Act 1993 s.602. The rate record is about the LAND. It survives the person; the person is taken out of it.',
    sql: `SELECT count(*)::int AS n FROM property.rate_assessment WHERE ratepayer_customer_id = $1`,
    explain: (n) => `${n} assessment${n === 1 ? '' : 's'} survive, now naming an erased record instead of a person.`,
  },
  {
    code: 'HARDSHIP_DECISION_RETAINED',
    title: 'A hardship decision survives; the evidence behind it does not',
    effect: 'retain',
    overridable: false,
    basis: 'The decision changed what the person was charged and can be appealed, so it is part of the rate record. The household income, assets, pension type, Centrelink reference and pensioner card number collected to support it have no purpose once it is decided.',
    sql: `SELECT count(*)::int AS n FROM property.hardship_application WHERE applicant_customer_id = $1`,
    explain: (n) => `${n} hardship application${n === 1 ? '' : 's'}: the decision is kept, the supporting financial and welfare detail is destroyed.`,
  },
  {
    code: 'CERTIFICATE_LIMITATION_PERIOD',
    title: 'Certificates issued in the last six years keep the applicant name',
    effect: 'retain',
    overridable: false,
    basis: 'Limitation Act 1969 (NSW) s.14 — six years. A s.10.7 planning certificate or s.603 rates certificate is a statutory representation made to a named person, and who was told what is the whole of its evidentiary value if it is later disputed.',
    sql: `SELECT count(*)::int AS n FROM property.certificate
           WHERE applicant_customer_id = $1 AND issued_at >= now() - interval '6 years'`,
    explain: (n) => `${n} certificate${n === 1 ? '' : 's'} within the limitation period keep the applicant name. Older ones are de-identified in this run.`,
  },
  {
    /* A PENALTY NOTICE IS NOT A RECORD THE COUNCIL CAN LET GO OF.
     *
     * Three things are true of it at once, and any one of them would be enough.
     * It is a legal instrument served on a named person, and if it is disputed
     * the question is exactly "who was served, with what, on which day". It is
     * enforceable by an agency that is NOT the council — a notice referred to
     * Revenue NSW is being pursued by somebody who did not take the erasure
     * request and cannot be told to stop by this product. And it may be before a
     * court, because the person elected to have it dealt with there.
     *
     * So the notice is kept, with the name on it, and the resident is TOLD that
     * in the decision rather than finding out when the enforcement order
     * arrives. What is not kept for ever is the identity on a notice whose
     * matter has been finished for seven years: the second plan entry clears the
     * person off it and leaves the council's record of the offence.
     */
    code: 'PENALTY_NOTICE_STATUTORY_RECORD',
    title: 'A penalty notice keeps the name of the person it was served on',
    effect: 'retain',
    overridable: false,
    basis: 'Fines Act 1996 (NSW) — a penalty notice is a legal instrument served on a named person, its service starts a statutory period in which the person may pay, seek a review or elect a court, and once referred it is enforced by Revenue NSW rather than by the council. FA450-17.02 \'Inspections and investigations\', which names infringements and penalty notices in terms, keeps them for a minimum of 7 years after action completed, which is when the identity is cleared off the notice.',
    sql: `SELECT count(*)::int AS n FROM property.infringement
           WHERE customer_id = $1
             AND (COALESCE(withdrawn_at, cautioned_at, paid_at) IS NULL
                  OR COALESCE(withdrawn_at, cautioned_at, paid_at) >= now() - interval '7 years')`,
    explain: (n) => `${n} penalty notice${n === 1 ? '' : 's'} keep the name they were served on. A notice whose matter finished more than seven years ago is de-identified in this run.`,
  },
  {
    /* AN ANIMAL IS NOT THE PERSON, and that is the whole decision.
     *
     * A companion animal's record is the council's answer to questions about a
     * DOG: was this microchip registered, was this dog declared dangerous, was
     * it in the pound in March. Erasing the microchip number would destroy all
     * three, and none of them is a question about the owner.
     *
     * So the animal survives de-identified, exactly as a vehicle on the parking
     * register does. What is cleared is the LINK to the person, and after that
     * the register says a microchip held a registration for an address in a
     * year and says nothing about whose animal it was.
     *
     * THE EXCEPTION IS A LIVE OBLIGATION, and it matters. A declared dangerous
     * dog's control requirements bind its OWNER: a compliant enclosure, a
     * collar, signage, desexing by a date. Clearing the owner off one would
     * leave the council with a declared dangerous dog and nobody on the record
     * responsible for keeping it enclosed, which is worse for the neighbours
     * than for the owner. So while a declaration stands, the link is kept and
     * the resident is told why.
     */
    code: 'ANIMAL_IS_NOT_THE_PERSON',
    title: 'A declared dangerous dog keeps its owner; every other animal is de-identified',
    effect: 'retain',
    overridable: false,
    basis: 'Companion Animals Act 1998 (NSW) — the control requirements on a declared dangerous, menacing or restricted dog bind the OWNER of the dog: the enclosure, the collar, the signage and desexing by a date. A council that cleared the owner off a live declaration would hold a declared dangerous dog with nobody on the record answerable for keeping it enclosed.',
    sql: `SELECT count(*)::int AS n FROM property.animal a
           WHERE a.customer_id = $1
             AND EXISTS (SELECT 1 FROM property.dangerous_dog d
                          WHERE d.animal_id = a.id AND d.stage = 'declared')`,
    explain: (n) => n
      ? `${n} declared dog${n === 1 ? '' : 's'} keep${n === 1 ? 's' : ''} the link to this person, because the control requirements on a declaration bind its owner. Every other animal of theirs is de-identified and its microchip number is kept, which is the council's record of a DOG rather than of a person.`
      : 'No declared dog is registered to this person, so every animal of theirs is de-identified: the microchip number and the registration survive as the council\'s record of an animal, and the link to the person goes.',
  },
  {
    /* A DOG ATTACK REPORT NAMES SOMEBODY WHO WAS HURT, and it is almost never
     * the person asking to be erased. The report is the evidence a dangerous
     * dog declaration rests on if it is appealed, it is reportable to the
     * Office of Local Government, and the authority keeps the impounding and
     * destruction records behind it for five years after the matter is
     * finished. It is not a record to edit quietly.
     *
     * So it is REPORTED rather than swept, the same answer the WHS incident
     * gets and for the same reason: a record that cannot be changed without a
     * reason is a record an officer decides about one at a time.
     */
    code: 'ANIMAL_ATTACK_RECORD',
    title: 'A dog attack report may name this person, and is not edited quietly',
    effect: 'review',
    overridable: false,
    basis: 'Companion Animals Act 1998 (NSW) — an attack is reportable to the Office of Local Government and the report is the evidence a dangerous dog declaration rests on if it is appealed. FA450-02.02 keeps the impounding and destruction records behind it for a minimum of 5 years after action completed.',
    sql: `SELECT count(*)::int AS n FROM property.animal_incident i
           WHERE i.victim_customer_id = $1
              OR i.animal_id IN (SELECT id FROM property.animal WHERE customer_id = $1)`,
    explain: (n) => n
      ? `${n} attack or nuisance report${n === 1 ? '' : 's'} involve this person, as the owner of the animal or as the person who was hurt. An attack report is evidence a declaration rests on and is reportable to the Office of Local Government, so an officer decides record by record rather than it being swept.`
      : 'No attack or nuisance report involves this person.',
  },
  {
    /**
     * AN ORDER IS NOT THE COUNCIL'S TO GIVE UP WHILE IT IS LIVE.
     *
     * An order compels a named person to do something by a date. Its service
     * starts that period, an appeal against it is heard in Class 1 of the Land
     * and Environment Court's jurisdiction, and whether land is subject to an
     * outstanding notice or order is a thing a council certifies to a
     * purchaser. Where the order was not complied with and the council carried
     * out the work itself, there is also a debt, and a debt with nobody named
     * on it can be neither sent nor defended.
     *
     * So it is REPORTED to the resident as a record that keeps their name, in
     * the certificate, with the Acts named. Not a BLOCK: the erasure proceeds
     * everywhere else, and the order is de-identified on its own retention
     * date.
     */
    code: 'REGULATORY_ORDER_STATUTORY_RECORD',
    title: 'An order given to this person keeps their name while the matter is live',
    effect: 'review',
    overridable: false,
    basis: 'Local Government Act 1993 (NSW) and Environmental Planning and Assessment Act 1979 (NSW) Schedule 5 — an order is given to a named person, the period for compliance runs from its service, an appeal lies to the Land and Environment Court, and the cost of work the council carries out is recoverable as a debt. FA450-17.02 “Inspections and investigations” keeps the file for a minimum of 7 years after action completed.',
    sql: `SELECT count(*)::int AS n FROM property.regulatory_order o
           WHERE o.customer_id = $1
             AND (COALESCE(o.complied_at, o.withdrawn_at, o.revoked_at, o.not_given_at) IS NULL
                  OR COALESCE(o.complied_at, o.withdrawn_at, o.revoked_at, o.not_given_at) >= now() - interval '7 years'
                  OR EXISTS (
                    SELECT 1 FROM property.order_work w
                      JOIN property.fee_charge fc ON fc.id = w.fee_charge_id
                     WHERE w.order_id = o.id AND fc.status IN ('outstanding', 'part_paid')))`,
    explain: (n) => n
      ? `${n} order or notice${n === 1 ? '' : 's'} given to this person ${n === 1 ? 'is' : 'are'} either still live or inside the seven years the disposal authority keeps the file for, so ${n === 1 ? 'it keeps' : 'they keep'} the name on ${n === 1 ? 'it' : 'them'}. The person is cleared off each one seven years after its own matter finished, and an order with an unpaid recovery against it stays named until that debt is settled.`
      : 'No order or notice given to this person is still within the period the council has to keep it named.',
  },
  {
    /* =====================================================================
     * A REGULATED PREMISES KEEPS ITS PROPRIETOR WHILE IT IS TRADING.
     *
     * This is the rule in the file whose clock is least obvious, and getting it
     * wrong is worse in both directions than most. A premises is inspected
     * because of what it does to the public: the register is what says who the
     * council serves an improvement notice on, who it charges a re-inspection
     * to, and who answers for a kitchen that is making people ill. A trading
     * food business with nobody named on it is a business the council cannot
     * enforce against, which is a public health problem rather than a records
     * one.
     *
     * In the other direction, the file is the BUSINESS'S and not the person's.
     * An inspection program is a cycle, so "action completed" under FA450-17.02
     * is the day the premises CLOSES, not the day an inspection ended. An
     * erasure therefore clears the person and leaves the premises, its
     * inspections, its findings and its scores: the next officer to walk into
     * that kitchen reads what the last one found, whoever owns it now.
     *
     * REPORTED to the resident, with the obligation named. Not a BLOCK: the
     * erasure proceeds everywhere else, and the premises is de-identified on
     * its own retention date.
     */
    code: 'REGULATED_PREMISES_INSPECTION_RECORD',
    title: 'A premises this person is the proprietor of keeps their name while it is trading',
    effect: 'review',
    overridable: false,
    basis: 'Food Act 2003 (NSW) and Public Health Act 2010 (NSW) — a regulated premises is registered to and inspected against a named proprietor, an improvement notice or prohibition order is given to that person, and an inspection fee is recoverable as a debt. FA450-17.02 “Inspections and investigations” keeps the file for a minimum of 7 years after action completed, which on an inspection program is the day the premises closes rather than the day an inspection ended.',
    sql: `SELECT count(*)::int AS n FROM property.premises p
           WHERE p.customer_id = $1
             AND (p.closed_on IS NULL
                  OR p.closed_on >= (current_date - interval '7 years')
                  OR EXISTS (
                    SELECT 1 FROM property.premises_inspection i
                      JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
                     WHERE i.premises_id = p.id AND fc.status IN ('outstanding', 'part_paid')))`,
    explain: (n) => n
      ? `${n} regulated premises ${n === 1 ? 'is' : 'are'} on the council’s inspection register against this person and ${n === 1 ? 'is' : 'are'} either still open or inside the seven years the disposal authority keeps the file for, so ${n === 1 ? 'it keeps' : 'they keep'} the name on ${n === 1 ? 'it' : 'them'}. The inspection history itself belongs to the premises rather than to the person and is kept either way: the person is cleared off it seven years after the premises closes, and a premises with an unpaid inspection fee stays named until that is settled.`
      : 'No regulated premises on the council’s inspection register is still within the period the council has to keep it named.',
  },
  {
    /* =====================================================================
     * A SWIMMING POOL KEEPS ITS OWNER WHILE IT IS IN THE GROUND.
     *
     * The strongest keep-rule in this file, and the reason is not records
     * policy. A certificate of compliance is a document the council issues to a
     * named owner and that a PURCHASER relies on; whether land is subject to an
     * outstanding notice is something a council certifies on request; and a
     * direction about a barrier is given to a person. A pool with nobody named
     * on it is a pool the council can neither certify nor enforce against.
     *
     * And the question behind all of that is the one asked after a drowning:
     * has anybody ever found a problem with this barrier. The answer may be
     * twelve years old, and the exemption that said the barrier could stay as
     * it was may be older still.
     *
     * The clock is the cleanest in the product because A POOL GENUINELY ENDS.
     * Seven years from the day it is filled in, removed, or found never to have
     * been a pool, the person is cleared off it and the council keeps its own
     * record of its own programme.
     *
     * REPORTED to the resident, with the obligation named. Not a BLOCK.
     */
    code: 'SWIMMING_POOL_SAFETY_RECORD',
    title: 'A pool this person owns keeps their name while the pool is in the ground',
    effect: 'review',
    overridable: false,
    basis: 'Swimming Pools Act 1992 (NSW) — a certificate of compliance is issued to the owner of the premises and is relied on by a purchaser or a tenant; a direction about a barrier is given to a named person; and an exemption from the barrier requirements is a decision recorded against a named owner. FA450-17.02 “Inspections and investigations” keeps the file for a minimum of 7 years after action completed, which on this register is the day the pool is filled in, removed or found never to have been a pool.',
    sql: `SELECT count(*)::int AS n FROM property.pool p
           WHERE p.customer_id = $1
             AND (p.ceased_on IS NULL
                  OR p.ceased_on >= (current_date - interval '7 years')
                  OR EXISTS (
                    SELECT 1 FROM property.pool_inspection i
                      JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
                     WHERE i.pool_id = p.id AND fc.status IN ('outstanding', 'part_paid')))`,
    explain: (n) => n
      ? `${n} swimming pool ${n === 1 ? 'is' : 'are'} on the council’s register against this person and ${n === 1 ? 'is' : 'are'} either still in the ground or inside the seven years the disposal authority keeps the file for, so ${n === 1 ? 'it keeps' : 'they keep'} the name on ${n === 1 ? 'it' : 'them'}. The inspection history belongs to the pool rather than to the person and is kept either way: what the council has ever found about that barrier is the question asked after a drowning, and the answer may be many years old. The person is cleared off it seven years after the pool is filled in or removed, and a pool with an unpaid inspection fee stays named until that is settled.`
      : 'No swimming pool on the council’s register is still within the period the council has to keep it named.',
  },
  {
    /* =====================================================================
     * A BUILDING KEEPS ITS OWNER WHILE IT HAS A FIRE SAFETY SCHEDULE.
     *
     * The longest clock in this file, and the one with the most careful reason.
     * Each annual statement certifies that measures installed under a consent
     * still perform to the standard that consent required, so the SEQUENCE of
     * statements is the evidence that a building has been maintained
     * continuously since it was built. Destroy the middle of the chain and the
     * chain is gone. "When was this system last certified, and by whom, and
     * what did the schedule require of it then" is the question asked after a
     * fire, and a twelve-year-old statement is an ordinary answer.
     *
     * The obligation to lodge is the OWNER'S and a fire safety order is served
     * on a named person, so the name is kept while the building has a schedule.
     * The completed date is the day it stops having one: demolition, or a later
     * consent that replaces the schedule entirely.
     *
     * AND THE PRACTITIONER IS NEVER CLEARED BY THIS. An accredited practitioner
     * (fire safety) is a professional acting in their professional capacity and
     * is named on the face of the statement. A resident's erasure does not
     * remove them, and the plan says so where somebody would otherwise assume
     * it did.
     */
    code: 'FIRE_SAFETY_STATEMENT_RECORD',
    title: 'A building this person owns keeps their name while it has a fire safety schedule',
    effect: 'review',
    overridable: false,
    basis: 'Environmental Planning and Assessment (Development Certification and Fire Safety) Regulation 2021 (NSW) — the owner of a building with a fire safety schedule must give the council an annual fire safety statement, must give a copy to the Commissioner of Fire and Rescue NSW, and must display one in the building; a fire safety order under Schedule 5 of the Act is served on a named person. FA450-17.02 keeps the file for a minimum of 7 years after action completed, which on this register is the day the building stops having a schedule.',
    sql: `SELECT count(*)::int AS n FROM property.fire_safety_building b
           WHERE b.customer_id = $1
             AND (b.ceased_on IS NULL OR b.ceased_on >= (current_date - interval '7 years'))`,
    explain: (n) => n
      ? `${n} building ${n === 1 ? 'is' : 'are'} on the council’s fire safety register against this person and still ${n === 1 ? 'has' : 'have'} a fire safety schedule, so ${n === 1 ? 'it keeps' : 'they keep'} the name on ${n === 1 ? 'it' : 'them'}. The statements already lodged are kept whatever happens: each one certifies that measures installed under a consent still perform to the standard that consent required, so the sequence of them is the evidence the building has been maintained continuously since it was built, and the name of the accredited practitioner who assessed them is not removed by anybody’s erasure. The person is cleared off the building seven years after it stops having a schedule.`
      : 'No building on the council’s fire safety register is still within the period the council has to keep it named.',
  },
  {
    code: 'AUDIT_TRAIL_RETAINED',
    title: 'The audit trail keeps the fact of every change, without the values',
    effect: 'retain',
    overridable: false,
    basis: 'Accountability. The council must still be able to show that a record was changed, by whom and when — including this erasure itself. What it must not keep is what the values were.',
    explain: () => 'Every audited change to this person\'s records keeps its action, its timestamp, the officer who made it and which columns changed. The before-and-after values are replaced.',
  },
  {
    /* WHY THIS IS A RETAIN, AND WHY IT NAMES RECORD NUMBERS.
     *
     * 0214 gave every stored document a `custodian`, and its column comment sets
     * out both halves of the bargain: while it reads 'lgerp' the retention sweep
     * applies, and once it reads 'edrms' LGERP holds at most a cache — the sweep
     * skips the record and an erasure against it is REPORTED rather than
     * executed, because LGERP cannot destroy what it does not hold. The disposal
     * run has honoured the first half since 0215 (category 'edrms'). This path
     * did not honour the second, and the failure that left is the worst shape a
     * privacy failure takes: the cached copy went, the certificate said the
     * request had been carried out, the record itself sat in the council's own
     * EDRMS untouched, and the records team was never told there was anything to
     * do. A certificate that says "done" when it is not done is worse than a
     * refusal, because nobody ever looks again.
     *
     * NOT A BLOCK. Blocking would stop an erasure this system is perfectly able
     * to carry out on everything it genuinely holds, and would make a resident
     * wait on a records system they never asked about. NOT A REVIEW either: a
     * review finding is shown to the officer assessing the request and goes no
     * further, and the certificate is the document that outlives the request and
     * is what reaches the records team.
     *
     * And nothing here excuses the cache. LGERP's copy is still a copy of the
     * resident's information, it is still erased with everything else, and this
     * rule reports only the part that is beyond this system's reach.
     *
     * The record NUMBERS are the point of it. "Eleven documents are somewhere
     * else" is a worry with no next step; eleven record numbers are eleven
     * things a records officer can action and tick off. */
    code: 'EDRMS_CUSTODY_RECORD',
    title: 'Some of this person\'s documents are held in the council\'s EDRMS, not in this system',
    effect: 'retain',
    overridable: false,
    basis: 'Not a statutory obligation — a limit on what this system can reach. Custody of these documents has passed to the council\'s electronic document and records management system, which owns their disposal; what iConciergeCRM still holds of them is a cache, and erasing a cache does not erase the record. The duty under the Privacy and Personal Information Protection Act 1998 (NSW) is the council\'s and not one system\'s, so the request has to be carried into the system that holds the record.',
    sql: EDRMS_CUSTODY_COUNT_SQL,
    explain: (n, refs) => (n
      ? `${n} document${n === 1 ? '' : 's'} relating to this person ${n === 1 ? 'is' : 'are'} held in the council\'s EDRMS, `
        + `the system of record for ${n === 1 ? 'it' : 'them'}, which this system does not control. iConciergeCRM\'s own cached `
        + `cop${n === 1 ? 'y is' : 'ies are'} erased with the rest of this request, but the erasure cannot reach the `
        + `record${n === 1 ? ' itself' : 's themselves'}, so this part of it has to be carried out in the EDRMS by a `
        + 'records officer: '
        // There is always a number to print: 0214's record_metadata_custody_chk
        // refuses custody without one, which is the constraint that stops a
        // council discovering at audit that a capture "succeeded" into nothing.
        + `EDRMS record ${n === 1 ? 'number' : 'numbers'} ${refs}. `
        + `Action the request against ${n === 1 ? 'that record' : 'each of them'} under the council\'s own records `
        + 'procedure and note what was done on this erasure request, so the resident can be told the whole of their '
        + 'request has been dealt with.'
      : 'Every document the council holds about this person is held in this system, so the erasure reaches all of them. None has been captured into an EDRMS.'),
  },

  // ===========================================================================
  // REVIEW — a human has to look
  // ===========================================================================
  {
    code: 'WHS_INCIDENT_NAMED',
    title: 'A work health and safety incident may name this person',
    effect: 'review',
    overridable: false,
    basis: 'Work Health and Safety Act 2011 (NSW) s.38 and Regulation cl.699 — a notifiable incident record must be kept for at least five years, and it may name a member of the public who was involved or who witnessed it.',
    // Matched on text, because a WHS incident references employees, not
    // customers — there is no link to follow, only words.
    explain: (n) => n
      ? `${n} incident record${n === 1 ? '' : 's'} mention this person by name. A WHS record cannot be edited without a safety reason, so an officer must decide record by record.`
      : 'No incident record mentions this person.',
  },

  /* =========================================================================
   * THE THREE REGISTERS — migration 0305
   *
   * The cemetery one is the only register in this product that is about a
   * resident's family rather than about the council's own business, and it is
   * the only place where an erasure request runs into a record that must be
   * kept for ever.
   * ===================================================================== */
  {
    code: 'INTERMENT_REGISTER_PERMANENT',
    title: 'The register of interments is kept for ever',
    effect: 'retain',
    overridable: false,
    basis: 'Cemeteries and Crematoria Act 2013 (NSW) s.61, which requires an interment authority to keep a register of interments, read with the State Records Act 1998: in NSW a burial register is retained as a State archive and is never destroyed. The register entry is about a DECEASED person, and the Privacy and Personal Information Protection Act protects the information of living individuals, so the entry itself is not this person\'s personal information to erase. What belongs to the living applicant is their own name and contact detail, and that goes.',
    sql: `SELECT count(*)::int AS n,
                 COALESCE(string_agg(reference, ', ' ORDER BY reference), '') AS refs
            FROM property.cemetery_interment WHERE applicant_customer_id = $1`,
    explain: (n) => n
      ? `${n} interment${n === 1 ? '' : 's'} were arranged by this person. The register entries survive in full, because a burial register is a permanent State archive; the applicant\'s own name and contact detail are removed from them, so the entry no longer says who arranged it.`
      : 'This person has not arranged an interment.',
  },
  {
    code: 'BURIAL_RIGHT_IN_FORCE',
    title: 'A right of burial is an interest in land and survives',
    effect: 'retain',
    overridable: false,
    basis: 'A right of burial, which the Cemeteries and Crematoria Act 2013 calls an interment right, is a proprietary interest that can be transferred and inherited, and it is the AUTHORITY on which the council permits a future interment in that plot. A council that could not say who holds a right could neither honour it nor refuse somebody else. The holder\'s name therefore survives on the right itself.',
    sql: `SELECT count(*)::int AS n,
                 COALESCE(string_agg(reference, ', ' ORDER BY reference), '') AS refs
            FROM property.cemetery_right
           WHERE holder_customer_id = $1 AND state IN ('current','exercised')`,
    explain: (n) => n
      ? `${n} right${n === 1 ? '' : 's'} of burial are held in this person\'s name. A right is an interest in land and is the authority for a future interment, so it survives with the holder named on it. The council\'s own contact detail for the holder is removed.`
      : 'This person holds no right of burial.',
  },
  {
    code: 'LEASE_OR_LICENCE_IN_FORCE',
    title: 'A lease or licence over council land survives',
    effect: 'retain',
    overridable: false,
    basis: 'A lease or licence is a contract the council is a party to, and over community land it is one the council granted after public notice under the Local Government Act 1993 s.47 or 47A. The register is the council\'s evidence of who may occupy its land and on what terms, and the agreement outlives the council\'s own convenience in holding the record.',
    sql: `SELECT count(*)::int AS n,
                 COALESCE(string_agg(reference, ', ' ORDER BY reference), '') AS refs
            FROM property.lease_agreement WHERE lessee_customer_id = $1`,
    explain: (n) => n
      ? `${n} lease${n === 1 ? ' or licence' : 's or licences'} name this person as the lessee. The agreement and the lessee name survive, because the council cannot be a party to a contract whose other party it has forgotten. The contact detail held against it is removed.`
      : 'This person is not a lessee or licensee of council land.',
  },
  {
    code: 'LEGAL_INSTRUMENT_PARTY',
    title: 'A deed names its parties, and cannot be de-identified',
    effect: 'retain',
    overridable: false,
    basis: 'A deed, a land title dealing, a covenant, an easement or a court order is an INSTRUMENT: the named parties are part of what the document does, and a copy with a party removed is evidence of nothing. The register is the council\'s index to instruments whose originals are held in paper, and the paper cannot be amended at all.',
    sql: `SELECT count(*)::int AS n,
                 COALESCE(string_agg(reference, ', ' ORDER BY reference), '') AS refs
            FROM property.legal_document WHERE party_customer_id = $1`,
    explain: (n) => n
      ? `${n} legal document${n === 1 ? '' : 's'} name this person as a party. The register entry and the party name survive, because a deed with a party removed is evidence of nothing and the original is held in paper that cannot be amended.`
      : 'No legal document names this person as a party.',
  },
];

/** Rules that stop an erasure, in the order a person should read them. */
export const BLOCKING_RULES = ERASURE_RULES.filter((r) => r.effect === 'block');
export const RETAIN_RULES = ERASURE_RULES.filter((r) => r.effect === 'retain');

export function ruleByCode(code: string): ErasureRule | undefined {
  return ERASURE_RULES.find((r) => r.code === code);
}

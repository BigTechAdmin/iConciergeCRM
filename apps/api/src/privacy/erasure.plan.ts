/* =============================================================================
 * erasure.plan.ts — THE INVENTORY.
 *
 * This file is the answer to the only question that actually matters in a
 * resident erasure: for every place this council holds something about this
 * person, does it get erased or does it survive — and why.
 *
 * IT IS NOT A LIST OF TABLES. It is a list of DECISIONS, one per table (often
 * per column), each carrying the reason it went the way it did. The reasons are
 * on the row because they end up on the staff screen, in the preview a person
 * reads before authorising an irreversible act, and on the certificate the
 * council may have to hand to the Privacy Commissioner. A decision whose reason
 * lives only in someone's head is not evidence of anything.
 *
 * -----------------------------------------------------------------------------
 * WHY A DECLARED PLAN AND NOT "JUST DELETE EVERYTHING THAT REFERENCES THEM"
 *
 * Because the whole difficulty is that some of it must not be deleted. A rates
 * receipt is a financial record with statutory retention, it is reconciled into
 * a general ledger that has been signed off, and deleting it would unbalance
 * that ledger and destroy a record the council is legally required to keep. A
 * development application is a public record with its own retention authority.
 * A live debt is a legal obligation the council cannot erase its way out of.
 *
 * So the plan distinguishes, per column:
 *
 *   clear      the value goes; the column is nullable
 *   tombstone  the value is replaced by a fixed, non-identifying marker (used
 *              where the column is NOT NULL, e.g. customer.full_name)
 *   token      the value is replaced by a fresh RANDOM value (used where the
 *              column is UNIQUE, e.g. portal_account.email). Random, never
 *              derived — see IRREVERSIBILITY below
 *   redact     free text or a jsonb blob whose shape we cannot know is replaced
 *              wholesale with a notice
 *   sweep      the text STAYS, and only the person's own identifiers are cut out
 *              of it. This is the right answer for a service-request description:
 *              "there is a pothole outside 9 Poplar Avenue, this is Gloria Jean"
 *              must become a record that a pothole was reported, not a blank
 *              field. The council's record of what happened survives; the person
 *              does not
 *   delete     the row goes entirely
 *   keep       the row and its contents survive, with the reason stated
 *
 * -----------------------------------------------------------------------------
 * WHY THIS IS CHECKED AGAINST pg_constraint EVERY TIME IT RUNS
 *
 * CustomersService.merge was rewritten to derive its table list from the
 * PostgreSQL catalogue because a hand-maintained list had silently orphaned half
 * a resident's record: it was written when eight tables referenced
 * property.customer, thirty more arrived, nothing made anybody update it, no
 * test failed, and the data just quietly stopped following the person.
 *
 * An erasure has the same failure mode with a worse consequence: a table added
 * next year and forgotten here would keep the resident's name after the council
 * had certified in writing that it was gone. So the plan is VALIDATED against
 * the catalogue on every build, and a customer-referencing table that this file
 * does not classify is a hard BLOCK on the erasure (rule UNCLASSIFIED_TABLE) —
 * not a warning, not a silent skip. The person who adds the table is the person
 * who has to decide what happens to it, and they find out immediately.
 *
 * Column names are validated the same way, against information_schema, so a
 * renamed column fails loudly instead of erasing nothing.
 *
 * -----------------------------------------------------------------------------
 * IRREVERSIBILITY
 *
 * Nothing here is a hash, an encryption or a reversible encoding of the original
 * value. A hash of a name that this same code can recompute is not erasure: with
 * the electoral roll and an afternoon you get the name back. Replacement values
 * are either FIXED (the same marker for everybody) or RANDOM (crypto random,
 * with no record kept of what they replaced). The old value is overwritten in
 * place and is not copied anywhere by this process — not into the request, not
 * into the plan, not into the job payload, not into the certificate.
 * ========================================================================== */

export type ErasureAction =
  | 'clear' | 'tombstone' | 'token' | 'redact' | 'sweep' | 'delete' | 'keep';

export interface PlanEntry {
  /** schema.table */
  entity: string;
  /** How a person would name this, on a screen and on a certificate. */
  label: string;
  action: ErasureAction;
  /**
   * Columns this decision applies to.
   *
   * On a `delete` entry the row itself is going, so these are not used to build
   * an UPDATE. They are used for two other things that matter just as much: the
   * audit scrub, which otherwise keeps a complete copy of the deleted row in
   * `old_data` — the third-party agent's name and email on a customer_contact
   * row survive the deletion of the row unless somebody names them — and the
   * preview, where they tell the reader what was IN the row that vanished.
   */
  columns?: string[];
  /**
   * A self-contained SQL predicate over `entity`, with $1 = the customer id.
   * Self-contained so the SAME string serves the count (preview) and the
   * UPDATE/DELETE (execution) — which is what makes them incapable of drifting
   * apart. The notification audience preview in this product shares one SQL
   * expression with the send for exactly this reason; there is no un-send, and
   * there is no un-erase either.
   */
  where: string;
  /** WHY. Shown in the preview and printed on the certificate. */
  reason: string;
  /** The named rule that governs this, when one does. */
  rule?: string;
  /**
   * An explicit SET clause, for the handful of columns whose replacement cannot
   * be derived from the action (unique columns needing a random token, a citext
   * cast, an enum-ish NOT NULL column with a specific neutral value).
   */
  set?: string;
  /**
   * Rows whose stored FILE must be removed from the attachment store as well as
   * the database. Names the (storage, key) columns to read BEFORE the row is
   * changed, because after the update there is nothing left pointing at the file.
   *
   * Honoured for `delete` (the row and its file both go) and for `clear` (the
   * row survives and its file does not — the venue certificate of currency is
   * the case that needs it).
   */
  files?: { storageCol: string; keyCol: string };
}

/** The fixed, non-identifying replacements. Same for every person, always. */
export const NOTICE = '[Erased under the Privacy and Personal Information Protection Act 1998 (NSW)]';
export const SWEEP_MARK = '[erased]';
export const REDACTED_JSON = '{"erased": true}';

/**
 * "IS THIS SENT COPY THIS PERSON'S?", written once and used by all three of the
 * sent-archive entries below.
 *
 * It used to be ONE test: is there a timeline row on the CUSTOMER file pointing
 * at this message. That is the common case and it is not the whole of it. An
 * email the council sends about a resident's rate assessment, their venue
 * booking or a due-date reminder is filed against THAT record, not against the
 * customer, so its archived copy carried the person's name and their address and
 * survived their erasure. The product's own post-erasure sweep is what found it,
 * which is the sweep working; the plan was what was wrong.
 *
 * So a message is this person's if EITHER the customer file points at it OR IT
 * WAS SENT TO THEM, at the address their own customer record carries.
 *
 * THE SHARED-MAILBOX CASE IS HANDLED RATHER THAN IGNORED. Two people at one
 * address is ordinary — a couple, a family, a company and its director — so a
 * message that some OTHER customer's timeline points at is left alone even
 * though it went to this address. Erasing one resident must not reach into
 * another's correspondence.
 *
 * AND IT STAYS STABLE BETWEEN PREVIEW AND EXECUTION, which is the invariant the
 * long note further down this file exists to protect. It reads
 * `property.communication` and `property.customer.email`: the first is emptied
 * by the entry immediately after these three, and the second by the customer
 * tombstone hundreds of lines below. Nothing before them touches either, so the
 * rows counted for the preview are the rows the execution deletes.
 */
const sentToPerson = (msg: string) => `(
        EXISTS (SELECT 1 FROM property.communication c_own
                 WHERE c_own.sent_message_id = ${msg}.id
                   AND c_own.entity_code = 'customer' AND c_own.record_id = $1)
        OR (COALESCE(btrim(${msg}.to_address), '') <> ''
            AND lower(btrim(${msg}.to_address)) IN (
              SELECT lower(btrim(cu_own.email)) FROM property.customer cu_own
               WHERE cu_own.id = $1 AND COALESCE(btrim(cu_own.email), '') <> '')
            AND NOT EXISTS (SELECT 1 FROM property.communication c_other
                             WHERE c_other.sent_message_id = ${msg}.id
                               AND c_other.entity_code = 'customer'
                               AND c_other.record_id <> $1)))`;

/**
 * The plan.
 *
 * `TOMBSTONE` in a `set` clause is replaced with the erasure's own tombstone
 * label (e.g. '[Erased resident ER-2026-0001]') before the SQL runs. It carries
 * the request number and nothing else, so the row can still be traced to the
 * decision that emptied it without carrying anything about the person.
 */
export function erasurePlan(): PlanEntry[] {
  return [
    // =======================================================================
    // 1. Records attached directly to the person
    // =======================================================================
    {
      entity: 'property.customer_contact', label: 'Related contacts (agents, power of attorney)', action: 'delete',
      columns: ['name', 'relationship', 'phone', 'email', 'notes'],
      where: 'customer_id = $1',
      reason: 'These are a THIRD PARTY\'s name, phone and email, held only because they acted for this resident. Once the resident\'s file is de-identified there is no purpose left for holding them, so the rows go entirely rather than being emptied.',
    },
    {
      entity: 'property.customer_direct_debit', label: 'Direct debit mandates', action: 'clear',
      columns: ['account_holder', 'bsb', 'bank_name', 'account_masked'],
      where: 'customer_id = $1',
      set: `account_holder = NULL, bsb = NULL, bank_name = NULL, account_masked = NULL, status = 'cancelled'`,
      reason: 'The mandate row survives as evidence that a debit authority existed and when it was cancelled. The account holder name and bank details go — a cancelled mandate needs no bank details, and they are the resident\'s, not the transaction\'s.',
    },

    // =======================================================================
    // 2. The resident app
    // =======================================================================
    {
      /* DEBTOR RULES ON BOOKINGS (BR-05). Whether a hirer is held or warned is
         a live control on future bookings, and a de-identified person has no
         future bookings to control; an override's reason is free text about
         them. Both go. The run history keeps what was done, by link only. */
      entity: 'property.venue_hirer_debt_status', label: 'Hirer held or warned for overdue invoices', action: 'delete',
      columns: ['state', 'overdue', 'oldest_days'],
      where: 'customer_id = $1',
      reason: 'A live control on the hirer\'s future bookings. Once the person is erased there is nothing left for it to control.',
    },
    {
      entity: 'property.venue_hirer_override', label: 'Overrides of the debtor rules on bookings', action: 'delete',
      columns: ['reason', 'expires_on'],
      where: 'customer_id = $1',
      reason: 'The reason an officer gave for letting this hirer book despite overdue invoices is free text about the person. The audit trail keeps that an override was made.',
    },
    {
      entity: 'property.portal_session', label: 'Resident app sessions', action: 'delete',
      columns: ['token_hash', 'user_agent'],
      where: 'account_id IN (SELECT id FROM property.portal_account WHERE customer_id = $1)',
      reason: 'A live session is a working key to the account. It is deleted first so the app stops working immediately rather than at the end of its fortnight.',
    },
    {
      entity: 'property.portal_account', label: 'Resident app login', action: 'token',
      columns: ['email', 'password_hash'],
      where: 'customer_id = $1',
      // email is UNIQUE and NOT NULL, so it needs a value, and it must be one
      // that can never collide and can never be delivered to. `.invalid` is
      // reserved by RFC 2606 exactly for this. The uuid is random, not derived
      // from the address it replaces.
      set: `email = ('erased-' || gen_random_uuid()::text || '@erased.invalid')::citext,
            password_hash = NULL, is_active = false, email_verified = false`,
      reason: 'The sign-in address and password hash are destroyed (a password hash is a credential the person may have reused elsewhere). The row survives as the record that an account existed.',
    },
    {
      entity: 'property.portal_email_verification', label: 'Email confirmations in progress', action: 'delete',
      columns: ['email', 'token_hash'],
      where: 'account_id IN (SELECT id FROM property.portal_account WHERE customer_id = $1)',
      reason: 'A confirmation in flight holds an email address the resident was proving, which on a change of address is one the council does not even hold yet, and a hashed code that would prove it. Neither is a record of anything the council decided. The row goes with the session above.',
    },
    {
      entity: 'property.portal_password_link', label: 'Emailed password links', action: 'delete',
      columns: ['sent_to', 'token_hash'],
      where: 'account_id IN (SELECT id FROM property.portal_account WHERE customer_id = $1)',
      reason: 'A link an officer emailed so the resident could choose a password holds the address it went to and a hash of a token that sets a password. Neither is a record of anything the council decided, and a live link after an erasure would still set a password on an account that should no longer exist.',
    },
    {
      entity: 'property.portal_recovery_code', label: 'Resident app recovery codes', action: 'delete',
      columns: ['code_hash'],
      where: 'account_id IN (SELECT id FROM property.portal_account WHERE customer_id = $1)',
      reason: 'A recovery code is a written-down credential that signs somebody in. The account above is deactivated and its password hash destroyed, so these are already inert, and a credential left lying about after an erasure request is still a credential left lying about.',
    },
    {
      entity: 'property.portal_account_event', label: 'Resident app security history', action: 'redact',
      columns: ['email', 'ip', 'user_agent'],
      where: 'account_id IN (SELECT id FROM property.portal_account WHERE customer_id = $1)',
      set: 'email = NULL, ip = NULL, user_agent = NULL',
      /* THE ROW SURVIVES AND THE PERSON DOES NOT, and the split is the point.
         This log exists to answer the questions a council is asked long after
         the fact: was that address ever verified, when did two-factor go on,
         who reset it, did somebody re-authenticate before the bank details
         changed. Deleting it on an erasure request would destroy the council's
         own record that it acted properly, at the request of the one person it
         is about. What the log does NOT need in order to answer any of those is
         the address, the network address or the handset: those are the
         resident, and they go. The event, its time and the link to the
         tokenised account stay. */
      reason: 'The council\'s record that a sign-in, a lock-out or a two-factor reset happened is evidence it acted properly, and is kept. The email address, the network address and the device it came from are the resident, and are destroyed. Nothing the resident typed was ever in this table.',
    },
    {
      entity: 'platform.push_subscription', label: 'Push notification devices', action: 'delete',
      columns: ['endpoint', 'endpoint_hash', 'p256dh', 'auth', 'device_label'],
      where: 'customer_id = $1',
      reason: 'A push endpoint identifies a specific browser on a specific device, and the stored keys can encrypt a message to it. There is nothing to keep.',
    },
    {
      entity: 'platform.push_device', label: 'Council app installations (Apple / Google)', action: 'delete',
      columns: ['token', 'token_hash', 'installation_id', 'device_label', 'bundle_id', 'app_version'],
      where: 'customer_id = $1',
      reason: 'The same thing one step further: an APNs or FCM device token identifies a specific INSTALLATION of the council\'s app on a specific handset, and anyone holding it together with the council\'s Apple key can put a notification on that person\'s lock screen. `installation_id` is the app\'s own value for that installation. None of it is a record of anything the council did; there is nothing to keep.',
    },
    {
      entity: 'property.cc_call', label: 'Phone calls with the resident', action: 'clear',
      columns: ['ani', 'ani_digits', 'wrap_up'],
      where: 'customer_id = $1',
      set: `ani = NULL, ani_digits = NULL, wrap_up = NULL, customer_id = NULL`,
      reason: 'That a call happened, on which queue and how long it took, stays for the contact centre\'s reporting. The number it came from, the wrap-up note and the link to the resident are removed.',
    },
    {
      entity: 'property.search_document', label: 'Search index entries for the resident\'s records', action: 'delete',
      columns: ['title', 'body'],
      where: `(entity = 'service_request' AND record_id IN (SELECT id FROM property.service_request WHERE customer_id = $1))
           OR (entity = 'complaint' AND record_id IN (SELECT id FROM property.complaint WHERE customer_id = $1))
           OR (entity = 'attachment' AND parent_entity = 'customer' AND parent_id = $1)`,
      reason: 'The search index holds a copy of the text of the resident\'s requests and complaints. The copy is removed; the index is rebuilt from the de-identified records in the background.',
    },
    {
      entity: 'property.ai_audit_log', label: 'AI prompts and responses about the resident', action: 'delete',
      columns: ['prompt', 'response'],
      where: 'customer_id = $1',
      reason: 'A prompt sent to the council\'s AI provider can quote the resident\'s own words. The log exists to show what was sent; for an erased resident it is removed.',
    },
    {
      entity: 'property.sr_triage', label: 'Triage summaries of the resident\'s requests', action: 'sweep',
      columns: ['summary'],
      where: 'request_id IN (SELECT id FROM property.service_request WHERE customer_id = $1)',
      reason: 'A one-line summary of the request, swept for anything that names the resident. What was suggested and accepted stays for reporting.',
    },
    {
      entity: 'property.assistant_message', label: 'What the resident said to the assistant, and its answers', action: 'delete',
      columns: ['text', 'sources'],
      where: 'conversation_id IN (SELECT id FROM property.assistant_conversation WHERE customer_id = $1)',
      reason: 'A chat is the resident\'s own words about themselves and their property. It is a log, not a record of a decision; for an erased resident it is removed. Any request it lodged is a record of its own, handled with the requests.',
    },
    {
      entity: 'property.assistant_conversation', label: 'The resident\'s conversations with the assistant', action: 'clear',
      columns: ['customer_id', 'state', 'handoff_note'],
      where: 'customer_id = $1',
      set: `customer_id = NULL, state = '{}'::jsonb, handoff_note = NULL`,
      reason: 'That a conversation happened, and whether it was handed to a person, stays for reporting. The link to the resident, anything it was waiting on and the officer\'s note are removed.',
    },
    {
      entity: 'property.inbound_email', label: 'Emails the resident sent to a council mailbox', action: 'clear',
      columns: ['from_address', 'from_name', 'subject'],
      where: 'customer_id = $1',
      set: `from_address = NULL, from_name = NULL, subject = NULL, customer_id = NULL`,
      reason: 'The log of what became of each email stays, so the mailbox\'s handling can still be shown. Who sent it and what they called it are removed; the email itself is in the communications, handled with them.',
    },
    {
      entity: 'property.social_message', label: 'Social media messages the resident sent or was sent', action: 'clear',
      columns: ['customer_id', 'sender_id', 'sender_name', 'body', 'conversation_id'],
      where: 'customer_id = $1',
      set: `customer_id = NULL, sender_id = NULL, sender_name = NULL, body = NULL, conversation_id = NULL`,
      reason: 'The log of what became of each message stays, so the channel\'s handling can still be shown. Who sent it, their account on the platform and the words are removed; the message is also a communication, handled with them.',
    },
    {
      entity: 'property.social_identity', label: 'The resident\'s social media account, as matched to them', action: 'delete',
      columns: ['sender_id', 'customer_id'],
      where: 'customer_id = $1',
      reason: 'The link between the resident and their account on a platform is held only to match their next message to them. Once their file is de-identified there is no purpose left for it, so it goes entirely.',
    },
    {
      entity: 'property.sr_survey', label: 'Survey answers the resident gave after a request', action: 'clear',
      columns: ['answers', 'customer_id', 'nonce'],
      where: 'customer_id = $1',
      set: `answers = CASE WHEN answers IS NULL THEN NULL ELSE answers - 'comments' END, customer_id = NULL, nonce = NULL`,
      reason: 'The scores stay, without the resident, so the survey report still adds up. Any comment they wrote, the link to them and any unused survey link are removed.',
    },
    {
      entity: 'property.sr_survey_followup', label: 'Follow ups of the resident\'s low survey scores', action: 'sweep',
      columns: ['note'],
      where: 'request_id IN (SELECT id FROM property.service_request WHERE customer_id = $1)',
      reason: 'The team leader\'s note on what was done, swept for anything that names the resident. That the follow up happened stays.',
    },
    {
      entity: 'property.kb_article_feedback', label: 'Feedback the resident gave on help articles', action: 'clear',
      columns: ['comment', 'customer_id'],
      where: 'customer_id = $1',
      set: `comment = NULL, customer_id = NULL`,
      reason: 'Whether an article helped stays as a count. The comment and the link to the resident are removed.',
    },
    {
      entity: 'property.complaint', label: 'Complaints, compliments and suggestions', action: 'clear',
      columns: ['contact_name', 'contact_email', 'contact_phone'],
      where: 'customer_id = $1',
      set: `contact_name = NULL, contact_email = NULL, contact_phone = NULL`,
      reason: 'KEPT, de-identified. A complaint, its outcome, its findings and its improvement actions are the council\'s record of how it handled a complaint about itself, which an oversight body may ask for. The contact details written on it are removed.',
    },
    {
      entity: 'property.complaint', label: 'What the resident wrote in a complaint', action: 'sweep',
      columns: ['subject', 'description', 'findings', 'remedy', 'referral_note'],
      where: 'customer_id = $1',
      reason: 'The resident\'s own words, and the officer\'s findings about them, are swept for anything that names the resident. The complaint itself survives as above.',
    },
    {
      entity: 'property.complaint_note', label: 'Notes on the resident\'s complaints', action: 'sweep',
      columns: ['body'],
      where: 'complaint_id IN (SELECT id FROM property.complaint WHERE customer_id = $1)',
      reason: 'The conversation on a complaint is part of how it was handled and stays; the text is swept for anything that names the resident.',
    },
    {
      entity: 'property.letter_sent', label: 'Letters and templated emails sent', action: 'clear',
      columns: ['to_address'],
      where: 'customer_id = $1',
      set: `to_address = NULL, customer_id = NULL`,
      reason: 'The record that a letter went, from which template, stays with the record it was sent from. The address it went to, and the link to the resident, are removed. The PDF copy is a document on that record and is handled with the record\'s documents.',
    },
    {
      entity: 'property.portal_feedback', label: 'App feedback', action: 'sweep',
      columns: ['message'],
      where: 'customer_id = $1',
      reason: 'The rating and category survive so the council keeps the signal about its own app; the resident\'s own words are swept for anything that names them.',
    },
    {
      entity: 'property.portal_property_link', label: 'Properties the resident linked in the app', action: 'delete',
      columns: ['property_id', 'relationship', 'rates_assessment_id', 'staff_note', 'end_reason'],
      where: 'customer_id = $1',
      reason: 'A link the resident made themselves is their own statement of where they live or what they own, not the council\'s record of ownership (that is property_role, kept below). Once the person is erased it says nothing the council needs, so the rows go, and their history (portal_property_link_event) goes with them by cascade.',
    },
    {
      entity: 'property.concession_claim', label: 'Pensioner concession claims sent from the app', action: 'redact',
      columns: ['card_number', 'holder_name', 'decision_note'],
      where: 'customer_id = $1',
      set: `card_number = NULL, holder_name = NULL, decision_note = NULL, card_expiry = NULL`,
      reason: 'The claim carried the resident\'s concession card number and the name on it. That the council granted or declined a concession, and when, survives; the card does not.',
    },
    {
      entity: 'property.portal_property_claim', label: 'Property claims lodged in the app', action: 'redact',
      columns: ['address_text', 'assessment_ref', 'note', 'review_note'],
      where: 'customer_id = $1',
      set: `address_text = NOTICE_LIT, assessment_ref = NULL, note = NULL, review_note = NULL`,
      reason: 'The claim recorded the resident\'s home address and their explanation of why it was theirs. The decision and its date survive; the address and the words do not.',
    },

    // =======================================================================
    // 3. Property, rates and the money — the transactions that must survive
    // =======================================================================
    {
      entity: 'property.property_role', label: 'Property ownership / tenancy history', action: 'keep',
      where: 'customer_id = $1',
      rule: 'PROPERTY_OWNERSHIP_CURRENT',
      reason: 'KEPT. The link now points at an erased record, so it no longer says who owned the land — but the ownership history itself is part of the property register and of the rate record the Local Government Act 1993 s.602 requires. Land-title dealing references are public record.',
    },
    {
      entity: 'property.rate_assessment', label: 'Rate assessments', action: 'sweep',
      columns: ['notes'],
      where: 'ratepayer_customer_id = $1',
      rule: 'RATES_RECORD_STATUTORY',
      reason: 'KEPT, de-identified. The assessment, its valuation, its balance and its history are the rate record. The ratepayer link now points at an erased record; officer notes are swept for anything naming the person.',
    },
    {
      entity: 'property.rate_assessment', label: 'Concession card on a rate assessment', action: 'clear',
      columns: ['concession_holder', 'concession_card_number'],
      where: 'ratepayer_customer_id = $1',
      rule: 'RATES_RECORD_STATUTORY',
      set: 'concession_holder = NULL, concession_card_number = NULL',
      reason: 'The card holder\'s name and card number recorded for a WA rebate. The rebate itself, the card type and the entitlement date stay with the rate record; the person\'s name and card number go.',
    },
    {
      entity: 'property.wa_rebate_claim_line', label: 'Rebate claim lines sent to the State', action: 'clear',
      columns: ['holder_name', 'card_number'],
      where: 'assessment_id IN (SELECT id FROM property.rate_assessment WHERE ratepayer_customer_id = $1)',
      rule: 'FINANCIAL_RECORD_RETAINED',
      set: 'holder_name = NULL, card_number = NULL',
      reason: 'KEPT, de-identified. A claim line is the council\'s claim on the State and its amounts, dates and response stay with the claim. The name and card number it was made on go.',
    },
    {
      entity: 'property.elector_claim', label: 'Elector eligibility claims', action: 'clear',
      columns: ['claimant_name', 'residential_address', 'postal_address'],
      where: 'customer_id = $1',
      rule: 'PUBLIC_OFFICE_RECORD',
      set: "claimant_name = NULL, residential_address = NULL, postal_address = NULL, status = CASE WHEN status IN ('received','accepted') THEN 'ceased' ELSE status END, ceased_on = COALESCE(ceased_on, current_date), ceased_reason = COALESCE(ceased_reason, 'Personal information erased')",
      reason: 'KEPT, de-identified. That a claim on the property was made and decided stays as the record of the roll; the claimant\'s name and addresses go, and a live claim ceases, because a roll entry without a person is no entry.',
    },
    {
      entity: 'property.rate_refund_request', label: 'Rates refund requests', action: 'clear',
      columns: ['bank_bsb', 'bank_account', 'bank_account_name', 'verification_note'],
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      set: 'bank_bsb = NULL, bank_account = NULL, bank_account_name = NULL, verification_note = NULL',
      reason: 'KEPT, de-identified. The request, its amount, who verified and approved it and the AP bill it raised stay with the rate record. The bank account it named and any note about checking it go; the creditor record is erased in its own right.',
    },
    {
      entity: 'property.rate_receipt', label: 'Rates receipts', action: 'clear',
      columns: ['card_type', 'card_last4'],
      where: `paid_by_customer_id = $1
              OR assessment_id IN (SELECT id FROM property.rate_assessment WHERE ratepayer_customer_id = $1)`,
      rule: 'FINANCIAL_RECORD_RETAINED',
      set: 'card_type = NULL, card_last4 = NULL',
      // This is the case the whole design exists for. The receipt number, the
      // amount, the date, the tender type, the GL journal it posted to and the
      // balance it left behind ALL survive untouched — the receipt is a financial
      // record with statutory retention and it appears in a reconciled ledger.
      // What goes is the card type and last four digits: those describe the
      // person's payment instrument, and reconciliation works off the receipt
      // number, the gateway reference and the amount, never off the last four.
      reason: 'KEPT — this is the transaction the erasure is designed to preserve. Receipt number, amount, date, tender type and the general-ledger posting are untouched. Only the payment-card type and last four digits are removed.',
    },
    {
      entity: 'property.ar_debtor', label: 'Sundry debtor account', action: 'tombstone',
      columns: ['name', 'email', 'phone', 'abn', 'postal_line1', 'postal_line2',
                'postal_suburb', 'postal_state', 'postal_postcode', 'notes'],
      where: 'customer_id = $1',
      set: `name = TOMBSTONE, email = NULL, phone = NULL, abn = NULL, postal_line1 = NULL,
            postal_line2 = NULL, postal_suburb = NULL, postal_state = NULL, postal_postcode = NULL,
            notes = NULL`,
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'A second copy of the person\'s identity, kept for invoicing. The debtor number and the balance survive because invoices and the ledger cite them; the name and contact details are removed.',
    },
    {
      /* Migration 0473. A council service record (a licence, an account, a
         booking, a membership) is the council's record of what it granted or
         charged and when: a licence register and a billing history. The row
         survives; the person's own answers on it (the details they typed, such
         as a child's name or an emergency contact) are redacted, and the
         council's free-text notes and decision note are swept of the person's
         identifiers. */
      entity: 'property.csvc_record', label: 'Council service records (licences, accounts, bookings, memberships)', action: 'redact',
      columns: ['details'],
      where: 'customer_id = $1',
      set: `details = '${REDACTED_JSON}'::jsonb`,
      reason: 'KEPT, the answers redacted. The record of what the council granted or charged, for how long and on which invoice is a licensing and financial record that survives. The answers the person gave on the application are replaced, because they are about the person rather than about the grant.',
    },
    {
      entity: 'property.csvc_record', label: 'Notes on council service records', action: 'sweep',
      columns: ['notes', 'decision_note'],
      where: 'customer_id = $1',
      reason: 'KEPT, swept. Why an application was approved or declined is the accountability record for a decision; the sentences survive with the person\'s name, address and contact details cut out of them.',
    },
    {
      /* Migration 0489. Requests whose reasons can be personal: once decided,
         the name and the reasons go; what was decided stays with the record it
         changed (the customer flag, the assessment, the property's bins). */
      entity: 'property.personal_info_request', label: 'Personal information requests', action: 'clear',
      columns: ['applicant_name', 'detail', 'wanted_change', 'registers', 'response'],
      where: `customer_id = $1 AND status IN ('completed','declined','withdrawn')`,
      set: `applicant_name = '[erased]', detail = '[erased]', wanted_change = NULL, registers = NULL, response = NULL`,
      reason: 'What a person asked about themselves, and the answer, go once it is finished; the fact of a request stays as the council\'s record of handling it.',
    },
    {
      entity: 'property.nature_strip_assistance', label: 'Nature strip mowing help', action: 'clear',
      columns: ['applicant_name', 'reason'],
      where: `customer_id = $1 AND status IN ('declined','ended','withdrawn')`,
      set: `applicant_name = '[erased]', reason = '[erased]'`,
      reason: 'The reason a household needs help can be about health; once the help is over or was not given, the name and the reasons go.',
    },
    {
      entity: 'property.rate_rebate_application', label: 'Rate rebate applications', action: 'clear',
      columns: ['applicant_name', 'card_number', 'organisation_purpose'],
      where: `customer_id = $1 AND status IN ('declined','withdrawn')`,
      set: `applicant_name = '[erased]', card_number = NULL, organisation_purpose = NULL`,
      reason: 'An application that did not lead to a rebate holds a card number and reasons with no further use. An approved one stays as the basis of the rebate on the assessment.',
    },
    {
      entity: 'property.waste_bin_request', label: 'Bin requests', action: 'clear',
      columns: ['applicant_name', 'reason'],
      where: `customer_id = $1 AND status IN ('delivered','declined','withdrawn')`,
      set: `applicant_name = '[erased]', reason = NULL`,
      reason: 'The bins themselves stay with the property; the household\'s name and reasons on a finished request go.',
    },
    {
      entity: 'property.fire_safety_time_request', label: 'Fire safety time requests', action: 'keep',
      where: 'customer_id = $1',
      rule: 'PUBLIC_OFFICE_RECORD',
      reason: 'KEPT. Part of the enforcement record for a building: an extension or a stay explains why a statement or a penalty notice moved.',
    },
    {
      entity: 'property.permit_inspection', label: 'Final inspections asked for in the app', action: 'keep',
      where: 'requested_by_customer = $1',
      rule: 'PUBLIC_OFFICE_RECORD',
      reason: 'KEPT. The inspection and any certificate of compliance belong to the approval and the land; the link to the person who asked points at an erased record.',
    },
    {
      entity: 'property.rate_dispute', label: 'Rating category applications and rate disputes', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A change of rating category changed what was charged on the assessment and can be reviewed; it is part of the rate record.',
    },
    {
      /* Migration 0486. An animal change request is part of the animal's
         register history; an assisted bin service is a service record whose
         reasons can be personal and go once it is over. */
      entity: 'property.animal_request', label: 'Animal change requests', action: 'clear',
      columns: ['note', 'new_owner_email'],
      where: `customer_id = $1 AND status <> 'lodged' AND status <> 'awaiting_new_owner'`,
      set: `note = NULL, new_owner_email = NULL`,
      reason: 'The change itself is in the animal register; the owner\'s note and the email they typed for the new owner go once it is finished.',
    },
    {
      entity: 'property.waste_assisted_service', label: 'Assisted bin services', action: 'clear',
      columns: ['applicant_name', 'reason', 'bin_location'],
      where: `customer_id = $1 AND status IN ('declined','ended','withdrawn')`,
      set: `applicant_name = '[erased]', reason = '[erased]', bin_location = NULL`,
      reason: 'The reason a household needs help can be personal; once the service is over or was not given, the name and the reasons go.',
    },
    {
      /* Migration 0485. A speaker registration is part of the meeting record
         once the meeting has dealt with it; a claim and an impounded item sit
         on money paid or received; a volunteer application that was accepted
         became a register entry (the register has its own rules); a plaque
         nomination's decision stays, the nominator's words go. */
      entity: 'property.gov_speaker', label: 'Registrations to speak at a meeting', action: 'clear',
      columns: ['speaker_name', 'organisation', 'summary'],
      where: `customer_id = $1 AND status IN ('declined','withdrawn','did_not_attend')`,
      set: `speaker_name = '[erased]', organisation = NULL, summary = '[erased]'`,
      reason: 'A speaker who addressed the meeting is in its minutes, a public record; a registration that never reached the meeting has its name and words cleared.',
    },
    {
      entity: 'property.council_claim', label: 'Claims against the council', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A claim, its investigation and any amount paid on it are a financial and legal record the council and its insurer must keep.',
    },
    {
      /* Community grants (build 42). The person is a member of a community
         organisation; the application, award and reports are the organisation's
         dealings with the council over public money. The membership goes; the
         grant record stays with the person de-identified. */
      entity: 'property.cgrant_org_member', label: 'Membership of a community organisation in the app', action: 'delete',
      columns: ['invited_email'],
      where: 'customer_id = $1',
      reason: 'The person stops being a member of the organisation in the app. The organisation and its grants are not theirs to erase.',
    },
    {
      entity: 'property.cgrant_application', label: 'Community grant applications they worked on', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A grant application is the organisation\'s request for public money and is part of the council\'s record of how it spent it. The link to the person is to an erased record.',
    },
    {
      entity: 'property.cgrant_award', label: 'Community grant agreements they accepted', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A funding agreement and the payments on it are financial records.',
    },
    {
      entity: 'property.cgrant_report', label: 'Community grant reports and acquittals they sent', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. An acquittal accounts for public money and is a financial record.',
    },
    {
      /* Sportsground seasonal allocation (build 43). The club's application is the
         club's; the person is its contact. Their contact details go, the club's
         application and the bookings it became stay. */
      entity: 'property.sg_application', label: 'Seasonal sportsground applications they made for a club', action: 'clear',
      columns: ['contact_name', 'contact_phone', 'contact_email'],
      where: 'customer_id = $1',
      set: `contact_name = NULL, contact_phone = NULL, contact_email = NULL, customer_id = NULL`,
      reason: 'The club keeps its application and its seasonal bookings; the person stops being its contact on it.',
    },
    {
      /* Library loans (build 43). The loan history of equipment is the library's
         stock record; who borrowed it goes. */
      entity: 'property.library_loan', label: 'Library equipment loans and requests', action: 'clear',
      columns: ['member_mask', 'notes'],
      where: 'customer_id = $1',
      set: `member_mask = NULL, notes = NULL, customer_id = NULL, status = CASE WHEN status IN ('waitlisted','reserved') THEN 'cancelled' ELSE status END`,
      reason: 'The item\'s loan history stays as a stock record; the borrower is removed and anything waiting is cancelled.',
    },
    {
      entity: 'property.library_check', label: 'Library membership checks', action: 'delete',
      columns: ['member_mask'],
      where: 'customer_id = $1',
      reason: 'A record that a member number was checked has no purpose once the person is erased.',
    },
    {
      /* Survey invitations (build 44). Who was asked and at what address goes;
         the count of invitations, which is what the response rate is worked
         out from, stays. */
      entity: 'property.svy_invitation', label: 'Survey invitations they were sent', action: 'clear',
      columns: ['to_address'],
      where: 'customer_id = $1',
      set: `to_address = NULL, customer_id = NULL, source_id = NULL`,
      reason: 'The survey keeps the number of people it invited, for its response rate; the person and their address are removed.',
    },
    {
      /* Signed-in survey responses (build 44). The answers stay in the results,
         as an anonymous response would; the person and the record it was about
         are taken off. An anonymous survey never held either. */
      entity: 'property.svy_response', label: 'Survey responses kept with their account', action: 'clear',
      columns: ['customer_id'],
      where: 'customer_id = $1',
      set: `customer_id = NULL, source_id = NULL`,
      reason: 'The answers stay in the survey results without a name, as on an anonymous survey; the link to the person and to their request or booking is removed.',
    },
    {
      entity: 'property.volunteer_application', label: 'Volunteer applications', action: 'clear',
      columns: ['email', 'phone', 'availability', 'experience', 'checks_held'],
      where: `customer_id = $1 AND status <> 'lodged'`,
      set: `email = NULL, phone = NULL, availability = '[erased]', experience = NULL, checks_held = NULL`,
      reason: 'Once decided, the contact details and what the person wrote go; an accepted volunteer is on the volunteer register, which is handled on its own.',
    },
    {
      entity: 'property.plaque_nomination', label: 'Plaque nominations', action: 'clear',
      columns: ['nominator_name', 'connection'],
      where: `customer_id = $1 AND status <> 'lodged'`,
      set: `nominator_name = '[erased]', connection = NULL`,
      reason: 'The decision and the citation stay with the plaque; the nominator and their stated connection go once decided.',
    },
    {
      entity: 'property.impounded_item', label: 'Impounded articles and vehicles', action: 'keep',
      where: 'owner_customer_id = $1 OR claimed_by_customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. The impounding register, the release and the fee paid are a statutory and financial record.',
    },
    {
      entity: 'property.vehicle_surrender', label: 'Vehicle surrenders', action: 'keep',
      where: 'customer_id = $1',
      rule: 'LEGAL_INSTRUMENT_PARTY',
      reason: 'KEPT. The owner\'s signing over of a vehicle is the council\'s authority for taking and disposing of it.',
    },
    {
      /* Migration 0484. A certificate order sits on an invoice and the
         certificate issued; an information access application and its decision
         are a statutory record the council reports on; a street numbering
         request's allocation stays with the property, the person's words go. */
      entity: 'property.certificate_order', label: 'Certificate and map orders', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. An order is part of the invoice paid for it and the certificate issued on it, which are financial and certificate records.',
    },
    {
      entity: 'property.gipa_application', label: 'Information access applications', action: 'keep',
      where: 'customer_id = $1',
      rule: 'PUBLIC_OFFICE_RECORD',
      reason: 'KEPT. An access application, its decision and any review are the record of how the council exercised a statutory function, which it reports on each year.',
    },
    {
      entity: 'property.address_request', label: 'Street numbering requests', action: 'clear',
      columns: ['applicant_name', 'reason'],
      where: `customer_id = $1 AND status <> 'lodged'`,
      set: `applicant_name = '[erased]', reason = '[erased]'`,
      reason: 'The allocation stays with the property as part of the address register; the name and the words the person wrote go once it is decided.',
    },
    {
      /* Migration 0483. A review of determination is part of the approval's
         decision record; the person's own words go once it is decided. A bond
         claim sits on a trust holding and its refund, which are financial. */
      entity: 'property.permit_review', label: 'Review of determination', action: 'clear',
      columns: ['requested_by_name', 'grounds'],
      where: `customer_id = $1 AND status <> 'lodged'`,
      set: `requested_by_name = '[erased]', grounds = '[erased]'`,
      reason: 'The review and its decision stay with the approval as its decision record; the name and the grounds the person wrote go once it is decided.',
    },
    {
      entity: 'property.bond_claim', label: 'Bond refund claim', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A bond claim is part of the trust holding and the refund paid on it, which are financial records.',
    },
    {
      /* Migration 0482. Lighterage, the airport and radio advertising: each
         is a service charged to the customer. */
      entity: 'property.ltr_consignment', label: 'Lighterage consignment', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A consignment is the record of cargo handled across the wharf and of the charge raised for it.',
    },
    {
      entity: 'property.air_movement', label: 'Aircraft movement', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A landing is the aerodrome\'s movement record and the basis of the landing and parking charges.',
    },
    {
      entity: 'property.radio_booking', label: 'Radio advertising booking', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A booking is the record of advertisements broadcast and charged.',
    },
    {
      /* Migration 0481. Council enterprise sales from stock. A trade account
         and its sales are the trading record; an order not yet collected is
         about the person and goes. */
      entity: 'property.ent_trade_account', label: 'Enterprise trade account', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A trade account carries the sales charged on it and the statements raised, which are financial records.',
    },
    {
      entity: 'property.ent_sale', label: 'Enterprise sale', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A sale is the record of stock issued from a council store and charged, and is part of the stores and the ledger.',
    },
    {
      entity: 'property.ent_order', label: 'Order for collection', action: 'clear',
      columns: ['customer_name', 'note'],
      where: 'customer_id = $1',
      set: `customer_name = '[erased]', note = NULL, status = CASE WHEN status IN ('placed','ready') THEN 'cancelled' ELSE status END, status_note = CASE WHEN status IN ('placed','ready') THEN 'Cancelled on erasure' ELSE status_note END`,
      reason: 'An order is about the person who placed it. One collected is kept as its sale; an open one is cancelled, and the name and note go.',
    },
    {
      /* Migration 0480. Workers compensation. An employer's registration and
         policies are its premium record; a claim is the worker's compensation
         record and must be kept while it is open and as the payments' basis. */
      entity: 'property.wc_employer', label: 'Workers compensation employer', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. The employer registration carries the policy years, premiums charged and adjustments, which are financial records.',
    },
    {
      entity: 'property.wc_claim', label: 'Workers compensation claim', action: 'keep',
      where: 'worker_customer_id = $1',
      rule: 'WORKERS_COMP_CLAIM',
      reason: 'KEPT. A claim, its decision and the payments made on it are the compensation record. While it is open it is being administered for the worker; afterwards it is the basis of payments made.',
    },
    {
      /* Migration 0479. Business names and liquor licences. A business name and
         a liquor licence are public registers of who holds what. */
      entity: 'property.biz_name_holder', label: 'Business name holder', action: 'keep',
      where: 'customer_id = $1',
      rule: 'REGISTERED_BUSINESS_NAME',
      reason: 'KEPT. The business name register says who holds each name. While the name is registered the holder is the register entry; afterwards the record remains as the history of who held it. The link now points at an erased record.',
    },
    {
      entity: 'property.liq_licence', label: 'Liquor licence', action: 'keep',
      where: 'customer_id = $1',
      rule: 'LIQUOR_LICENCE_IN_FORCE',
      reason: 'KEPT. A liquor licence, its conditions and inspections are the licensing record. While it is in force it is an authority granted to the licensee; afterwards it remains as the history of who was licensed.',
    },
    {
      entity: 'property.liq_nominee', label: 'Liquor licence nominee', action: 'keep',
      where: 'customer_id = $1',
      rule: 'LIQUOR_LICENCE_IN_FORCE',
      reason: 'KEPT. The approved manager of a licensed premises is part of the licensing record, and a current nominee is the person answerable for the premises.',
    },
    {
      /* Migration 0478. Driver licences and photo identity cards. A licence is
         an authority granted to a named person and enforceable against them
         while it runs; tests, demerit points and suspensions are its record. */
      entity: 'property.dl_licence', label: 'Driver licence', action: 'keep',
      where: 'customer_id = $1',
      rule: 'DRIVER_LICENCE_IN_FORCE',
      reason: 'KEPT. A driver licence and its classes, demerit points and suspensions are the licensing record. While the licence is in force it is an authority granted to the person; afterwards the record remains as the history of who was licensed. The link now points at an erased record.',
    },
    {
      entity: 'property.dl_test', label: 'Driving and eyesight tests', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. The tests a licence class was granted on are the evidence for the grant, and each test was a paid service.',
    },
    {
      entity: 'property.photo_id_card', label: 'Photo identity card', action: 'clear',
      columns: ['poi_documents'],
      where: 'customer_id = $1',
      set: `poi_documents = '[erased]', status = CASE WHEN status = 'current' THEN 'cancelled' ELSE status END`,
      reason: 'The card record (number, dates, versions) survives as the record of what was issued; the list of identity documents sighted is about the person and goes, and a current card is cancelled.',
    },
    {
      /* Migration 0477. The motor vehicle registry: who operated a vehicle and
         when, and what was paid, is a registration and financial record. */
      entity: 'property.mv_owner', label: 'Registered operator of a vehicle', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. Who was the registered operator of a vehicle, from and to, is the registry record (it answers who was responsible for the vehicle on a day). The link now points at an erased record.',
    },
    {
      entity: 'property.mv_registration', label: 'Vehicle registrations paid', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A period of registration, its fee and any refund are a financial record.',
    },
    {
      /* Migration 0476. The land titles register. Who holds a title is the
         register itself: a public record of title the council keeps by law,
         and a holding is ended only by a registered dealing. */
      entity: 'property.land_title_proprietor', label: 'Registered proprietor of a land title', action: 'keep',
      where: 'customer_id = $1',
      rule: 'REGISTERED_PROPRIETOR',
      reason: 'KEPT. The register of title records who held each title and by which dealing. While the person holds a title they cannot be erased (see the rule); once a later dealing ends the holding, the history row remains as part of the register, as a land title register does. The link to the customer record now points at an erased record.',
    },
    {
      entity: 'property.land_dealing', label: 'Land title dealings lodged', action: 'keep',
      where: 'lodged_by_customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A dealing lodged for registration, and its fee, is part of the register of title and a financial record. The link to the lodger now points at an erased record; the lodger name typed on the dealing is a party to a legal instrument and stays with it.',
    },
    {
      entity: 'property.land_title_interest', label: 'Interests registered on a land title (as the party)', action: 'keep',
      where: 'party_customer_id = $1',
      rule: 'LEGAL_INSTRUMENT_PARTY',
      reason: 'KEPT. A registered mortgage, lease, caveat or easement names its party as part of the register of title.',
    },
    {
      entity: 'property.land_title_search', label: 'Land title searches asked for', action: 'clear',
      columns: ['requester_name', 'purpose'],
      where: 'requested_by_customer_id = $1',
      set: `requester_name = '[erased]', purpose = NULL`,
      reason: 'The search, its certificate and its fee survive as the record of what the register said and when. Who asked, and why, is about the person, not the register, and goes.',
    },
    {
      /* Migration 0475. Applications from the resident app (an animal, a pool,
         a business, a building). Once decided the record lives in its module,
         which has its own row in this plan; the application keeps only what
         was decided and when. */
      entity: 'property.resident_application', label: 'Applications made in the resident app', action: 'redact',
      columns: ['details', 'address_text'],
      where: 'customer_id = $1',
      set: `details = '${REDACTED_JSON}'::jsonb, address_text = CASE WHEN address_text IS NULL THEN NULL ELSE '[redacted]' END`,
      reason: 'KEPT, the answers redacted. That an application was made, what kind, and whether and when it was approved or declined is the accountability record for a decision. What the person typed (the animal, the business, the address) is about the person, and anything kept is in the register the application created.',
    },
    {
      entity: 'property.resident_application', label: 'Decision notes on applications made in the resident app', action: 'sweep',
      columns: ['decision_note'],
      where: 'customer_id = $1',
      reason: 'KEPT, swept. Why an application was declined is the accountability record for the decision; the sentences survive with the person\'s name, address and contact details cut out of them.',
    },
    {
      /* Migration 0345. Money held in trust is the person's money, and the
         record of holding it and giving it back is a financial record. */
      entity: 'property.trust_holding', label: 'Money held in trust', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A bond, deposit or other money the council holds for the person, and what became of it, is a financial record. The link now points at an erased record; the amounts, dates and outcome survive.',
    },
    {
      /* Migration 0342. The creditor is the council's own record of whom it
         paid: bills, payments and the TPAR report cite it, and its bank details
         are how the council paid. Erasing a resident does not unwind that. */
      entity: 'property.ap_creditor', label: 'Supplier (creditor) record', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A creditor is the council\'s record of a supplier it paid, cited by bills, payments and the taxable payments report. The link now points at an erased record; the creditor\'s own name and details stay as the financial record requires.',
    },
    {
      /* Migration 0342. An employee record is an employment record the council
         must keep (Fair Work Act 2009 s 535 and the Regulations, seven years),
         and it is not something a resident erasure reaches. */
      entity: 'property.employee', label: 'Employee record', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. An employee record is an employment and payroll record the council must keep for seven years. The link now points at an erased record; the employee record itself is untouched.',
    },
    {
      entity: 'property.ar_invoice', label: 'Sundry invoices', action: 'sweep',
      columns: ['description'],
      where: 'debtor_id IN (SELECT id FROM property.ar_debtor WHERE customer_id = $1)',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. Invoice numbers, amounts and balances are financial records. The free-text description is swept in case it names the person.',
    },
    {
      entity: 'property.ar_transaction', label: 'Sundry debtor transactions', action: 'sweep',
      columns: ['reference', 'narration'],
      where: 'debtor_id IN (SELECT id FROM property.ar_debtor WHERE customer_id = $1)',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. Receipts and adjustments against the debtor account, with the narration swept.',
    },
    {
      entity: 'property.held_change', label: 'Write-offs held for approval', action: 'sweep',
      columns: ['summary', 'record_label'],
      where: "kind = 'write_off' AND record_id IN (SELECT i.id FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id = i.debtor_id WHERE d.customer_id = $1)",
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A write-off proposed and approved is a financial record. Its summary names the debtor, so the summary and label are swept; the amount and the invoice it was against survive.',
    },
    {
      entity: 'property.ar_dunning_action', label: 'Debt-reminder notices sent', action: 'clear',
      columns: ['email', 'note'],
      where: 'debtor_id IN (SELECT id FROM property.ar_debtor WHERE customer_id = $1)',
      set: 'email = NULL, note = NULL',
      // The same shape as notification_delivery.sent_to and
      // community_event_invitation.to_address, and missed for the same reason:
      // `email` here is the address the reminder ACTUALLY went to, captured at
      // send time, so it outlives every later change of address and every
      // request to stop using one. The stage, the balance and the date are the
      // council's record that it chased the debt; the address is not.
      reason: 'KEPT, de-identified. That a reminder was sent, at which dunning stage, for what balance and on what date survives as the record of the recovery process. The address it was sent to and the officer\'s note are destroyed.',
    },
    {
      /* THE REASON A DEBTOR WAS PASSED OVER, which 0323 added and which is the
         one field on this table that can carry somebody's words. "On hold:
         deceased estate, the solicitors have acknowledged" is the council's
         note about a person, and "Paying under arrangement ARR000004" is not.
         Both go: the register keeps the fact that the debtor was skipped, which
         is what lets an officer answer at the counter, and loses the sentence. */
      entity: 'property.ar_dunning_action', label: 'Why a reminder was not sent', action: 'clear',
      columns: ['skipped_reason'],
      where: 'debtor_id IN (SELECT id FROM property.ar_debtor WHERE customer_id = $1)',
      set: 'skipped_reason = NULL',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT, de-identified. That the recovery run deliberately passed this debtor over survives, because a register that could not say so is one an officer cannot answer from. The sentence explaining it is the council\'s note about a person and is destroyed.',
    },
    {
      /* THE ARRANGEMENT. Kept as a financial record for the same reason the
         receipt is: it is the council's evidence that it offered terms and what
         was paid against them, and that is the record an auditor and an
         ombudsman both ask for. What goes is the PERSON in it. */
      entity: 'property.ar_arrangement', label: 'Arrangements to pay by instalments', action: 'clear',
      columns: ['requested_note', 'note', 'declined_reason', 'broken_reason', 'cancelled_reason', 'dd_account_name', 'dd_bsb', 'dd_account', 'dd_authority_ref'],
      where: 'debtor_id IN (SELECT id FROM property.ar_debtor WHERE customer_id = $1)',
      set: `requested_note = NULL, note = NULL, payment_method = 'manual', dd_account_name = NULL, dd_bsb = NULL, dd_account = NULL, dd_authority_ref = NULL`,
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT, de-identified. The instalment, the frequency, the amount it was made over, what was paid against it, who approved it and whether it was kept to all survive: this is the council\'s evidence that it offered terms, and it is the record an auditor and an Ombudsman both ask for. WHAT THE DEBTOR SAID WHEN THEY ASKED goes, because "I cannot do the lot, my hours were cut in March" is a statement about a person\'s circumstances and not a financial record.',
    },
    {
      /* AND THE REASONS SWEPT RATHER THAN CLEARED, because a declined or broken
         arrangement with no reason at all is a council that said no and cannot
         say why. The decision survives in the council's own words with the
         person cut out of them, which is the distinction `sweep` exists for. */
      entity: 'property.ar_arrangement', label: 'Reasons on an arrangement', action: 'sweep',
      columns: ['declined_reason', 'broken_reason', 'cancelled_reason'],
      where: 'debtor_id IN (SELECT id FROM property.ar_debtor WHERE customer_id = $1)',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT, swept. Why an arrangement was declined, treated as broken or cancelled is the council\'s record of a decision it made and has to be able to explain, so the sentence stays with the person\'s own details cut out of it rather than being emptied.',
    },
    {
      /* THE QUERY ON AN INVOICE. The question is the debtor's own words and
         routinely carries their address: "we were rained off on the 12th at the
         ground behind 9 Poplar Avenue". It is REDACTED rather than swept,
         because a question is about the invoice rather than about the council's
         own decision, and once the answer is on the file the question has done
         its work. The ANSWER is swept, for the mirror reason the arrangement
         reasons are: it is the council's statement to a debtor. */
      entity: 'property.ar_invoice_query', label: 'Questions raised about an invoice', action: 'redact',
      columns: ['question', 'raised_by_name', 'note'],
      where: 'debtor_id IN (SELECT id FROM property.ar_debtor WHERE customer_id = $1)',
      set: `question = NOTICE_LIT, raised_by_name = NULL, note = NULL`,
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT, de-identified. That an invoice was queried, when, how it arrived, that it was answered and what came of it all survive, because an invoice that stopped ageing for six weeks has to be explainable. The question itself is the debtor\'s own words, routinely carrying their address and their circumstances, and it is replaced.',
    },
    {
      entity: 'property.ar_invoice_query', label: 'The council\'s answer to a query', action: 'sweep',
      columns: ['answer'],
      where: 'debtor_id IN (SELECT id FROM property.ar_debtor WHERE customer_id = $1)',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT, swept. The answer is the council\'s own statement about one of its invoices and is the reason the invoice stands or was credited, so it is kept with the person\'s details cut out rather than emptied.',
    },
    {
      /* THE HOLD. The reason is the council's record of its own decision about a
         person, and it is the most sensitive sentence anywhere in collections:
         a deceased estate, an insolvency, a hardship case. Cleared outright
         rather than swept, because unlike a declined arrangement there is
         nothing in it the council needs afterwards: the hold itself is over. */
      entity: 'property.ar_debtor', label: 'Why collection was held', action: 'clear',
      columns: ['hold_reason', 'held_by_name', 'referred_to', 'referred_ref'],
      where: 'customer_id = $1',
      set: 'hold_reason = NULL, held_by_name = NULL',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT, de-identified. That collection was held, and that the debt was referred for recovery, survive as dates: both are things the council did and has to be able to account for. The REASON for a hold goes outright, because a deceased estate, an insolvency or a hardship case is the most sensitive sentence in collections and the hold itself is over.',
    },
    {
      entity: 'property.payment_transaction', label: 'Card / online payments', action: 'clear',
      columns: ['card_holder', 'card_last4', 'card_type', 'notes', 'regarding', 'payment_for'],
      where: 'customer_id = $1',
      set: `card_holder = NULL, card_last4 = NULL, card_type = NULL`,
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. The council receipt number, amount, GST, surcharge, gateway response and GL journal all survive — this is the money. The cardholder name and card details go.',
    },
    {
      entity: 'property.payment_transaction', label: 'Card / online payment narrations', action: 'sweep',
      columns: ['notes', 'regarding', 'payment_for'],
      where: 'customer_id = $1',
      reason: 'The free-text "what this payment was for" is kept but swept, so the ledger still explains itself without naming the payer.',
    },
    /* Build 58 (Changes v18): over the counter receipts by receipt type. */
    {
      entity: 'property.counter_receipt', label: 'Counter receipts (receipt types)', action: 'clear',
      columns: ['payer_name', 'payer_email', 'emailed_to', 'notes'],
      where: 'customer_id = $1',
      set: 'payer_name = NULL, payer_email = NULL, emailed_to = NULL, notes = NULL',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT, de-identified. The receipt number, date, lines, receipt types, tenders, GST and the GL journal survive: this is the money and it is reconciled into the ledger. The payer\'s name, the email address the receipt went to and any note go.',
    },
    /* -----------------------------------------------------------------------
     * THE PAYMENT GATEWAY REQUEST LEDGER - migration 0307.
     *
     * One row per attempt to take one payment at a bank, written before the bank
     * is asked. It carries a customer_id, so the catalogue finds it and somebody
     * has to decide about it; it also carries the only record that exists of a
     * payment handed to a bank that never answered for it.
     *
     * That second property settles the decision. A row here is sometimes the
     * ONLY evidence that a resident's card may have been charged for money the
     * council never receipted. Deleting it on request would destroy the
     * council's ability to find out and the resident's own ability to be
     * refunded, so the money survives, de-identified, exactly as the payment
     * register above does.
     * --------------------------------------------------------------------- */
    {
      entity: 'property.gateway_request', label: 'Payments sent to the bank', action: 'clear',
      columns: ['card_type', 'card_last4'],
      where: 'customer_id = $1',
      set: 'card_type = NULL, card_last4 = NULL',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. The amount, the bank\'s own references, whether it was approved and whether it was ever answered for all survive, because this row is sometimes the only evidence that a card may have been charged for money the council never receipted. The card brand and the last four digits go.',
    },
    {
      entity: 'property.gateway_request', label: 'What the bank said about a payment', action: 'sweep',
      columns: ['response_text', 'caller_reference'],
      where: 'customer_id = $1',
      reason: 'The bank\'s own wording and the council\'s reference for what was being paid are kept but swept, so the ledger still explains itself without naming the payer.',
    },
    {
      entity: 'property.fee_charge', label: 'Fees and charges raised', action: 'sweep',
      columns: ['regarding', 'waiver_reason'],
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. The charge, its amount and whether it was waived are financial records; the descriptive text is swept.',
    },
    {
      entity: 'property.payment_arrangement', label: 'Payment arrangements', action: 'clear',
      columns: ['bank_account_name', 'bank_bsb', 'bank_account_masked', 'notes'],
      where: `assessment_id IN (SELECT id FROM property.rate_assessment WHERE ratepayer_customer_id = $1)`,
      set: 'bank_account_name = NULL, bank_bsb = NULL, bank_account_masked = NULL, notes = NULL',
      reason: 'The arrangement (what was owed and how it was to be paid) survives; the bank details and officer notes do not.',
    },
    {
      entity: 'property.recovery_action', label: 'Debt recovery actions', action: 'sweep',
      columns: ['notes', 'letter_body'],
      where: `assessment_id IN (SELECT id FROM property.rate_assessment WHERE ratepayer_customer_id = $1)`,
      rule: 'DEBT_RECOVERY_ACTIVE',
      reason: 'KEPT. Recovery steps taken against an assessment are the council\'s record of a legal process; the notes and the letter kept with each step are swept.',
    },
    {
      entity: 'property.hardship_application', label: 'Rates hardship applications', action: 'redact',
      columns: ['applicant', 'contact_phone', 'contact_email', 'postal_address', 'declaration_name',
                'pensioner_card_number', 'centrelink_reference', 'pension_type', 'income_items',
                'expense_items', 'asset_items', 'liability_items', 'documents', 'assessment_notes',
                'household_adults', 'household_dependents', 'annual_income', 'annual_expenses',
                'total_assets', 'total_liabilities'],
      where: 'applicant_customer_id = $1',
      // The interesting split. The DECISION is a council decision with its own
      // retention (it changed what somebody was charged, and it can be appealed).
      // The SUPPORTING EVIDENCE is a household's income, debts, pension type,
      // Centrelink reference and pensioner concession card number — welfare
      // information collected for one purpose that is now finished, and two
      // government identifiers this system should never have held for long.
      set: `applicant = TOMBSTONE, contact_phone = NULL, contact_email = NULL, postal_address = NULL,
            declaration_name = NULL, pensioner_card_number = NULL, centrelink_reference = NULL,
            pension_type = NULL, income_items = '[]'::jsonb, expense_items = '[]'::jsonb,
            asset_items = '[]'::jsonb, liability_items = '[]'::jsonb, documents = '[]'::jsonb,
            assessment_notes = NULL, household_adults = NULL, household_dependents = NULL,
            annual_income = NULL, annual_expenses = NULL, total_assets = NULL, total_liabilities = NULL`,
      rule: 'HARDSHIP_DECISION_RETAINED',
      reason: 'SPLIT. The decision survives — relief type, amount, status, decision date, decision reason and conditions — because it changed what was charged and can be appealed. The supporting evidence does not: household income and expenses, assets and liabilities, pension type, Centrelink reference and pensioner card number are all destroyed.',
    },

    /* ---- JOB COSTING — migration 0301 -----------------------------------
     * A job names a customer in one case only: PRIVATE WORKS, where the council
     * did paid work for somebody and recovers the cost from them. That makes the
     * job a financial record of a transaction with a person, and it is treated
     * the way a sundry invoice is: the money survives, the words are swept.
     *
     * THE CUSTOMER LINK IS NOT CLEARED, for the reason the water account gives
     * at length: the recovery invoice in the receivables ledger is raised against
     * that customer's debtor account, which the erasure tombstones in its own
     * right, and a job pointing at a tombstoned customer is a cost the council
     * can still explain. A job with the link removed is a private works recovery
     * nobody can reconcile to the invoice that recovered it.
     * ------------------------------------------------------------------- */
    {
      entity: 'property.job', label: 'Private works jobs', action: 'sweep',
      columns: ['description', 'notes'],
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT, de-identified. The job, what it cost and what was recovered are a financial record of paid work the council did, and the recovery invoice in the receivables ledger cites it. The customer link now points at an erased record; the description and the officer notes are swept for anything naming the person.',
    },
    {
      entity: 'property.job_recovery', label: 'Private works recovery calculations', action: 'sweep',
      columns: ['notes'],
      where: `job_id IN (SELECT id FROM property.job WHERE customer_id = $1)`,
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. What the work cost, what margin was applied and which invoice recovered it is the calculation behind a charge the person paid, which is exactly the record a dispute about that charge needs. The notes are swept.',
    },

    /* ---- WATER BILLING — migration 0300 ---------------------------------
     * A water account is a rate record with a meter on it, and it is treated the
     * same way the assessment above is: the account, its bills and the money
     * taken against it survive, and the words an officer typed do not.
     *
     * THE PAYER LINK IS DELIBERATELY NOT CLEARED, which is the one decision here
     * worth arguing. `water_account.customer_id` is kept in step with
     * `rate_assessment.ratepayer_customer_id` by a trigger, and that column is
     * KEPT above because the assessment is the rate record. Clearing the water
     * copy would make the two disagree, and the next ratepayer change would put
     * it back — an erasure that un-does itself is worse than one that explains
     * why it left something pointing at a tombstone.
     *
     * The CONSUMPTION HISTORY is kept and is not swept, because a reading is a
     * measurement of a meter on a parcel of land: it is the basis of a bill that
     * can be disputed years later, and it is what the council reports to the
     * state in its SWIM return. It carries no name of its own — `reader_name` is
     * the council's own officer — so there is nothing in it to erase.
     * ------------------------------------------------------------------- */
    {
      entity: 'property.water_account', label: 'Water accounts', action: 'sweep',
      columns: ['notes'],
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT, de-identified. The account number, its meter, its consumption history and its balance are the record of a utility supplied to a property, and the bills raised on it appear in a reconciled ledger. The payer link now points at an erased record; officer notes are swept for anything naming the person.',
    },
    {
      entity: 'property.water_bill', label: 'Water bills', action: 'keep',
      where: `account_id IN (SELECT id FROM property.water_account WHERE customer_id = $1)`,
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A water bill is an issued charge: its number, its period, its consumption, its amount and its balance are financial records, and the bill holds no name or address of its own — it is printed by joining to the customer register, which the erasure has already emptied.',
    },
    {
      entity: 'property.water_transaction', label: 'Water account transactions', action: 'sweep',
      columns: ['reference', 'reason'],
      where: `account_id IN (SELECT id FROM property.water_account WHERE customer_id = $1)`,
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. Payments, adjustments and write-offs against the water account are the money, with the free-text reference and the reason for an adjustment swept in case either names the person.',
    },
    {
      entity: 'property.water_recovery', label: 'Water debt recovery actions', action: 'sweep',
      columns: ['held_reason', 'approval_note'],
      where: `account_id IN (SELECT id FROM property.water_account WHERE customer_id = $1)`,
      rule: 'DEBT_RECOVERY_ACTIVE',
      reason: 'KEPT. The stage an unpaid water account reached, why it was held, and who approved an escalation to legal action is the council\'s record of a legal process. The free text in it is swept.',
    },
    {
      entity: 'property.water_alert', label: 'High-use and leak alerts sent', action: 'delete',
      columns: ['consumption_kl', 'threshold_kl'],
      where: `customer_id = $1
              OR account_id IN (SELECT id FROM property.water_account WHERE customer_id = $1)`,
      // NOT kept, and the distinction from the bill above is the point. A bill is
      // a charge the council must account for. An alert is a courtesy notice
      // saying somebody's household used more water than usual, which is a
      // statement about how a person lived in their house — occupancy,
      // absence, a leak nobody fixed. There is no retention obligation on it and
      // no ledger cites it, so it goes. The row is deleted rather than cleared
      // because an alert with its figures removed records nothing but that the
      // council once wrote to somebody about their water use.
      reason: 'DESTROYED. A high-use or leak alert is a courtesy notice about how much water a household used, which says something about how the person lived in the property and is cited by nothing. The alert rows are deleted. What the council SENT is a notification, which is redacted in section 7.',
    },

    // =======================================================================
    // 4. Service requests — the council's record survives, the reporter does not
    // =======================================================================
    {
      entity: 'property.service_request', label: 'Service requests (the reports themselves)', action: 'sweep',
      columns: ['description', 'location_text', 'notes', 'rating_comment', 'sla_override_reason', 'intake_data'],
      where: 'customer_id = $1',
      rule: 'SERVICE_REQUEST_OPEN',
      // Sweep, not wipe, and this is a deliberate choice. Blanking the
      // description would destroy the council's record of what was reported and
      // what it did about it — an asset and liability record, not a personal one.
      // Sweeping takes the person out of the sentence and leaves the pothole.
      reason: 'KEPT, de-identified. The request, its type, its history and its outcome survive as the council\'s record of the work. The description, location text, intake answers and rating comment are swept so the reporter\'s own name, address, email and phone are cut out of them.',
    },
    {
      entity: 'property.sr_comment', label: 'Comments the resident wrote on their requests', action: 'tombstone',
      columns: ['author_name', 'body'],
      where: `author_kind = 'customer'
              AND request_id IN (SELECT id FROM property.service_request WHERE customer_id = $1)`,
      set: 'author_name = TOMBSTONE',
      reason: 'The comment survives as part of the request history; the resident\'s name on it is replaced and the text is swept.',
    },
    {
      entity: 'property.sr_comment', label: 'Comment text on the resident\'s requests', action: 'sweep',
      columns: ['body', 'author_name'],
      where: 'request_id IN (SELECT id FROM property.service_request WHERE customer_id = $1)',
      reason: 'Officer comments on the request are swept too — an officer quoting "spoke to Mrs Jean on 0401…" is the commonest place a name survives an erasure.',
    },
    {
      entity: 'property.sr_attachment', label: 'Names on staff-uploaded files', action: 'sweep',
      columns: ['filename', 'uploaded_name'],
      where: 'request_id IN (SELECT id FROM property.service_request WHERE customer_id = $1)',
      reason: 'File names are swept — "Jean-frontage.jpg" names a person as surely as a database column does.',
    },
    {
      entity: 'property.sr_attachment', label: 'Photos and files the resident uploaded', action: 'delete',
      columns: ['filename', 'uploaded_name', 'storage_key'],
      where: `uploaded_by IS NULL
              AND request_id IN (SELECT id FROM property.service_request WHERE customer_id = $1)`,
      files: { storageCol: 'storage', keyCol: 'storage_key' },
      // uploaded_by IS NULL is how a resident-supplied file is distinguished from
      // a staff one: the portal insert has no acting staff user. A photo the
      // resident took can show their house, their car, their number plate or
      // their face, and it is theirs. A photo an officer took on site is the
      // council's inspection evidence and stays.
      reason: 'Files the RESIDENT uploaded are deleted outright, from the database and from the file store. A photo taken by the resident can show their house, their vehicle or themselves. Files uploaded by staff are inspection evidence and are kept.',
    },
    {
      entity: 'property.sr_corroboration', label: '"This happened to me too" links', action: 'clear',
      columns: ['note'],
      where: 'customer_id = $1',
      set: 'note = NULL',
      reason: 'The link survives so the council still knows how many people reported the same thing (which is how it is prioritised); the note is removed and the link now points at an erased record.',
    },
    {
      /* WHAT THE COUNCIL TOLD ANOTHER ORGANISATION ABOUT THIS PERSON.
       *
       * The hardest entry in this section to get right, because the row is two
       * things at once: a copy of an email that may contain the resident's name,
       * phone number and address, AND the council's own record that it made a
       * disclosure to a third party on a particular day. Those two pull in
       * opposite directions, so the resolution is stated rather than assumed.
       *
       * SWEPT, NOT DELETED. The row is kept because the three booleans beside
       * the text — did we give them the name, the contact details, the answers —
       * are the accountability record, and they are the answer to the question a
       * resident is most entitled to ask: what does Sydney Water now know about
       * me. Deleting the row would destroy the only evidence of a disclosure
       * that has ALREADY HAPPENED and cannot be undone by anything this product
       * does, which is a worse outcome for the person than keeping it.
       *
       * The EMAIL BODY is swept, so their name, phone and address are cut out of
       * the sentence while "we told Hunter Water about a leak at a location, and
       * we did give them a name" survives. `to_email` is an organisation's
       * lodgement mailbox and is not personal information, so it stays: an
       * accountability record that cannot say who the disclosure was to is not
       * one.
       *
       * ORDER MATTERS HERE TOO, for the same reason as the message archive in
       * section 7: this entry's predicate hangs off service_request.customer_id,
       * which the request entry above SWEEPS rather than clears, so the link is
       * still there when this runs and the count is the same at preview time as
       * at execution time. If the request entry ever becomes a `clear` on
       * customer_id, this entry has to move above it.
       */
      entity: 'property.sr_referral_send', label: 'What the council told another authority about this person', action: 'sweep',
      columns: ['subject', 'body_text'],
      where: 'request_id IN (SELECT id FROM property.service_request WHERE customer_id = $1)',
      reason: 'KEPT, swept. Each row is a copy of an email the council sent to another organisation (a water authority, the electricity distributor) about one of this resident\'s reports, together with three flags recording whether their name, their contact details and their answers were disclosed in it. The email text is swept so their name, phone and address are cut out of it. The row itself and the three flags survive, because a disclosure to a third party has already happened and cannot be undone, and the record that it happened is the resident\'s own protection rather than the council\'s convenience. The recipient address is an organisation\'s lodgement mailbox and is not personal information.',
    },

    // =======================================================================
    // 4b. PARKING PERMITS — the permit survives, the person and their
    //     identity documents do not
    // =======================================================================
    {
      /* THE IDENTITY DOCUMENTS, and they go first in this group because they are
       * the most sensitive thing this module ever holds.
       *
       * An applicant the council's own register could not place has uploaded a
       * driver licence, a tenancy agreement, a bank statement or a utility
       * account. That is a small pile of primary identity documents, attached to
       * a parking permit application, and there is no argument for keeping any of
       * it after the decision is spent: the council's record of WHAT IT RELIED ON
       * is the verification row below, which survives, and the scan of the
       * licence adds nothing to it.
       *
       * Deleted from the database AND from the file store, which is why this
       * entry carries `files`.
       */
      entity: 'property.attachment', label: 'Identity documents uploaded for a parking permit', action: 'delete',
      columns: ['file_name', 'checksum_sha256', 'storage_path'],
      where: `id IN (SELECT e.attachment_id FROM property.parking_evidence e
                      JOIN property.parking_verification v ON v.id = e.verification_id
                     WHERE e.attachment_id IS NOT NULL AND v.customer_id = $1)`,
      files: { storageCol: 'storage', keyCol: 'storage_path' },
      reason: 'DESTROYED. A parking permit applicant the council\'s own register could not place uploads a driver licence, a tenancy agreement, a bank statement or a utility account to prove they live at the address. Those are primary identity documents and nothing is served by keeping them once the decision is spent: what the council relied on survives as a sentence on the verification record. Deleted from the database and from the file store.',
    },
    {
      entity: 'property.parking_evidence', label: 'What was uploaded to prove a parking applicant\'s address', action: 'delete',
      columns: ['kind', 'officer_note'],
      where: `verification_id IN (SELECT id FROM property.parking_verification WHERE customer_id = $1)`,
      reason: 'DESTROYED with the documents above. The row names the kind of document and the officer\'s note about it ("the bill named somebody else"), which is only meaningful while the document exists.',
    },
    {
      /* WHAT THE COUNCIL RELIED ON, kept and swept, for the same reason the
       * referral send record is: the row is the accountability record for a
       * DECISION the council made, and a parking permit is a decision worth
       * money that an auditor or an ombudsman may ask about years later.
       *
       * `basis` is the sentence that names the person and the address ("the
       * council's own rates record names this applicant as the owner of 12
       * Kentucky Street"), so it is swept. The METHOD survives, because "proved
       * from the rates record" and "an officer read a lease" are the fact being
       * audited and neither names anybody.
       *
       * The posted code's hash is CLEARED rather than swept: a hash is not text
       * and sweeping does nothing to it, and a hash of a code posted to an
       * address the council is erasing has no remaining purpose.
       */
      entity: 'property.parking_verification', label: 'How the council proved a parking applicant lived there', action: 'sweep',
      columns: ['basis', 'refused_reason'],
      where: 'customer_id = $1',
      reason: 'KEPT, swept. The row is the council\'s record of HOW it satisfied itself that somebody lived at an address before issuing them a parking permit, which is a decision an auditor may ask about years later. The method survives because "proved from the rates record" names nobody; the sentence that quotes the person\'s name and address is swept out of it.',
    },
    {
      entity: 'property.parking_verification', label: 'The posted-code secret and the applicant\'s own declarations', action: 'clear',
      columns: ['code_hash', 'lease_end_date'],
      where: 'customer_id = $1',
      set: 'code_hash = NULL, lease_end_date = NULL',
      reason: 'The hash of a code posted to the address has no purpose once the person is erased, and when their tenancy ended is a fact about the person rather than about the permit. The number of off-street parking spaces is kept: that is a fact about the PROPERTY, and the next applicant at the same address is assessed against it.',
    },
    {
      /* THE IDENTITY CHECK, which is the newest row in this module and the one
       * a council would most regret keeping.
       *
       * The row was never allowed to hold the document: there is no licence
       * number on it, no date of birth, no name and no address, by design. What
       * it holds is five booleans and a reference, which is to say WHAT WAS
       * PROVED and by whom, and that is the accountability record for a permit
       * the council issued without an officer reading anything. It survives for
       * the reason the verification above it survives.
       *
       * The SWEEP runs before the clear below it, because the clear is what
       * removes the customer_id this step selects on. Order matters in this
       * file and this is the pair where it bites.
       */
      entity: 'property.parking_identity_check', label: 'What the provider said about an identity check', action: 'sweep',
      columns: ['detail'],
      where: 'customer_id = $1',
      reason: 'The provider\'s own sentence is the place a name survives this table, because a refusal is usually worded as one ("the name on the document does not match the record"). The sentence is kept and the person is swept out of it.',
    },
    {
      /* AND THEN THE LINK ITSELF.
       *
       * What goes is the link to the person and the last four characters of the
       * document, which is the one fragment of the document the row was allowed
       * to keep at all. The provider's reference stays: it is the council's
       * receipt for a check it paid for, and it names nobody here. After this
       * the row says a check of a certain kind was made on a certain day, passed
       * on name and address, and settled a property. That is the audit trail,
       * and there is no person left in it.
       */
      entity: 'property.parking_identity_check', label: 'An identity check made for a parking permit', action: 'clear',
      columns: ['customer_id', 'document_last4'],
      where: 'customer_id = $1',
      set: 'customer_id = NULL, document_last4 = NULL',
      reason: 'KEPT, de-identified. The row is the council\'s record that it satisfied itself who an applicant was before issuing a resident parking permit with no officer reading anything, which is a decision an auditor may ask about. It was never permitted to hold the document: no licence number, no date of birth, no name, no address. The link to the person and the last four characters of the document are removed; what was proved, when, by which provider and under which reference survives, and names nobody.',
    },
    {
      /* THE VEHICLE, and the one judgement in this group.
       *
       * The CAR is not the person, and the plate stays: it is on the permit, it
       * is on any infringement issued against it, and it is in the enforcement
       * check log, which is the evidence for a contested fine. Erasing the plate
       * would erase the council's answer to "was this vehicle covered on the
       * fourteenth", which is a question asked about a VEHICLE.
       *
       * What is erased is the LINK to the person and the officer's free text.
       * After this the register says "this plate held a permit for that area in
       * that year", which is the council's own record, and says nothing about
       * whose car it was.
       */
      entity: 'property.parking_vehicle', label: 'The link from a vehicle to the resident who declared it', action: 'clear',
      columns: ['customer_id', 'company_name'],
      where: 'customer_id = $1',
      set: 'customer_id = NULL, company_name = NULL',
      reason: 'KEPT, de-identified. The plate itself survives because it is on the permit, on any infringement issued against it and in the enforcement check log, and "was this vehicle covered on the fourteenth" is a question about a VEHICLE that the council has to be able to answer. The link to the person and the company the car was registered to are removed, so the register says a plate held a permit and nothing about whose car it was.',
    },
    {
      entity: 'property.parking_vehicle', label: 'Notes on a resident\'s vehicle', action: 'sweep',
      columns: ['notes'],
      where: `id IN (SELECT vehicle_id FROM property.parking_permit_vehicle pv
                      JOIN property.permit p ON p.id = pv.permit_id
                     WHERE p.applicant_customer_id = $1)`,
      reason: 'An officer\'s note on a vehicle is where a name survives an erasure, in this module as in every other: "spoke to Mrs Jean, she has sold it".',
    },
    {
      entity: 'property.parking_permit', label: 'Why a parking permit was suspended', action: 'sweep',
      columns: ['suspended_reason', 'concession_basis'],
      where: `permit_id IN (SELECT id FROM property.permit WHERE applicant_customer_id = $1)`,
      reason: 'The permit, its area, its dates and its fee survive as the council\'s record of a decision it made and money it took. The suspension reason and the concession basis are sentences an officer wrote about the holder, so the person is swept out of them.',
    },
    /* ---- A REPRINTED PERMIT, IN TWO STEPS ---------------------------------
     * The sweep MUST run before the clear, because the clear NULLs one of the
     * columns the sweep selects on. Reversed, a row whose only link to the
     * person was that column keeps its note, with the name still in it and
     * nothing left pointing at it. */
    {
      entity: 'property.parking_permit_replacement', label: 'What a resident said when they lost a permit', action: 'sweep',
      columns: ['note', 'waive_reason'],
      where: `permit_id IN (SELECT id FROM property.permit WHERE applicant_customer_id = $1)
              OR requested_by_customer = $1`,
      reason: 'The resident types why the permit has to be printed again, and an officer types why the fee was waived. Both are free text about a person: "left it in my mother\'s other car", "waived, she had already paid in June". The person is swept out of them, and the reason category, the fee and the date survive.',
    },
    {
      entity: 'property.parking_permit_replacement', label: 'Who asked for a permit to be printed again', action: 'clear',
      columns: ['requested_by_customer'],
      where: 'requested_by_customer = $1',
      set: 'requested_by_customer = NULL',
      reason: 'KEPT, de-identified. A council that charged a resident to replace a permit took money, and this row is what answers "why was I charged twice". What it no longer needs is the link to the person: the permit it hangs off already carries whatever the council is entitled to keep about the holder, and this column only recorded that the request came through the app rather than over the counter.',
    },

    /* ---- PENALTY NOTICES, IN TWO ENTRIES AND ONE SENTENCE ----------------
     * The sentence is: a penalty notice is not the council's to give up. It is
     * a legal instrument served on a named person, the dates on it are
     * statutory, and once referred it is being enforced by Revenue NSW, who did
     * not take the erasure request and cannot be told to stop from here. A
     * council that erased the name off a live notice would have destroyed its
     * own answer to "who was served, with what, on which day" while the fine
     * went on arriving.
     *
     * So the notice is KEPT with the name on it, and the resident is told that
     * in the decision — and then, seven years after the matter actually
     * finished, the person is cleared off it and the council keeps its record of
     * the offence. That is FA450-17.02's own answer, and it is the same shape as
     * the certificate pair above it.
     *
     * The ORDER of these two matters in the same way the reprinted-permit pair
     * does: the keep is first because it is the general case and the clear is
     * the exception to it, and the clear's predicate reads `customer_id`, which
     * it then NULLs — so it must not run before anything else that selects on
     * that column. Nothing else here does. */
    {
      entity: 'property.infringement', label: 'Penalty notices served on this person', action: 'keep',
      where: `customer_id = $1
              AND (COALESCE(withdrawn_at, cautioned_at, paid_at) IS NULL
                   OR COALESCE(withdrawn_at, cautioned_at, paid_at) >= now() - interval '7 years')`,
      rule: 'PENALTY_NOTICE_STATUTORY_RECORD',
      reason: 'KEPT, INCLUDING THE NAME. A penalty notice is a legal instrument served on a named person under the Fines Act 1996: its service starts the period in which that person may pay, ask the council to review it, or elect to have it dealt with by a court, and once it is referred it is enforced by Revenue NSW rather than by the council. Erasing the name would destroy the council\'s own answer to "who was served, with what, on which day" while the matter was still live somewhere else. The review, the driver nomination and the history of the notice are part of the same instrument and are kept with it. The resident is told this in the decision.',
    },
    {
      entity: 'property.infringement', label: 'Penalty notices whose matter finished more than seven years ago', action: 'clear',
      columns: ['customer_id', 'recipient_name', 'recipient_address'],
      where: `customer_id = $1
              AND COALESCE(withdrawn_at, cautioned_at, paid_at) < now() - interval '7 years'`,
      set: 'customer_id = NULL, recipient_name = NULL, recipient_address = NULL',
      rule: 'PENALTY_NOTICE_STATUTORY_RECORD',
      reason: 'KEPT, de-identified. Once a notice has been paid, withdrawn or dealt with by a caution, and seven years have passed since, there is no live matter it could be evidence in and FA450-17.02 \'Inspections and investigations\' no longer requires the person. The offence, the date, the place, the amount and what the council decided survive — which is the council\'s record of its own enforcement, and of how many notices it withdrew — and they name nobody.',
    },

    /* ---- COMPANION ANIMALS, IN FOUR ENTRIES AND ONE SENTENCE -------------
     * The sentence is: the animal is not the person. A companion animal record
     * answers questions about a DOG, and the microchip number is what answers
     * them: was this animal registered, was it declared dangerous, was it in
     * the pound in March. Erasing the number would destroy the council's answer
     * to all three and none of them is a question about the owner.
     *
     * So the animal survives de-identified, which is the same decision the
     * parking register's vehicle entry makes, for the same reason and in the
     * same shape.
     *
     * THE ORDER MATTERS. The two clears read `customer_id` and then NULL it, so
     * the sweeps that select on it have to run FIRST. They do: notes, then
     * links. Reversed, a row whose only link to the person was that column
     * would keep its note with the name still in it. */
    {
      entity: 'property.animal', label: 'Notes on this person\'s animal', action: 'sweep',
      columns: ['notes', 'markings', 'desexing_certificate'],
      where: 'customer_id = $1',
      reason: 'An officer\'s note on an animal is where a name survives an erasure, in this module as in every other: "spoke to Mrs Jean, the dog is her son\'s now". The animal, its breed, its microchip number and its registration survive; the person is swept out of the sentences about it.',
    },
    {
      entity: 'property.animal', label: 'Animals registered to this person', action: 'clear',
      columns: ['customer_id', 'property_id'],
      where: `customer_id = $1
              AND NOT EXISTS (SELECT 1 FROM property.dangerous_dog d
                               WHERE d.animal_id = property.animal.id AND d.stage = 'declared')`,
      set: 'customer_id = NULL, property_id = NULL',
      rule: 'ANIMAL_IS_NOT_THE_PERSON',
      reason: 'KEPT, de-identified. The microchip number survives because it is the council\'s answer to questions about an ANIMAL: whether this dog was registered, whether it was ever declared, whether it was the one in the pound. The registration and the money taken for it are a financial record. What goes is the link to the person and the address it was kept at, so the register says a microchip held a registration in a year and says nothing about whose animal it was. A DECLARED dog is the exception and is kept linked: see the entry below.',
    },
    {
      entity: 'property.animal', label: 'A declared dangerous dog keeps its owner', action: 'keep',
      where: `customer_id = $1
              AND EXISTS (SELECT 1 FROM property.dangerous_dog d
                           WHERE d.animal_id = property.animal.id AND d.stage = 'declared')`,
      rule: 'ANIMAL_IS_NOT_THE_PERSON',
      reason: 'KEPT, INCLUDING THE LINK TO THE PERSON. The control requirements on a declared dangerous, menacing or restricted dog bind its OWNER: a compliant enclosure, a distinctive collar, signage at the property and desexing by a date, each of them enforceable against that person. A council that cleared the owner off a live declaration would be holding a declared dangerous dog with nobody on the record answerable for keeping it enclosed, which is worse for the neighbours than it is for the owner. The resident is told this in the decision. If the declaration is revoked the link is cleared like any other.',
    },
    {
      entity: 'property.animal_incident', label: 'Dog attack and nuisance reports', action: 'keep',
      where: `victim_customer_id = $1
              OR animal_id IN (SELECT id FROM property.animal WHERE customer_id = $1)`,
      rule: 'ANIMAL_ATTACK_RECORD',
      reason: 'KEPT, and REPORTED for an officer to deal with rather than swept, which is the answer the work health and safety incident gets and for the same reason. An attack report is the evidence a dangerous dog declaration rests on if it is appealed, it is reportable to the Office of Local Government, and the authority keeps the impounding and destruction records behind it for five years after the matter is finished. It also names somebody who was HURT, who is very often not the person asking to be erased, and whose injuries are not the dog owner\'s to have removed. So it is not edited quietly: the mention is reported and a person decides, record by record.',
    },

    /* ---- REGULATORY ORDERS, IN FOUR ENTRIES AND ONE SENTENCE -------------
     * The sentence is: an order is a legal instrument given to a named person,
     * and while the matter is alive the name is the instrument.
     *
     * An order compels somebody to do something. Its service starts the period
     * for compliance; it is appealable to the Land and Environment Court; if it
     * is not complied with the council may carry out the work and recover the
     * cost as a debt; and whether land is subject to an outstanding notice or
     * order is a thing a council certifies to a purchaser. A council that
     * cleared the name off a live order would have destroyed its own answer to
     * "who was told to do what, by when" while the work was still outstanding
     * and the bill still being sent. Same shape as the penalty notice above it,
     * and for the same reasons.
     *
     * So the order is KEPT with the name on it while the matter is live or
     * within seven years of finishing, and then the person is cleared off it and
     * the council keeps its record of its own enforcement. Seven years after
     * action completed is FA450-17.02's own answer, and "action completed" is
     * not the day the order was given: it is the day the matter finished, which
     * is why the predicates below read the end dates and the outstanding
     * recovery rather than `given_at`.
     *
     * THE ORDER OF THESE FOUR MATTERS, in the way this file keeps having to say.
     * The representation entries select on `regulatory_order.customer_id`, and
     * the last entry NULLs it, so they come first. Reversed, a representation
     * whose only link to the person was the order's own customer would keep the
     * person's name on it for ever. */
    {
      entity: 'property.order_representation',
      label: 'Representations this person made about an order', action: 'keep',
      where: `customer_id = $1
              OR order_id IN (SELECT id FROM property.regulatory_order WHERE customer_id = $1)`,
      rule: 'REGULATORY_ORDER_STATUTORY_RECORD',
      reason: 'KEPT, INCLUDING WHAT THE PERSON SAID. Before giving an order a council has to tell the recipient what is coming and consider what they say about it, and this row is the whole of the council’s evidence that it did: what was said, when it arrived, who read it and what was made of it. "The council did not consider my representations" is the ground an order is set aside on, and a council that had deleted the representations would have no answer to it. It is disposed of with the order’s own file, and the entry below clears the person off it on the same date the order is de-identified.',
    },
    {
      entity: 'property.order_representation',
      label: 'Representations on orders whose matter finished more than seven years ago', action: 'clear',
      columns: ['customer_id', 'made_by_name'],
      where: `order_id IN (
                SELECT o.id FROM property.regulatory_order o
                 WHERE o.customer_id = $1
                   AND COALESCE(o.complied_at, o.withdrawn_at, o.revoked_at, o.not_given_at)
                       < now() - interval '7 years'
                   AND NOT EXISTS (
                     SELECT 1 FROM property.order_work w
                       JOIN property.fee_charge fc ON fc.id = w.fee_charge_id
                      WHERE w.order_id = o.id AND fc.status IN ('outstanding', 'part_paid')))`,
      set: 'customer_id = NULL, made_by_name = \'A person\'',
      rule: 'REGULATORY_ORDER_STATUTORY_RECORD',
      reason: 'KEPT, de-identified, on the same date the order it belongs to is. `made_by_name` is NOT NULL because a representation made by nobody is not a representation, so it becomes "A person": what survives is that somebody made representations, what they said about the land and what the council made of it, which is the council’s record of having followed the process. Who they were goes.',
    },
    {
      entity: 'property.regulatory_order', label: 'Officer notes on an order given to this person',
      action: 'sweep', columns: ['notes'],
      where: 'customer_id = $1',
      reason: 'An officer’s note on an order is where a name survives an erasure, in this module as in every other: "spoke to the son, says he will clear it at the weekend". The order, its grounds, its terms and its reasons are the instrument and are not touched; the note is swept. The GROUNDS are deliberately not swept here, because they are part of the document that was served and the council cannot serve one thing and keep another.',
    },
    {
      entity: 'property.regulatory_order', label: 'Orders and notices given to this person', action: 'keep',
      where: `customer_id = $1
              AND (COALESCE(complied_at, withdrawn_at, revoked_at, not_given_at) IS NULL
                   OR COALESCE(complied_at, withdrawn_at, revoked_at, not_given_at) >= now() - interval '7 years'
                   OR EXISTS (
                     SELECT 1 FROM property.order_work w
                       JOIN property.fee_charge fc ON fc.id = w.fee_charge_id
                      WHERE w.order_id = property.regulatory_order.id
                        AND fc.status IN ('outstanding', 'part_paid')))`,
      rule: 'REGULATORY_ORDER_STATUTORY_RECORD',
      reason: 'KEPT, INCLUDING THE NAME. An order tells a named person to do something by a date: the service of it starts that period, an appeal against it goes to the Land and Environment Court, and whether land is subject to an outstanding notice or order is something a council certifies to a purchaser. Where the council carried out the work itself there is also a debt, and a debt with nobody on it cannot be sent or defended. So the order, the notice of intention that preceded it, the service records, the inspections and the history are kept together while the matter is live, and the resident is told this in the decision. An order with an unpaid recovery against it stays kept whatever its age, for the same reason.',
    },
    {
      entity: 'property.regulatory_order',
      label: 'Orders whose matter finished more than seven years ago', action: 'clear',
      columns: ['customer_id', 'recipient_name', 'recipient_address'],
      where: `customer_id = $1
              AND COALESCE(complied_at, withdrawn_at, revoked_at, not_given_at) < now() - interval '7 years'
              AND NOT EXISTS (
                SELECT 1 FROM property.order_work w
                  JOIN property.fee_charge fc ON fc.id = w.fee_charge_id
                 WHERE w.order_id = property.regulatory_order.id
                   AND fc.status IN ('outstanding', 'part_paid'))`,
      set: 'customer_id = NULL, recipient_name = \'A former resident\', recipient_address = NULL',
      rule: 'REGULATORY_ORDER_STATUTORY_RECORD',
      reason: 'KEPT, de-identified. Seven years after the matter actually finished there is no live period, no appeal and no debt, and FA450-17.02 no longer requires the person. `recipient_name` is NOT NULL because an order addressed to nobody is not an order, so it becomes "A former resident": what survives is what was ordered, under which provision, at which address, and whether it was complied with, which is the council’s record of its own enforcement and of how many orders it withdrew. It names nobody.',
    },

    /* =====================================================================
     * A REGULATED PREMISES, AND THE ONE CLOCK IN THIS FILE THAT IS NOT THE
     * RECORD'S OWN END DATE.
     *
     * An inspection program is a CYCLE and not a matter, so there is no event
     * on an inspection that means "finished": the next one is already
     * scheduled, the business is still trading, and the previous inspection is
     * what the officer reads before walking in. FA450-17.02 keeps the file for
     * seven years after action completed, and the only honest reading of
     * "action completed" here is THE DAY THE PREMISES CLOSES. So every
     * predicate below reads `premises.closed_on` — not an inspection date, not
     * the date a rating was superseded — and a cafe that has traded for twenty
     * years keeps its whole history while it is open, which is exactly the
     * history the register exists to hold. db/seed/0166 argues the same thing
     * at the records end, and the two have to agree or a council destroys on
     * one clock what it reports on another.
     *
     * AND IT IS THE BUSINESS'S FILE, NOT THE PERSON'S. The proprietor may sell
     * the cafe and the cafe keeps its history, so an erasure clears the PERSON
     * off the premises and off the snapshots and leaves the premises, its
     * inspections, its findings and its scores standing. A council that deleted
     * the inspection history because a proprietor left would be a council whose
     * next officer walks into a twenty-year-old kitchen with nothing to read.
     *
     * THE ORDER OF THESE SIX MATTERS. The review and inspection entries select
     * on `premises.customer_id`, and the last entry NULLs it, so they come
     * first. Reversed, a review whose only link to the person was the premises'
     * own customer would keep their name on it for ever. */
    {
      entity: 'property.premises_rating_review',
      label: 'Reviews of a score this person asked for', action: 'keep',
      where: `customer_id = $1
              OR inspection_id IN (
                   SELECT i.id FROM property.premises_inspection i
                     JOIN property.premises pr ON pr.id = i.premises_id
                    WHERE pr.customer_id = $1)`,
      rule: 'REGULATED_PREMISES_INSPECTION_RECORD',
      reason: 'KEPT, INCLUDING WHAT THE BUSINESS SAID. A review is the council being asked to overturn its own score, and this row is both halves of it: the submission the business made and the reasons the council answered it with. A score lowered on review, or upheld, is a decision the council has to be able to show it made and on what grounds, and a business that was refused is entitled to have the refusal and its reasons survive. It is disposed of with the premises’ own file, and the entry below clears the person off it on the same date.',
    },
    {
      entity: 'property.premises_rating_review',
      label: 'Reviews on premises that closed more than seven years ago', action: 'clear',
      columns: ['customer_id', 'requested_by_name'],
      where: `inspection_id IN (
                SELECT i.id FROM property.premises_inspection i
                  JOIN property.premises pr ON pr.id = i.premises_id
                 WHERE pr.customer_id = $1
                   AND pr.closed_on IS NOT NULL
                   AND pr.closed_on < (current_date - interval '7 years'))`,
      set: 'customer_id = NULL, requested_by_name = \'The proprietor\'',
      rule: 'REGULATED_PREMISES_INSPECTION_RECORD',
      reason: 'KEPT, de-identified, on the same date the premises’ file is. `requested_by_name` is NOT NULL because a review nobody asked for is not a review, so it becomes "The proprietor": what survives is that a score was challenged, on which ground, what was argued and what the council decided. Who argued it goes.',
    },
    {
      entity: 'property.premises_inspection',
      label: 'Officer notes on an inspection of this person’s premises',
      action: 'sweep', columns: ['notes'],
      where: 'premises_id IN (SELECT id FROM property.premises WHERE customer_id = $1)',
      reason: 'An officer’s note on an inspection is where a name survives an erasure, in this module as in every other: "the son was on, says the chef left in March". THE FINDINGS ARE NOT TOUCHED, because each one is a breach with points against it that a score rests on and that a review of the score would have to read. The `detail` on the inspection is not touched either, for the same reason: it is part of the report that was left on the premises, and a council cannot leave one thing with a business and keep another.',
    },
    {
      entity: 'property.premises_inspection',
      label: 'Who the inspection report was given to', action: 'clear',
      columns: ['present_name', 'present_role', 'proprietor_name'],
      where: `premises_id IN (
                SELECT id FROM property.premises
                 WHERE customer_id = $1
                   AND closed_on IS NOT NULL
                   AND closed_on < (current_date - interval '7 years'))`,
      set: 'present_name = NULL, present_role = NULL, proprietor_name = NULL',
      rule: 'REGULATED_PREMISES_INSPECTION_RECORD',
      reason: 'WHO WAS ON SHIFT IS USUALLY NOT THE PERSON ERASING. `present_name` is whoever the officer handed the report to — a chef, a manager, a casual — and it is the proof the business was told, which is why it is kept while the file is. Cleared with the rest of the file seven years after the premises closed: a kitchen hand named in a 2019 inspection of a shop that shut in 2020 has no reason to be in a council database in 2027, and the proprietor’s own erasure is the occasion to notice it. `trading_name` on the same row is NOT cleared: it is the snapshot that makes the inspection readable, and it is the business rather than a person.',
    },
    {
      entity: 'property.premises',
      label: 'Officer notes on this person’s premises',
      action: 'sweep', columns: ['notes'],
      where: 'customer_id = $1',
      reason: 'The council’s own file note on the premises, swept for the reason every other `notes` column in this plan is: it is free text an officer wrote, and a name in it is a name no structural rule will ever reach.',
    },
    {
      entity: 'property.premises', label: 'Premises this person is the proprietor of', action: 'keep',
      where: `customer_id = $1
              AND (closed_on IS NULL
                   OR closed_on >= (current_date - interval '7 years')
                   OR EXISTS (
                     SELECT 1 FROM property.premises_inspection i
                       JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
                      WHERE i.premises_id = property.premises.id
                        AND fc.status IN ('outstanding', 'part_paid')))`,
      rule: 'REGULATED_PREMISES_INSPECTION_RECORD',
      reason: 'KEPT, INCLUDING THE NAME, while the premises is trading. A regulated premises is inspected because of what it does to the public and not because of who owns it, and the person on the register is who the council serves a notice on, who it charges a re-inspection to, and who answers for the premises if it is dangerous. A trading food business with nobody named on it is a business the council cannot enforce against. So it stays named while it trades and for seven years after it closes, which is FA450-17.02’s period on this register’s own clock, and the resident is told this in the decision. A premises with an unpaid inspection fee stays named whatever its age, for the same reason an unpaid recovery keeps an order named.',
    },
    {
      entity: 'property.premises',
      label: 'Premises that closed more than seven years ago', action: 'clear',
      columns: ['customer_id', 'proprietor_name', 'abn'],
      where: `customer_id = $1
              AND closed_on IS NOT NULL
              AND closed_on < (current_date - interval '7 years')
              AND NOT EXISTS (
                SELECT 1 FROM property.premises_inspection i
                  JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
                 WHERE i.premises_id = property.premises.id
                   AND fc.status IN ('outstanding', 'part_paid'))`,
      set: 'customer_id = NULL, proprietor_name = NULL, abn = NULL',
      rule: 'REGULATED_PREMISES_INSPECTION_RECORD',
      reason: 'KEPT, de-identified. Seven years after the premises closed there is nothing to inspect, nobody to serve and no fee to collect, and FA450-17.02 no longer requires the person. `trading_name` is NOT cleared and is not personal information: it is the name the business traded under, it is what makes a file of twenty years of inspections readable at all, and clearing it would leave findings about a shop nobody can identify. The ABN goes with the person because it identifies the entity that was them.',
    },

    /* =====================================================================
     * A SWIMMING POOL, AND THE ONE RECORD IN THIS PLAN A CORONER READS.
     *
     * The clock is the clearest in the module: unlike a food premises or a
     * building, A POOL GENUINELY ENDS. It is filled in, it is removed, or the
     * council finds it was never a pool within the meaning of the Act. So
     * `ceased_on` is the completed date FA450-17.02 disposes on, and the
     * predicates below read it.
     *
     * WHAT IS KEPT WHILE THE POOL IS IN THE GROUND IS THE WHOLE HISTORY, and
     * the reason is not retention policy. "Has anybody ever found a problem
     * with this barrier" is the question asked after a drowning, the answer may
     * be twelve years old, and a council that had destroyed it would be a
     * council that could not answer. The same goes for the EXEMPTION: a
     * decision that a barrier may lawfully stay as it is, with its grounds and
     * the name of whoever granted it, is the first document anybody asks for.
     *
     * AND THE CERTIFICATE IS SOMEBODY ELSE'S EVIDENCE. A purchaser relied on it.
     * It is not de-identified three years after it expired; it goes with the
     * pool's file.
     *
     * THE ORDER OF THESE FOUR MATTERS. The inspection entries select on
     * `pool.customer_id`, and the last entry NULLs it, so they come first. */
    {
      entity: 'property.pool_inspection',
      label: 'Officer notes on an inspection of this person’s pool',
      action: 'sweep', columns: ['notes'],
      where: 'pool_id IN (SELECT id FROM property.pool WHERE customer_id = $1)',
      reason: 'An officer’s note on a pool inspection is where a name survives an erasure, in this module as in every other: "the tenant says the latch has been like that since they moved in". THE FINDINGS ARE NOT TOUCHED, because each one is a matter that did not comply with the steps required beside it, and that pair is the notice the owner was given. `detail` is not touched either, for the same reason: it is part of the record of what the officer found, and a certificate or a notice issued on the strength of it is a document somebody relied on.',
    },
    {
      entity: 'property.pool_inspection',
      label: 'Who was present at an inspection of a pool that has gone', action: 'clear',
      columns: ['present_name', 'owner_name'],
      where: `pool_id IN (
                SELECT id FROM property.pool
                 WHERE customer_id = $1
                   AND ceased_on IS NOT NULL
                   AND ceased_on < (current_date - interval '7 years'))`,
      set: 'present_name = NULL, owner_name = NULL',
      rule: 'SWIMMING_POOL_SAFETY_RECORD',
      reason: 'WHOEVER OPENED THE GATE IS OFTEN NOT THE PERSON ERASING. `present_name` is whoever met the officer at the pool — a tenant, a caretaker, a neighbour with a key — and it is part of the proof the inspection happened and that somebody was told what was found, which is why it is kept while the pool is in the ground. Cleared with the rest of the file seven years after the pool went. `owner_name` on the same row is a snapshot of the owner as they stood on the day and goes with it. THE CERTIFIER’S NAME AND ACCREDITATION ARE NOT CLEARED: they are a professional acting in their professional capacity, the certificate names them on its face, and "who certified this pool" has to stay answerable.',
    },
    {
      entity: 'property.pool',
      label: 'Officer notes on this person’s pool',
      action: 'sweep', columns: ['notes'],
      where: 'customer_id = $1',
      reason: 'The council’s own file note on the pool, swept for the reason every other `notes` column in this plan is: it is free text an officer wrote, and a name in it is a name no structural rule will ever reach. `barrier_detail` is NOT swept: it is a description of a fence, it is what an officer reads before walking up to it, and it names nobody.',
    },
    {
      entity: 'property.pool', label: 'Pools this person owns', action: 'keep',
      where: `customer_id = $1
              AND (ceased_on IS NULL
                   OR ceased_on >= (current_date - interval '7 years')
                   OR EXISTS (
                     SELECT 1 FROM property.pool_inspection i
                       JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
                      WHERE i.pool_id = property.pool.id
                        AND fc.status IN ('outstanding', 'part_paid')))`,
      rule: 'SWIMMING_POOL_SAFETY_RECORD',
      reason: 'KEPT, INCLUDING THE NAME, while the pool is in the ground. A certificate of compliance is a document the council issues to a named owner and that a PURCHASER relies on; whether land is subject to an outstanding notice or order is something a council certifies on request; and a direction about a barrier is given to a person. A pool with nobody named on it is a pool the council can neither certify nor enforce against, and the resident is told this in the decision with the Acts named. It stays named while the pool exists and for seven years after it is filled in or removed, which is FA450-17.02’s period on this register’s own clock. A pool with an unpaid inspection fee stays named whatever its age, for the same reason an unpaid recovery keeps an order named.',
    },
    {
      entity: 'property.pool',
      label: 'Pools filled in or removed more than seven years ago', action: 'clear',
      columns: ['customer_id', 'owner_name', 'state_register_ref'],
      where: `customer_id = $1
              AND ceased_on IS NOT NULL
              AND ceased_on < (current_date - interval '7 years')
              AND NOT EXISTS (
                SELECT 1 FROM property.pool_inspection i
                  JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
                 WHERE i.pool_id = property.pool.id
                   AND fc.status IN ('outstanding', 'part_paid'))`,
      set: 'customer_id = NULL, owner_name = NULL, state_register_ref = NULL',
      rule: 'SWIMMING_POOL_SAFETY_RECORD',
      reason: 'KEPT, de-identified. Seven years after the pool was filled in there is nothing to inspect, nobody to certify to and no fee to collect. The state register reference goes with the person because it is the owner’s own registration of their own pool. WHAT SURVIVES is the pool itself: where it was, what the barrier was, what every inspection found, whether it was ever exempt and on what grounds, and whether the council ever certified it. That is the council’s record of its own programme and it names nobody. The EXEMPTION GROUNDS are not cleared and are not personal information in the ordinary case: they are a statement about a barrier and a property. Where an officer has written a person’s circumstances into them, the text sweep is what reaches that, and the exemption is reported to the officer running the erasure rather than edited quietly, because an exemption with its grounds removed is a decision nobody could defend.',
    },

    /* =====================================================================
     * A BUILDING'S FIRE SAFETY FILE, AND THE LONGEST CLOCK IN THIS PLAN.
     *
     * Each annual statement certifies that measures installed under a consent
     * still perform to the standard that consent required, so the SEQUENCE of
     * them is the evidence that a building has been maintained continuously
     * since it was built. Destroy the middle of that chain and the chain is
     * gone. So the file is kept while the building has a schedule, and the
     * completed date is the day it stops having one: demolition, or a later
     * consent that replaces the schedule entirely.
     *
     * AND THE PRACTITIONER IS NOT THE PERSON ERASING. An accredited
     * practitioner (fire safety) named on a statement is a professional acting
     * in their professional capacity, the statement names them on its face,
     * and "who certified that these sprinklers worked" is the first question
     * asked after a fire. Their name and accreditation are never cleared by a
     * resident's erasure, which is the same answer the pool certifier gets. */
    {
      entity: 'property.fire_safety_statement',
      label: 'Officer notes on a statement for this person’s building',
      action: 'sweep', columns: ['notes'],
      where: `building_id IN (SELECT id FROM property.fire_safety_building WHERE customer_id = $1)`,
      reason: 'The council’s own file note on a lodged statement, swept for the reason every other `notes` column here is. `detail` and `returned_reason` are NOT swept: the first is part of the council’s record of what was certified and the second was SENT TO THE OWNER as the council’s reason for not accepting their statement, so it is a representation the council made rather than notes it may tidy up afterwards.',
    },
    {
      entity: 'property.fire_safety_statement',
      label: 'Who signed a statement for a building that no longer has a schedule', action: 'clear',
      columns: ['signed_by_name'],
      where: `building_id IN (
                SELECT id FROM property.fire_safety_building
                 WHERE customer_id = $1
                   AND ceased_on IS NOT NULL
                   AND ceased_on < (current_date - interval '7 years'))`,
      set: 'signed_by_name = NULL',
      rule: 'FIRE_SAFETY_STATEMENT_RECORD',
      reason: 'KEPT, de-identified, seven years after the building stopped having a fire safety schedule. `signed_by_name` is the owner or their agent declaring that an assessment was obtained, and it is kept while the building stands because that declaration is half of what the statement is. THE PRACTITIONER’S NAME AND ACCREDITATION ARE NOT CLEARED, ever, by a resident’s erasure: they are a professional acting in their professional capacity, they are named on the face of the statement, and "who certified that these sprinklers worked" is the first question asked after a fire. A statement with the practitioner removed would be a statement nobody certified.',
    },
    {
      entity: 'property.fire_safety_building',
      label: 'Officer notes on this person’s building',
      action: 'sweep', columns: ['notes'],
      where: 'customer_id = $1',
      reason: 'The council’s own file note on the building, swept for the reason every other `notes` column here is.',
    },
    {
      entity: 'property.fire_safety_building',
      label: 'Buildings this person owns that owe the council a fire safety statement', action: 'keep',
      where: `customer_id = $1
              AND (ceased_on IS NULL
                   OR ceased_on >= (current_date - interval '7 years'))`,
      rule: 'FIRE_SAFETY_STATEMENT_RECORD',
      reason: 'KEPT, INCLUDING THE NAME, while the building has a fire safety schedule. The obligation to give the council an annual fire safety statement is the OWNER’S, the council serves a fire safety order on a named person, and the chain of statements is the evidence that a building has been maintained continuously since it was built. A building with nobody named on it is a building the council can neither chase nor enforce against, and the resident is told this in the decision. Seven years after the building stops having a schedule — demolition, or a later consent that replaces it — the person is cleared off it and the file stands without them.',
    },
    {
      entity: 'property.fire_safety_building',
      label: 'Buildings that stopped having a fire safety schedule more than seven years ago',
      action: 'clear',
      columns: ['customer_id', 'owner_name', 'managing_agent', 'agent_email'],
      where: `customer_id = $1
              AND ceased_on IS NOT NULL
              AND ceased_on < (current_date - interval '7 years')`,
      set: 'customer_id = NULL, owner_name = NULL, managing_agent = NULL, agent_email = NULL',
      rule: 'FIRE_SAFETY_STATEMENT_RECORD',
      reason: 'KEPT, de-identified. The MANAGING AGENT goes too, and that is worth saying: at a strata building the agent is who actually lodges, they are very often a company rather than a person, and clearing a company name here costs nothing and removes a contact register nobody meant to keep. `name` is NOT cleared and is not personal information: it is what the building is called, it is how three different kinds of enquirer find it, and clearing it would leave a chain of statements about a building nobody can identify. WHAT SURVIVES is the building, its class, its schedule, every measure and standard on it, and every statement ever lodged with the council’s decision on each, which is the council’s record of its own fire safety register and names no resident.',
    },

    // =======================================================================
    // 5. Bookings, appointments and permits
    // =======================================================================
    {
      entity: 'property.waste_booking', label: 'Waste collection bookings', action: 'clear',
      columns: ['contact_name', 'contact_phone'],
      where: 'customer_id = $1',
      set: 'contact_name = NULL, contact_phone = NULL',
      reason: 'The booking, its date and any fee survive as an operational and financial record; the contact name and phone captured for the crew do not.',
    },
    {
      entity: 'property.waste_booking', label: 'Waste booking free text', action: 'sweep',
      columns: ['description', 'location_text', 'cancel_reason', 'intake_data'],
      where: 'customer_id = $1',
      reason: 'What was put out and where is the council\'s record; the person is swept out of it.',
    },
    {
      entity: 'property.waste_attachment', label: 'Photos on waste bookings', action: 'delete',
      columns: ['filename', 'uploaded_name', 'storage_key'],
      where: 'booking_id IN (SELECT id FROM property.waste_booking WHERE customer_id = $1)',
      // Waste photos can live on a file share since 0212, and deleting the ROW
      // would then leave the photograph itself sitting on the share for ever —
      // a file the council believes it destroyed. An attachment that moves to a
      // share is still personal data and is still reachable by an erasure.
      files: { storageCol: 'storage', keyCol: 'storage_key' },
      reason: 'Photos of a kerbside pile outside a named address are of that address and often of that household. Deleted from the database and from the file store.',
    },
    {
      entity: 'property.venue_booking', label: 'Venue and facility bookings', action: 'clear',
      columns: ['contact_name', 'contact_phone', 'insurance_doc', 'insurance_doc_name', 'insurance_doc_type', 'insurance_storage_key'],
      where: 'customer_id = $1',
      // The certificate of currency is a PDF naming the insured — the person —
      // and there is no reason to keep it once the hire is finished and the bond
      // returned. Since 0212 those bytes may be on a file share instead of in the
      // row, so clearing the column is no longer enough on its own: the pointer
      // is reset here and the FILE is removed from the store by `files` below.
      // This is the one entry in the plan where a `clear` has to destroy a file,
      // which is why applyEntry honours `files` on more than just `delete`.
      set: `contact_name = NULL, contact_phone = NULL, insurance_doc = NULL,
            insurance_doc_name = NULL, insurance_doc_type = NULL,
            insurance_storage = 'database', insurance_storage_key = NULL, insurance_storage_sealed = NULL`,
      files: { storageCol: 'insurance_storage', keyCol: 'insurance_storage_key' },
      reason: 'The booking, the hire fee and the bond survive (money and facility use). The hirer\'s contact details and the uploaded certificate of insurance — which names them — are destroyed, from the database and from the file store.',
    },
    {
      entity: 'property.venue_booking', label: 'Venue booking free text', action: 'sweep',
      columns: ['event_name', 'purpose', 'conditions', 'decision_notes', 'cancel_reason', 'discount_reason', 'intake_data'],
      where: 'customer_id = $1',
      reason: 'Event names and conditions frequently contain the hirer\'s name ("Jean 50th"); swept rather than blanked so the venue\'s own history stays readable.',
    },
    {
      entity: 'property.venue_booking_terms', label: 'Hire terms a hirer accepted', action: 'clear',
      columns: ['accepted_ip', 'accepted_by_customer'],
      where: 'accepted_by_customer = $1',
      set: `accepted_ip = NULL, accepted_by_customer = NULL`,
      reason: 'That the terms of a hire were accepted, which version and when, stays with the booking as the record of what the hire was agreed on. The network address it was accepted from and the link to the person are removed.',
    },
    {
      entity: 'property.venue_change_request', label: 'Changes asked for on a venue booking', action: 'clear',
      columns: ['requested_by_customer', 'requested'],
      where: 'requested_by_customer = $1',
      set: `requested_by_customer = NULL, requested = '{}'::jsonb`,
      reason: 'The change, its fee and whether it was made stay with the booking. What was asked for can carry the hirer\'s own contact name and phone, so it is emptied with the link to the person.',
    },
    {
      entity: 'property.venue_event', label: 'Venue events a hirer arranged', action: 'clear',
      columns: ['contact_name', 'contact_email', 'contact_phone', 'contract_accepted_name', 'dietary_notes'],
      where: 'customer_id = $1',
      set: `contact_name = NULL, contact_email = NULL, contact_phone = NULL, contract_accepted_name = NULL, dietary_notes = NULL`,
      reason: 'The event, its bookings, its money and that a contract was signed survive as the venue\'s record. The contact details, the name typed to sign and the dietary notes (which can be health information about guests) are removed.',
    },
    {
      entity: 'property.venue_proposal', label: 'Proposals sent to a hirer', action: 'clear',
      columns: ['accepted_name', 'accepted_ip'],
      where: 'event_id IN (SELECT id FROM property.venue_event WHERE customer_id = $1)',
      set: `accepted_name = NULL, accepted_ip = NULL`,
      reason: 'What was proposed, its price and that it was accepted stay with the event. The name typed to accept it and the network address are removed.',
    },
    {
      entity: 'property.venue_event_status_log', label: 'Notes on a venue event\'s progress', action: 'clear',
      columns: ['note'],
      where: 'event_id IN (SELECT id FROM property.venue_event WHERE customer_id = $1)',
      set: `note = NULL`,
      reason: 'Which statuses the event passed through, when and by which officer stays as the record. The notes, which can name the hirer, are removed.',
    },
    {
      entity: 'property.venue_event_order', label: 'Event orders issued for a hirer\'s event', action: 'clear',
      columns: ['html'],
      where: 'event_id IN (SELECT id FROM property.venue_event WHERE customer_id = $1)',
      set: `html = '<p>Removed on a privacy request.</p>'`,
      reason: 'An event order carries the hirer\'s contact details and the dietary notes. The record that an order was issued, and which version, stays; its content is removed.',
    },
    {
      entity: 'property.venue_participant', label: 'Children and others registered for programs', action: 'clear',
      columns: ['first_name', 'last_name', 'date_of_birth', 'notes'],
      where: 'customer_id = $1',
      set: `first_name = 'Participant', last_name = '(removed)', date_of_birth = DATE '1900-01-01', notes = NULL`,
      reason: 'A program\'s numbers, attendance and fees stay as the council\'s record of the program. The name, date of birth and notes of each person the resident registered (often their children) are removed.',
    },
    {
      entity: 'property.venue_booking_cart', label: 'Bookings of several spaces', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A booking of several spaces is one reference for the spaces booked and the one invoice raised for them, which is a financial record. The link now points at an erased record; each space is handled with the venue booking itself.',
    },
    {
      entity: 'property.ticket_order', label: 'Ticket orders', action: 'clear',
      columns: ['buyer_name', 'buyer_email', 'buyer_phone'],
      where: 'customer_id = $1',
      set: `buyer_name = '(removed)', buyer_email = NULL, buyer_phone = NULL`,
      reason: 'An order, its tickets and its invoice and payment stay as a financial record of the sale. The buyer\'s name, email and phone written on the order are removed; the link now points at an erased record.',
    },
    {
      entity: 'property.ticket', label: 'Tickets bought by the resident', action: 'clear',
      columns: ['holder_name'],
      where: 'order_id IN (SELECT id FROM property.ticket_order WHERE customer_id = $1)',
      set: `holder_name = NULL`,
      reason: 'Each ticket stays as part of the sale and the event\'s attendance. The name printed on it is removed.',
    },
    {
      entity: 'property.ticket_season_pass', label: 'Season passes', action: 'clear',
      columns: ['holder_name'],
      where: 'customer_id = $1',
      set: `holder_name = NULL`,
      reason: 'A season pass stays as part of the sale. The holder\'s name is removed; the link now points at an erased record.',
    },
    {
      entity: 'property.ticket_credit', label: 'Ticket credits', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A credit is money the council holds for the resident, a financial record until it is used, refunded or expires. The link now points at an erased record.',
    },
    {
      entity: 'property.ticket_external_sale', label: 'Tickets bought through another ticketing platform', action: 'clear',
      columns: ['buyer_name', 'buyer_email'],
      where: 'customer_id = $1',
      set: `buyer_name = NULL, buyer_email = NULL, customer_id = NULL`,
      reason: 'A copy of what the other platform holds, pulled in for reporting. The buyer\'s name and email, and the match to the resident, are removed; the platform holds its own record and its own obligations.',
    },
    {
      entity: 'property.venue_program_registration', label: 'Places in programs, and their fees', action: 'keep',
      where: 'customer_id = $1',
      rule: 'FINANCIAL_RECORD_RETAINED',
      reason: 'KEPT. A place in a program, its status and the fee invoice raised for it are the program\'s record and a financial record. The link now points at an erased record; the participant\'s own name and date of birth are cleared on the participant record above.',
    },
    {
      entity: 'property.legacy_archive_record', label: 'Records brought across from the old system', action: 'keep',
      where: 'customer_id = $1',
      rule: 'LEGACY_ARCHIVE_RETAINED',
      reason: 'KEPT. The council\'s own record of what its previous system held, read only and seen only by staff who may see its module. It is sentenced and destroyed through the disposal process, not rewritten on request. The link now points at an erased record.',
    },
    {
      entity: 'property.prosecution', label: 'Prosecutions', action: 'keep',
      where: 'customer_id = $1',
      rule: 'PENALTY_NOTICE_STATUTORY_RECORD',
      reason: 'KEPT. A prosecution is the council\'s record of a matter before a court and of what the court decided, which the council must be able to produce. The link now points at an erased record; the defendant\'s name as charged stays, because that is what the court dealt with.',
    },
    {
      entity: 'property.ranger_inspection', label: 'Ranger inspections', action: 'keep',
      where: 'customer_id = $1',
      rule: 'RANGER_COMPLIANCE_RECORD',
      reason: 'KEPT. An inspection of licensed premises or a firebreak, with what was found, is an investigation record the council must keep. The link now points at an erased record.',
    },
    {
      entity: 'property.ranger_premises', label: 'Licensed premises (kennels, catteries)', action: 'keep',
      where: 'customer_id = $1',
      rule: 'RANGER_COMPLIANCE_RECORD',
      reason: 'KEPT. The licence and its inspection cycle belong to the premises. The link to the holder now points at an erased record.',
    },
    {
      entity: 'property.compliance_case', label: 'Compliance cases (the person the case is about)', action: 'keep',
      where: 'customer_id = $1',
      rule: 'RANGER_COMPLIANCE_RECORD',
      reason: 'KEPT. A case about an alleged breach is an investigation record the council must keep. The link now points at an erased record.',
    },
    {
      entity: 'property.compliance_case', label: 'Compliance cases (the person who complained)', action: 'clear',
      columns: ['complainant_customer_id'],
      where: 'complainant_customer_id = $1',
      rule: 'RANGER_COMPLIANCE_RECORD',
      set: 'complainant_customer_id = NULL',
      reason: 'The case stays; who complained is taken off it, because a complainant is not the subject of the investigation and has no need to stay named on it.',
    },
    {
      entity: 'property.appointment', label: 'Appointments with council staff', action: 'sweep',
      columns: ['subject', 'notes', 'location', 'cancel_reason'],
      where: 'customer_id = $1',
      reason: 'The appointment, its time and the officer who took it are a staff-workload record. Subject and notes are swept — an appointment subject is usually the resident\'s name and their problem.',
    },
    {
      entity: 'property.permit', label: 'Permits and approvals', action: 'clear',
      columns: ['applicant_name', 'holder_reference'],
      where: `applicant_customer_id = $1 AND (expiry_date IS NULL OR expiry_date < current_date)
              AND status NOT IN ('issued','active')`,
      set: 'applicant_name = NULL, holder_reference = NULL',
      rule: 'PERMIT_IN_FORCE',
      reason: 'The permit record survives. The applicant name is removed only from permits that are no longer in force — a permit still in force is an authorisation held by a named person and cannot be anonymised while it operates (see rule PERMIT_IN_FORCE).',
    },
    {
      entity: 'property.permit', label: 'Permit free text', action: 'sweep',
      columns: ['description', 'location', 'notes', 'refused_reason', 'custom_data'],
      where: 'applicant_customer_id = $1',
      reason: 'Description and notes are swept so the permit still says what was permitted.',
    },
    {
      entity: 'property.certificate', label: 'Planning and rates certificates issued', action: 'keep',
      where: 'applicant_customer_id = $1',
      rule: 'CERTIFICATE_LIMITATION_PERIOD',
      reason: 'KEPT while within the limitation period. A s.10.7 planning certificate or a s.603 rates certificate is a statutory representation the council made TO A NAMED PERSON, and who was told what is the whole of its evidentiary value if it is later disputed. Certificates older than the limitation period are de-identified — see rule CERTIFICATE_LIMITATION_PERIOD.',
    },
    {
      entity: 'property.certificate', label: 'Certificates outside the limitation period', action: 'clear',
      columns: ['applicant_name', 'applicant_reference'],
      where: `applicant_customer_id = $1 AND issued_at < now() - interval '6 years'`,
      set: 'applicant_name = NULL, applicant_reference = NULL',
      rule: 'CERTIFICATE_LIMITATION_PERIOD',
      reason: 'Once the six-year limitation period has run there is no live claim the certificate could be evidence in, so the applicant name goes and the certificate stays.',
    },

    // =======================================================================
    // 6. Development applications — a public record
    // =======================================================================
    {
      entity: 'property.da_application', label: 'Development applications', action: 'keep',
      where: 'applicant_customer_id = $1 OR owner_customer_id = $1',
      rule: 'DEVELOPMENT_APPLICATION_PUBLIC_RECORD',
      reason: 'KEPT, INCLUDING THE APPLICANT NAME. A development application and its determination are a public record under the Environmental Planning and Assessment Act 1979 and are held on a public register; the applicant\'s name is part of what is published. A council cannot erase its way out of that obligation. The resident is told this in the decision.',
    },
    {
      // Developer contributions (0461). A party to a planning agreement may be
      // linked to the customer register so the agreement is found from them.
      entity: 'property.planning_agreement_party', label: 'Parties to planning agreements', action: 'keep',
      where: 'customer_id = $1',
      rule: 'PLANNING_AGREEMENT_PUBLIC_REGISTER',
      reason: 'KEPT, INCLUDING THE PARTY NAME. A planning agreement is exhibited publicly before it is entered into and is then on the register of planning agreements the council keeps under the Environmental Planning and Assessment Act 1979, and its parties are part of that record. The resident is told this in the decision.',
    },
    {
      // The governance module (migration 0203) points AT the customer register
      // rather than copying it, so an elected member is one person with one
      // record — which is what lets a councillor request and a council
      // resolution on the same matter be visibly the same person's business.
      // That link is the only reason this table appears in an erasure at all.
      entity: 'property.councillor', label: 'Elected members register', action: 'keep',
      rule: 'PUBLIC_OFFICE_RECORD',
      where: 'customer_id = $1',
      reason: 'KEPT, INCLUDING THE NAME. Who held office, in which ward and for what term is a public record under the Local Government Act 1993, and it is the record that every minute, every division and every declared interest is written against — a resolution recording that "Cr Hale moved the motion" means nothing once the register no longer says who that was. What is erased is the RESIDENT: the customer record holding their private contact details is tombstoned as normal. What survives is the office. The resident is told this in the decision.',
    },
    {
      entity: 'property.councillor', label: 'Contact details of a FORMER elected member', action: 'clear',
      columns: ['email', 'phone'],
      where: `customer_id = $1
              AND (is_active = false OR (term_end IS NOT NULL AND term_end < current_date))`,
      rule: 'PUBLIC_OFFICE_RECORD',
      // The refinement PUBLIC_OFFICE_RECORD needs, and the same split the DA
      // register already makes: what is published about a councillor is the
      // OFFICE — the name, the ward, the party and the term — and while they
      // hold it, the contact details a resident is invited to use. Neither of
      // those survives the term. A personal mobile number kept for ever in a
      // register nobody edits, on the strength of a public-office exemption
      // that stopped applying at the election, is exactly the residue this
      // whole file exists to find.
      reason: 'The office record is kept in full — name, ward, party and term. The email address and telephone number of a member whose term has ENDED are removed: a councillor\'s contact details are published so residents can reach the person holding the office, and that purpose ends with the term. A sitting member\'s details are untouched (see the entry above and rule COUNCILLOR_OR_MAYOR).',
    },
    {
      // A polymorphic edge, like property.communication and property.attachment
      // above: entity_code='customer' + record_id, with no foreign key for the
      // catalogue to find. It is in the plan because it is the one place in the
      // governance module that points DIRECTLY at a resident — "this resolution
      // was about Mrs Jean's request" — and nothing structural would have
      // reached it.
      entity: 'property.gov_link', label: 'Cross-references from council business to this resident', action: 'sweep',
      columns: ['note'],
      where: `entity_code = 'customer' AND record_id = $1`,
      // SWEEP, not delete. The edge is what makes the decision register
      // navigable in both directions — given a councillor request, which
      // resolutions arose from it — and cutting it would leave a resolution
      // about nothing. The edge now points at an erased record, which is the
      // same answer property_role and rate_assessment give; the officer's note
      // on the edge is swept because it is free text about a person.
      reason: 'KEPT, de-identified. The link from a report, resolution or action to this resident\'s record survives so the council\'s decisions still say what they were about, and it now points at an erased record. The note written on the link is swept of anything naming the person.',
    },
    {
      entity: 'property.da_party', label: 'Contact details of DA parties', action: 'clear',
      columns: ['email', 'phone', 'licence_number'],
      where: `customer_id = $1 AND role <> 'applicant'`,
      set: 'email = NULL, phone = NULL, licence_number = NULL',
      reason: 'Names on the public register stay; the private contact details collected to process the application do not, and they were never part of the published record.',
    },
    {
      entity: 'property.da_party', label: 'Contact details of the DA applicant', action: 'clear',
      columns: ['email', 'phone'],
      where: `customer_id = $1 AND role = 'applicant'`,
      set: 'email = NULL, phone = NULL',
      reason: 'The applicant name is public record and stays; their email and phone number are not published and are removed.',
    },
    {
      entity: 'property.da_submission', label: 'Submissions the resident made on a DA', action: 'clear',
      columns: ['submitter_name'],
      where: 'submitter_customer_id = $1',
      set: 'submitter_name = NULL',
      reason: 'A submission on someone else\'s application is counted and considered, but the submitter\'s identity is not part of the published determination. The submission and whether it objected survive; the name goes.',
    },
    {
      entity: 'property.da_submission', label: 'Submission text', action: 'sweep',
      columns: ['summary'],
      where: 'submitter_customer_id = $1',
      reason: 'The substance of the objection is part of the assessment record and stays, swept of the submitter\'s own identifiers.',
    },

    // =======================================================================
    // 7. Notifications and messages sent to the person
    // =======================================================================
    {
      entity: 'property.notification_message', label: 'Notifications addressed to this resident', action: 'redact',
      columns: ['title', 'body', 'link_params', 'merge', 'attachments'],
      where: `customer_id = $1 AND audience = 'customer'`,
      set: `title = NOTICE_LIT, body = NULL, link_params = '{}'::jsonb,`
         + ` merge = '{}'::jsonb, attachments = '[]'::jsonb`,
      /* `merge` and `attachments` arrived with message templates and were the
         kind of omission this whole plan exists to prevent. `merge` holds the
         values the wording filled in - captured at send time, so it survives a
         change of name exactly the way notification_delivery.sent_to survives a
         change of address, and for the same reason. It carries the resident's
         own name, their reference and often their address. `attachments` holds
         the calendar invite on a confirmed appointment, which names them and
         says where they were going to be.
         The whole-database sweep in custtest caught this within an hour of the
         column being added, which is the only reason it is not in the zip. */
      // The message row is not deleted because notification_delivery hangs off it
      // and the delivery rows are the evidence that the council told somebody
      // something. Redacting the content keeps that evidence and destroys the
      // content, which was written specifically about this person.
      reason: 'A message written specifically to this resident ("your property claim for 9 Poplar Avenue was approved") is about them. The content is destroyed; the fact that a message was sent, and when, survives.',
    },
    {
      entity: 'property.notification_delivery', label: 'Notification delivery records', action: 'clear',
      columns: ['sent_to', 'error'],
      where: 'customer_id = $1',
      set: 'sent_to = NULL, error = NULL',
      // sent_to is the address the message actually went to, captured at send
      // time — so it survives a change of email and it is the single most
      // commonly missed copy of a resident's contact details in a system like
      // this. `error` routinely contains the address too ("550 no such user
      // gloria@…").
      reason: 'The channel, status and timestamp survive as proof of what was sent and whether it arrived. The address it was sent to — captured at send time, so it outlives every later change — is destroyed, and so is any delivery error, which usually quotes the address back.',
    },
    {
      /* THE REGISTER OF REMINDERS SENT TO THIS PERSON (migration 0299).
       *
       * One row per reminder actually sent, and its whole job is to stop the
       * sweep sending the same one again — the unique index on (watch_key,
       * record_id, due_date, lead_days) is what makes a sixty-second tick safe.
       *
       * SO THE ROW SURVIVES AND THE PERSON GOES. Deleting the row would be
       * worse than useless: the records it is about (a permit, an invoice, a
       * rates instalment) are kept by law, so the permit is still there, still
       * expiring, and with its reminder row gone the next sweep would send a
       * reminder to a tombstoned customer who asked to be forgotten. Clearing
       * the link keeps the claim ("this was reminded about, on this date") and
       * destroys the only thing on the row that is about a person.
       *
       * Nothing else on the row names anybody: watch_key is a code, record_id is
       * a foreign key to the record itself, and the dates are dates. There is no
       * body and no address — what was SAID is the notification, which the two
       * entries above redact. */
      entity: 'property.due_reminder', label: 'Reminders sent to this resident before a due date', action: 'clear',
      columns: ['customer_id'],
      where: 'customer_id = $1',
      set: 'customer_id = NULL',
      reason: 'The fact that a reminder was sent, about which record and on what date, survives — it is what stops the council sending it again. The link to the person is destroyed, and the wording of each reminder is destroyed with the notification it was sent as.',
    },
    {
      entity: 'property.notification_preference', label: 'Notification preferences', action: 'keep',
      where: 'customer_id = $1',
      reason: 'KEPT. These rows hold no personal information — a category and an on/off — and they are the record of what the person consented to receive.',
    },
    {
      entity: 'property.notification_channel_preference', label: 'Channel preferences', action: 'keep',
      where: 'customer_id = $1',
      reason: 'KEPT. A channel and an on/off switch, with no personal information in the row, recording which channels the person had agreed to be contacted on.',
    },

    // =======================================================================
    // 8. Communications, attachments and generated documents
    // =======================================================================
    /* ------------------------------------------------------------------------
     * THE SENT COPIES COME FIRST, AND THE ORDER IS THE WHOLE OF THE DESIGN.
     *
     * Migration 0276 keeps the actual message a resident received: the subject,
     * the sender, the address it went to, the rendered HTML body and whatever was
     * attached. It is the most disclosing thing this plan reaches — a resident's
     * name, their address, the request they made and what the council told them
     * about it, in full sentences, in a text column.
     *
     * It is reached through `property.communication.sent_message_id`, so these
     * three entries HAVE TO RUN BEFORE the communication entry below them. The
     * plan is applied in array order (PrivacyService, phase 3), and once the
     * timeline rows are gone there is nothing left to navigate through: the
     * archive would be certified as erased while sitting there in full. The
     * position of these entries in this array is load-bearing and that is why it
     * is written down here rather than left to whoever adds the next entry.
     *
     * AND EVERY ONE OF THE THREE ASKS THE SAME QUESTION, through `sentToPerson`
     * above, and none of them navigates through another. That is the second half of the ordering rule and the
     * one that is easy to get wrong. This product holds that the preview and the
     * execution are incapable of disagreeing - `PrivacyService` builds both from
     * this one function, and db/custtest.js asserts line by line that every row
     * of the plan a records officer READ matches what execution actually DID. An
     * entry whose `where` is answered differently once an earlier entry has run
     * breaks that silently and in the worst direction: it previews as 0 and then
     * deletes. "The bodies of the messages this erasure just deleted" is exactly
     * that mistake, because by the time it runs, it has. So every predicate below
     * hangs off the timeline rows, which nothing touches until the entry after
     * them, and each of the three counts the same rows at preview time and at
     * execution time. Measured: written the other way round, the body entry
     * previewed 0 and destroyed 5.
     * --------------------------------------------------------------------- */
    {
      entity: 'property.sent_message_part', label: 'The bodies of emails sent to this person', action: 'delete',
      columns: ['content'],
      /* ---- "THIS PERSON'S MESSAGES USE IT AND NOBODY ELSE'S DOES" ----------
       *
       * A body is stored ONCE and shared by every message that sent those exact
       * words (0276 has the volume argument and the measurements). So "does this
       * body belong to the resident" is the wrong question, and "does any message
       * that is not theirs still need it" is the right one.
       *
       * AND A BODY SHARED WITH SOMEBODY ELSE'S MESSAGE CANNOT NAME THIS RESIDENT.
       * Sharing means the bytes are IDENTICAL, so a body carrying "Dear Gloria
       * Jean," can only be shared with another message that also said "Dear Gloria
       * Jean," - that is, with another of her own. A shared survivor is a standard
       * notice with nobody's name in it. That argument is what makes this
       * predicate exact, and `PrivacyService.finalSweep` is what proves it: the
       * body is a `text` column precisely so the post-erasure search can look
       * inside it, and a surviving body mentioning the person would be reported as
       * remaining. It is a bytea in no version of this design, for that reason.
       *
       * IT RUNS FIRST, BEFORE THE MESSAGES THAT POINT AT IT, and the foreign keys
       * are what allow that: `sent_message.html_part_id` and `text_part_id` are
       * ON DELETE SET NULL (0276), which leaves a message in exactly the state the
       * retention sweep leaves a disposed one. The message rows are deleted by the
       * entry two below regardless; the nulling is what makes the entries
       * independent of one another, and independence is what keeps the preview
       * honest. */
      where: `id IN (
        SELECT p.id FROM property.sent_message_part p
         WHERE EXISTS (SELECT 1 FROM property.sent_message m
                        WHERE (m.html_part_id = p.id OR m.text_part_id = p.id)
                          AND ${sentToPerson('m')})
           AND NOT EXISTS (SELECT 1 FROM property.sent_message m2
                            WHERE (m2.html_part_id = p.id OR m2.text_part_id = p.id)
                              AND NOT ${sentToPerson('m2')}))`,
      reason: 'The rendered body of each email sent to this person, holding their name, their address and the substance of what the council wrote to them. A body is stored once and shared by every message that said exactly those words, so it is destroyed unless a message that is not this person\'s still needs it - and a body that survives is one whose words name nobody.',
    },
    {
      entity: 'property.sent_message_attachment', label: 'Files attached to emails sent to this person', action: 'delete',
      columns: ['filename', 'content_type', 'byte_length', 'sha256'],
      where: `sent_message_id IN (SELECT m.id FROM property.sent_message m
                                   WHERE ${sentToPerson('m')})`,
      // Named explicitly even though ON DELETE CASCADE from the entry below would
      // take them anyway. A statement of account, a tax invoice, a dunning notice
      // and a certificate are the documents a resident is most likely to be asking
      // about, and a certificate that does not say the council destroyed them says
      // less than it should. The rows are counted and printed.
      reason: 'The statements, invoices, notices and certificates that travelled out with those emails, as they were sent. Deleted, bytes and all.',
    },
    {
      entity: 'property.sent_message', label: 'The sent copies of emails to this person', action: 'delete',
      columns: ['subject', 'to_address', 'from_email', 'message_id', 'error'],
      where: `id IN (SELECT m.id FROM property.sent_message m WHERE ${sentToPerson('m')})`,
      reason: 'The email itself, as the person received it: the subject, the address it was sent to and the message that was sent. This is correspondence WITH the person and there is no argument for keeping it after the timeline entry it belongs to has gone. Deleted.',
    },
    {
      entity: 'property.communication', label: 'Communications on the customer file', action: 'delete',
      columns: ['subject', 'body'],
      where: `entity_code = 'customer' AND record_id = $1`,
      // Polymorphic — there is no foreign key to derive this from, which is
      // exactly why the merge names it by hand too. The subject line of an SMS
      // in this table is literally "SMS to 0401270189".
      reason: 'Emails, SMS and notes filed against the customer are correspondence WITH the person. Subject lines here routinely contain the mobile number or the address. Deleted.',
    },
    {
      entity: 'property.attachment', label: 'Files attached to the customer record', action: 'delete',
      columns: ['file_name', 'checksum_sha256', 'storage_path'],
      where: `entity_code = 'customer' AND record_id = $1`,
      files: { storageCol: 'storage', keyCol: 'storage_path' },
      reason: 'Identity documents, letters and scans filed against the person. Deleted from the database and from the file store.',
    },
    {
      /* THE DOCUMENTS ON A HARDSHIP APPLICATION, which were reached by nothing.
       *
       * property.attachment is polymorphic, so an entry here covers ONE
       * entity_code and no more; the entry above covers 'customer' and was the
       * only one. A hardship application is its own file and its documents carry
       * its own entity_code (records/file-parts.ts argues at length that it must
       * be its own register, precisely BECAUSE it holds income statements and
       * medical certificates), so every one of them fell outside the plan. An
       * erasure ran, verified, certified and reported success, and left the
       * resident's CENTRELINK INCOME STATEMENT in the database and on the file
       * share. The council could not honour the request it had just certified.
       *
       * The global sweep hid how bad it was rather than covering it: the file NAME
       * is swept for the person's name (privacy.service.ts GLOBAL_SWEEP), so the
       * register looked clean afterwards while the bytes were still there.
       *
       * IT IS A DELETE AND NOT A SWEEP, and that follows the decision this plan
       * already made one entry at a time. The hardship entry in section 3 redacts
       * the `documents` column with the reason "the supporting evidence does not
       * [survive]": household income, pension type, Centrelink reference,
       * pensioner card number. `documents` is only the CHECKLIST of what was
       * supplied. The supplied files themselves are the same evidence and get the
       * same answer, and HARDSHIP_DECISION_RETAINED keeps what is genuinely the
       * council's record (the relief type, amount, status, decision date, reason
       * and conditions) on the application row, where it is not a file.
       *
       * The subselect is by applicant_customer_id, which is how the application
       * names the person: the applicant is not always the ratepayer of record, and
       * RatesService.decideHardship already relies on that distinction to notify
       * the right person. Going via the assessment's ratepayer instead would miss
       * the carer or family member who applied, and erase somebody else's file. */
      entity: 'property.attachment', label: 'Documents supplied with a rates hardship application', action: 'delete',
      columns: ['file_name', 'checksum_sha256', 'storage_path'],
      where: `entity_code = 'hardship_application'
                AND record_id IN (SELECT id FROM property.hardship_application WHERE applicant_customer_id = $1)`,
      files: { storageCol: 'storage', keyCol: 'storage_path' },
      reason: 'The Centrelink income statement, bank statements, payslips and medical certificates the person supplied to prove hardship. Collected for one decision, which has been made. Deleted from the database and from the file store; the DECISION survives on the application itself under HARDSHIP_DECISION_RETAINED.',
    },
    {
      /* THE DOCUMENTS ON A SUNDRY INVOICE RAISED AGAINST THE PERSON.
       *
       * The third entity_code, and it arrives with the register. Finance gained
       * attachable records this delivery (records/record-registers.ts), and of the
       * seven exactly one of them can be a file about a RESIDENT: a sundry invoice
       * is raised against a debtor, and `property.ar_debtor.customer_id` says when
       * that debtor is a person on the customer register rather than a company, a
       * trust or an estate. What gets filed against such an invoice is the signed
       * hire agreement, the correspondence about a disputed amount, the photograph
       * of the damage being charged for.
       *
       * THE OTHER SIX ARE DELIBERATELY NOT HERE, and that is a decision rather
       * than an omission. A supplier bill, a purchase order, a requisition, a
       * tender, a contract and a journal are records of the council's dealings
       * with BUSINESSES. A sole trader is a person, and `property.ap_creditor`
       * holds no customer_id and never has — a creditor is not on the customer
       * register — so there is nothing for an erasure of a customer to match on,
       * and inventing a join by name would erase a supplier's invoices because
       * somebody with the same name asked to be forgotten. If a council ever links
       * a creditor to a customer, this is the entry that needs a sibling, and the
       * census check in privacy.service.ts will say so on the day the foreign key
       * lands rather than leaving it to be noticed.
       *
       * IT IS A DELETE, like the two above, and THE INVOICE ITSELF SURVIVES
       * UNTOUCHED. That is the whole shape of this entry: the money is a financial
       * transaction with a seven-year statutory minimum behind it (GA28-07.01.01,
       * quoted at length in db/seed/0135), and an erasure does not reach it. What
       * goes is the paperwork filed against it, which is about the person and is
       * not the transaction. The debtor's own name on the invoice is handled where
       * every other customer-derived name is, by the tombstone on the customer row
       * and the global sweep. */
      entity: 'property.attachment', label: 'Files attached to a sundry invoice raised against the person', action: 'delete',
      columns: ['file_name', 'checksum_sha256', 'storage_path'],
      where: `entity_code = 'ar_invoice'
                AND record_id IN (SELECT i.id FROM property.ar_invoice i
                                    JOIN property.ar_debtor d ON d.id = i.debtor_id
                                   WHERE d.customer_id = $1)`,
      files: { storageCol: 'storage', keyCol: 'storage_path' },
      reason: 'Agreements, correspondence and photographs filed against a sundry invoice raised against the person. Deleted from the database and from the file store. The invoice, the amount and the payments against it are a financial transaction the council must keep, and are not touched.',
    },
    {
      /* A signature given on a council form (build 45). The submission's answers
         are destroyed below; the signature drawn beside them goes with them. */
      entity: 'meta.screen_signature', label: 'Signatures given on council forms', action: 'clear',
      columns: ['signer_name', 'signature_png', 'ip', 'device'],
      where: 'submission_id IN (SELECT id FROM meta.screen_submission WHERE submitted_by_customer = $1)',
      set: `signer_name = '[erased]', signature_png = NULL, ip = NULL, device = NULL`,
      reason: 'The answers to a council form are destroyed on erasure, so the signature given with them goes too; the fact that the form was signed, when, and the hash stay with the submission.',
    },
    {
      /* A form saved for later (build 45). It was never sent, so nothing in it is a record. */
      entity: 'meta.screen_draft', label: 'Council forms saved to finish later', action: 'delete',
      columns: ['data'],
      where: 'customer_id = $1',
      reason: 'A draft was never sent to the council, so it is not a record of anything; it goes entirely.',
    },
    {
      /* Documents sent for signature (build 45). A document the person signed is
         the signed agreement itself, kept like any other agreement on the record
         it came from. One never signed holds nothing the council needs. */
      entity: 'property.sign_party', label: 'Their part in documents sent for signature', action: 'clear',
      columns: ['name', 'email', 'typed_name', 'signature_png', 'ip', 'device', 'decline_reason'],
      where: `customer_id = $1 AND status <> 'signed'`,
      set: `name = '[erased]', email = NULL, typed_name = NULL, signature_png = NULL, ip = NULL, device = NULL, decline_reason = NULL`,
      reason: 'Where the person never signed, their name, address, device and any reason they gave go. Where they signed, the signature is part of an agreement the council holds and is kept with the signed copy on the record it came from.',
    },
    {
      entity: 'property.sign_request', label: 'Documents sent to them for signature', action: 'keep',
      where: 'customer_id = $1',
      rule: 'LEGAL_INSTRUMENT_PARTY',
      reason: 'KEPT. The document and its signed copy are an agreement the council is a party to, such as a hire agreement, kept for as long as the record it was sent from.',
    },
    {
      entity: 'meta.screen_submission', label: 'Low-code form submissions', action: 'redact',
      columns: ['data'],
      where: 'submitted_by_customer = $1',
      set: `data = '${REDACTED_JSON}'::jsonb`,
      // A council-designed form can ask anything at all, so there is no way to
      // decide field by field what is personal in it. The whole payload goes.
      reason: 'A form built in the low-code designer can ask for anything, so nothing about the shape of the answers can be assumed. The entire submitted payload is destroyed; the fact that the form was submitted, and when, survives.',
    },

    // =======================================================================
    // 9. Community engagement — a SEPARATE identity, linked only by email
    // =======================================================================
    // property.engagement_participant is a self-registration account for the
    // "Have Your Say" side of the council. It holds a username, an email, a
    // password hash, a full name, a suburb, a postcode, a GENDER and an AGE
    // BAND — and it has NO foreign key to property.customer at all, so the
    // catalogue query that finds every other table finds nothing here. It is
    // matched on email address, which is the only link that exists.
    {
      entity: 'property.engagement_response', label: 'Survey responses', action: 'redact',
      columns: ['demographics'],
      where: `participant_id IN (SELECT id FROM property.engagement_participant
                                  WHERE email = (SELECT email FROM property.customer WHERE id = $1))`,
      set: `demographics = '${REDACTED_JSON}'::jsonb`,
      reason: 'The response is kept so the consultation\'s totals do not change — a survey result that moves after the fact is not a survey result. The demographic snapshot attached to it is destroyed.',
    },
    {
      entity: 'property.engagement_answer', label: 'Survey answers', action: 'sweep',
      columns: ['value'],
      where: `response_id IN (SELECT r.id FROM property.engagement_response r
                               JOIN property.engagement_participant p ON p.id = r.participant_id
                              WHERE p.email = (SELECT email FROM property.customer WHERE id = $1))`,
      reason: 'Free-text answers are kept for the consultation report and swept of anything naming the person who wrote them.',
    },
    {
      entity: 'property.engagement_comment', label: 'Comments on engagement projects', action: 'sweep',
      columns: ['body'],
      where: `participant_id IN (SELECT id FROM property.engagement_participant
                                  WHERE email = (SELECT email FROM property.customer WHERE id = $1))`,
      reason: 'A published comment is a contribution to a public consultation and stays; it is swept so the person who made it is no longer named in it.',
    },

    {
      // LAST of the engagement entries, deliberately: every one of them finds
      // its rows through this participant's email address, so tokenising it
      // first would leave the survey answers and comments untouched while
      // truthfully reporting that nothing matched.
      entity: 'property.engagement_participant', label: 'Community engagement account', action: 'token',
      columns: ['username', 'email', 'password_hash', 'full_name', 'suburb', 'postcode',
                'gender', 'age_band', 'areas_of_interest'],
      where: `email IS NOT NULL AND email = (SELECT email FROM property.customer WHERE id = $1)`,
      set: `username = ('erased-' || gen_random_uuid()::text)::citext,
            email = ('erased-' || gen_random_uuid()::text || '@erased.invalid')::citext,
            password_hash = NULL, full_name = NULL, suburb = NULL, postcode = NULL,
            gender = NULL, age_band = NULL, areas_of_interest = NULL,
            is_active = false, subscribed = false`,
      reason: 'A separate self-registration identity with its own login, name, suburb, postcode, gender and age band. It has NO foreign key to the customer record, so it is found by matching the email address — the only link that exists. Gender and age band are demographic information collected for consultation reporting and have no purpose once the person is erased.',
    },
    // =======================================================================
    // 9a. The stakeholder CRM — a THIRD separate identity, linked only by email
    // =======================================================================
    // property.community_contact is the "who does the council talk to" register:
    // a title, a first name, a surname, a position, an email, a phone, a mobile,
    // a street address and a consent flag per channel. Like the engagement
    // account above it has NO foreign key to property.customer — a person is in
    // it because they chair the tennis club, not because they pay rates — so the
    // catalogue query that finds every other table finds nothing here, and the
    // email address is again the only link that exists.
    {
      // FIRST, and the order is load-bearing for the third time in this file:
      // this finds its rows THROUGH the contact's email, which the entry below
      // is about to replace with a random one.
      entity: 'property.community_campaign_recipient', label: 'Campaign messages sent to this person', action: 'clear',
      columns: ['to_address', 'error'],
      where: `contact_id IN (SELECT id FROM property.community_contact
                              WHERE email IS NOT NULL
                                AND lower(email) = lower((SELECT email::text FROM property.customer WHERE id = $1)))`,
      set: 'to_address = NULL, error = NULL',
      reason: 'The record that a campaign message was sent, on what channel and whether it arrived, survives — that is what a council reports on its engagement. The address it went to, captured at send time, and any delivery error (which quotes the address back) are destroyed.',
    },
    {
      entity: 'property.community_contact', label: 'Stakeholder contact record', action: 'tombstone',
      columns: ['title', 'first_name', 'surname', 'position', 'email', 'phone', 'mobile',
                'address_line1', 'address_line2', 'suburb', 'state', 'postcode', 'website', 'notes'],
      where: `email IS NOT NULL
              AND lower(email) = lower((SELECT email::text FROM property.customer WHERE id = $1))`,
      // surname is NOT NULL in this register (a contact with no name is not a
      // contact), so it is tombstoned rather than cleared; verify_token goes
      // because it is a live capability — it is what a "confirm your details"
      // link in an old email carries, and an erased person must not be able to
      // walk back in through one.
      set: `title = NULL, first_name = NULL, surname = TOMBSTONE, position = NULL,
            email = NULL, phone = NULL, mobile = NULL, address_line1 = NULL, address_line2 = NULL,
            suburb = NULL, state = NULL, postcode = NULL, website = NULL, notes = NULL,
            verify_token = NULL, consent_email = false, consent_sms = false,
            unsubscribed = true, is_active = false`,
      reason: 'A separate contact register with its own name, position, email, phone, postal address and consent flags, held because the council deals with this person — not because they are a ratepayer. It has NO foreign key to the customer record and is found by matching the email address, the only link there is. The row is kept, unsubscribed and de-identified, so the campaign history above still counts a recipient; everything that identifies the person goes, including the verification token that would let an old link re-open the record.',
    },

    // =======================================================================
    // 9b. Community EVENTS — an attendee list, and what was sent about it
    // =======================================================================
    // Unlike the "Have Your Say" account above, these DO have a foreign key to
    // property.customer, so the catalogue check finds them and would block every
    // erasure in the system until somebody decided what happens to them. That is
    // the mechanism working: the person who added the table is the person who
    // has to make the decision.
    {
      // FIRST of the two, and the order is load-bearing: this entry finds its
      // rows THROUGH the attendee's customer_id, which the entry below is about
      // to null. Reversed, it would match nothing and report, truthfully and
      // uselessly, that it had erased zero rows — the same trap the community
      // engagement account above is arranged around.
      entity: 'property.community_event_invitation', label: 'Event invitations and notices sent to this resident',
      action: 'clear',
      columns: ['to_address', 'body', 'error'],
      where: 'attendee_id IN (SELECT id FROM property.community_event_attendee WHERE customer_id = $1)',
      set: `to_address = NULL, body = NOTICE_LIT, error = NULL`,
      // `to_address` is the address the invitation ACTUALLY went to, captured at
      // send time — so it survives every later change of email and is the copy
      // most easily missed. `body` greets the person by name and carries their
      // own RSVP link. `error` habitually quotes the address straight back
      // ("550 no such user gloria@…"). The channel, the status and the
      // timestamp stay: they are the council's record that this person was
      // invited and whether it arrived.
      reason: 'The record that an invitation or notice was sent, on what channel and whether it arrived, survives. The address it was sent to, the message body (which names the person and carries their personal response link) and any delivery error are destroyed.',
    },
    {
      entity: 'property.community_event_attendee', label: 'Event attendance and RSVPs', action: 'tombstone',
      columns: ['person_name', 'person_email', 'person_phone', 'person_organisation', 'rsvp_note', 'notes'],
      where: 'customer_id = $1',
      set: `customer_id = NULL, person_name = TOMBSTONE, person_email = NULL, person_phone = NULL,
            person_organisation = NULL, rsvp_note = NULL, notes = NULL, rsvp_token_nonce = NULL`,
      /*
       * TOMBSTONED, not deleted, and the choice is a close one worth stating.
       *
       * Deleting would be defensible — an attendee row is not a transaction and
       * has no statutory retention. It is rejected because the row is also a
       * HEADCOUNT: "forty-one people attended the Youth Services Forum" is a
       * genuine engagement statistic that a council reports, and an erasure
       * quietly changing the attendance of a meeting held two years ago is an
       * erasure rewriting history rather than de-identifying it. The meeting had
       * forty-one people at it either way.
       *
       * So the seat stays and the person goes: the link to the customer record
       * is cut, the RSVP note (their own words, often "I'll bring my daughter")
       * and the officer's notes are destroyed, and the row becomes an anonymous
       * attendance.
       *
       * person_name is SET rather than cleared because the table's CHECK
       * requires exactly one of contact_id, customer_id and person_name — with
       * the customer link cut, blanking the name too would leave a row the
       * database considers illegal rather than empty.
       *
       * rsvp_token_nonce goes with it, which REVOKES any RSVP link still sitting
       * in an inbox. An erased person must not be able to answer an invitation.
       */
      reason: 'The attendance itself is kept, de-identified: an event that forty-one people came to still had forty-one people at it, and an erasure should not rewrite the attendance of a past meeting. The link to the resident, their RSVP note, the officer\'s notes and their response link are all destroyed.',
    },

    // =======================================================================
    // 10. The driving range / membership module
    // =======================================================================
    {
      entity: 'property.range_enrolment', label: 'Program enrolments', action: 'clear',
      columns: ['participant_name', 'member_id'],
      where: 'customer_id = $1',
      // member_id is cleared FIRST because range_household_member is deleted
      // below and this is the reference that would stop it.
      set: 'participant_name = NULL, member_id = NULL',
      reason: 'The enrolment survives as a record of a place taken in a program; the participant name and the link to the household member do not.',
    },
    {
      entity: 'property.range_household_member', label: 'Household members (family on the account)', action: 'delete',
      columns: ['full_name', 'date_of_birth', 'emergency_contact', 'medical_notes'],
      where: 'customer_id = $1',
      // The single most sensitive table reached by an erasure. A household
      // member is usually a child: full name, DATE OF BIRTH, an emergency
      // contact and MEDICAL NOTES, none of it about the account holder and none
      // of it with any purpose once the account is gone.
      reason: 'Deleted outright. These rows hold OTHER PEOPLE — usually children on a family account — with a full name, date of birth, an emergency contact and medical notes. None of it has any purpose once the account is erased, and none of it is a transaction.',
    },
    {
      entity: 'property.range_notification', label: 'Range messages sent', action: 'delete',
      columns: ['recipient', 'subject', 'body'],
      where: 'customer_id = $1',
      reason: 'A log of messages sent to the person, holding the recipient address and the message body. Deleted.',
    },
    {
      entity: 'property.range_voucher', label: 'Vouchers purchased', action: 'clear',
      columns: ['recipient_name'],
      where: 'purchaser_id = $1',
      set: 'recipient_name = NULL',
      reason: 'The voucher and its remaining value survive (it is money owed); the name of the person it was bought for is removed.',
    },
    {
      entity: 'property.range_booking', label: 'Range bookings', action: 'sweep',
      columns: ['note'],
      where: 'customer_id = $1',
      reason: 'Bookings and their fees survive; notes are swept.',
    },
    {
      entity: 'property.range_lesson', label: 'Coaching lessons', action: 'sweep',
      columns: ['note'],
      where: 'customer_id = $1',
      reason: 'Lessons and their fees survive; notes are swept.',
    },
    {
      entity: 'property.range_order', label: 'Range orders', action: 'sweep',
      columns: ['description'],
      where: 'customer_id = $1',
      reason: 'KEPT — an order is a sale. The description is swept.',
    },
    {
      entity: 'property.range_ball_movement', label: 'Ball balance movements', action: 'keep',
      where: 'customer_id = $1',
      // The one table in the system that REFUSES to be de-identified, and it
      // refuses for a good reason: property.range_ledger_immutable() raises on
      // any update, because this is an append-only balance ledger and a ledger
      // you can quietly rewrite is not a ledger. Dropping that control to
      // satisfy a privacy request would trade a real integrity guarantee for a
      // cosmetic one, so the erasure does not try — it reports the rows instead,
      // and a person decides (the same answer as a WHS record). Its columns are
      // a quantity, a reason code and a free-text detail; the link to the person
      // is broken by the customer row being erased either way.
      reason: 'KEPT. An append-only ledger protected by an immutability trigger — it cannot be edited, by this or by anything else, without removing a control that exists to stop a balance ledger being rewritten. The link to the person is broken because the customer record is erased; any free-text detail is reported for an officer to deal with.',
    },
    {
      entity: 'property.range_ball_balance', label: 'Ball balance', action: 'keep',
      where: 'customer_id = $1',
      reason: 'KEPT. A number and an expiry date; no personal information.',
    },
    {
      entity: 'property.range_waitlist', label: 'Range waitlist', action: 'delete',
      where: 'customer_id = $1',
      reason: 'A waitlist entry is a live intention, not a record of anything that happened. Deleted.',
    },

    // =======================================================================
    // 11. LAST: the person's own record, and the workflow's copy of them
    // =======================================================================
    // Deliberately the final mutation in the plan, and the ORDER IS load-bearing.
    // Several entries above find their rows THROUGH this row — the community
    // engagement account is matched on `(SELECT email FROM property.customer …)`,
    // because it has no foreign key and the email address is the only link that
    // exists. Tombstoning the customer first would null that email and those
    // entries would then match nothing and report, truthfully and uselessly,
    // that they had erased zero rows.
    {
      entity: 'property.customer', label: 'Customer record', action: 'tombstone',
      // `columns` is the list of PERSONAL columns. The SET clause below also
      // writes is_active, postal_address_status, erased_at and erasure_request_id,
      // and those are deliberately absent here: they say something about the
      // RECORD rather than about the person, they are what a later reader needs
      // to understand that this row was erased, and putting them in this list
      // would have the audit scrub overwrite them in the history too.
      columns: ['full_name', 'first_name', 'middle_names', 'last_name', 'business_name',
                'email', 'phone', 'mobile', 'postal_line1', 'postal_line2', 'postal_suburb',
                'postal_state', 'postal_postcode', 'postal_dpid', 'postal_barcode',
                'postal_barcode_fcc', 'postal_validated_at', 'title_id', 'company_category_id',
                'customer_type_id', 'is_pensioner', 'subsidy_percentage', 'custom_data'],
      // `erased_at IS NULL` makes a SECOND erasure of the same person a no-op on
      // this row rather than a re-labelling. Without it the record would be
      // re-tombstoned under the new request number, orphaning the certificate
      // issued for the first one — which is the document the resident holds.
      where: 'id = $1 AND erased_at IS NULL',
      // full_name is NOT NULL and there is a BEFORE trigger (maintain_customer_name)
      // that rebuilds it from first/last/business — clearing those three and
      // setting full_name in the same statement is what makes the tombstone stick.
      //
      // customer_number is deliberately NOT cleared: it is a system-assigned
      // reference that appears on receipts and in general-ledger narrations, it
      // says nothing about the person, and it is what lets the council prove
      // which record was erased without naming who was in it.
      //
      // is_pensioner and subsidy_percentage go because pensioner status is
      // information about a person's circumstances, not about a transaction; the
      // rebate that was actually applied lives on the assessment and stays.
      set: `full_name = TOMBSTONE, first_name = NULL, middle_names = NULL, last_name = NULL,
            business_name = NULL, email = NULL, phone = NULL, mobile = NULL,
            postal_line1 = NULL, postal_line2 = NULL, postal_suburb = NULL, postal_state = NULL,
            postal_postcode = NULL, postal_dpid = NULL, postal_barcode = NULL,
            postal_barcode_fcc = NULL, postal_validated_at = NULL, postal_address_status = 'unverified',
            title_id = NULL, company_category_id = NULL, customer_type_id = NULL,
            is_pensioner = false, subsidy_percentage = NULL, custom_data = '{}'::jsonb,
            is_active = false, erased_at = now(), erasure_request_id = REQUEST_ID`,
      reason: 'The name, contact details, postal address and any custom fields are removed. The record itself survives so that the transactions referencing it stay intact; the council reference number and the consent history survive as evidence.',
    },
    {
      entity: 'property.erasure_request', label: 'Erasure requests for this resident', action: 'clear',
      columns: ['requester_name', 'requester_contact', 'identity_evidence', 'grounds'],
      where: 'customer_id = $1',
      set: 'requester_name = NULL, requester_contact = NULL, identity_evidence = NULL, grounds = NULL',
      // The privacy workflow's OWN copy of the person. It holds who asked, how
      // to contact them, what identity document was sighted and why they asked,
      // because none of those can be checked after the fact — and then it holds
      // them forever unless something takes them out. A process that permanently
      // files the name and the driver-licence details of every resident who ever
      // asked to be forgotten has moved the problem, not solved it.
      //
      // It is in the PLAN, not only in the completion step, for two reasons: it
      // appears in the preview so the officer can see it, and it covers EVERY
      // request ever raised about this person, including ones refused or
      // withdrawn years ago.
      reason: 'The erasure workflow\'s own record of the person — who asked, their contact details, the identity evidence sighted and the grounds — is erased with everything else. What survives is the decision: who verified, who assessed, who approved, who carried it out, and when.',
    },
    {
      entity: 'property.erasure_request', label: 'Erasure assessment and decision text', action: 'sweep',
      columns: ['assessment_notes', 'decision_reason', 'preview'],
      where: 'customer_id = $1',
      // The decision has to survive — it is the council's answer to the resident
      // and to the Privacy Commissioner. An officer who typed the resident's name
      // into it, or a preview snapshot taken before the erasure, must not.
      reason: 'The assessment notes, the decision reason and the stored preview all survive as evidence, swept of anything that names the person they are about.',
    },

    // =======================================================================
    // 11b. THE THREE REGISTERS — migration 0305
    //
    // The cemetery register is the only one in this product that is about a
    // resident's FAMILY rather than about the council's own business, and it is
    // where an erasure request meets a record that is never destroyed. The
    // split is the same one the whole of this file is built on: the record
    // survives and the living person's own detail does not.
    // =======================================================================
    {
      entity: 'property.cemetery_interment', label: 'Interments this person arranged', action: 'clear',
      columns: ['applicant_name', 'applicant_contact'],
      where: 'applicant_customer_id = $1',
      set: 'applicant_name = NULL, applicant_contact = NULL',
      rule: 'INTERMENT_REGISTER_PERMANENT',
      reason: 'KEPT, with the applicant de-identified. The register of interments is required by the Cemeteries and Crematoria Act 2013 and in NSW is retained as a State archive, so the entry itself is never destroyed: the deceased\'s name, the date of death, the date of interment and the plot are what the register IS. What belongs to the living person who made the request is their own name, their own phone number and the link to their customer record, and those go. The entry about the deceased is not this person\'s personal information: the Privacy and Personal Information Protection Act protects living individuals.',
    },
    {
      entity: 'property.cemetery_interment', label: 'Officer notes on an interment', action: 'sweep',
      columns: ['note'],
      where: 'applicant_customer_id = $1',
      reason: 'The note is swept for anything naming the living applicant, so the register entry still says what was done without saying who asked for it.',
    },
    {
      entity: 'property.cemetery_right', label: 'Rights of burial held', action: 'clear',
      columns: ['holder_contact', 'holder_address'],
      where: 'holder_customer_id = $1',
      set: 'holder_contact = NULL, holder_address = NULL',
      rule: 'BURIAL_RIGHT_IN_FORCE',
      reason: 'KEPT, with the council\'s contact detail removed. `holder_name` SURVIVES, which is the one place in this file where a name is kept on a record about a living resident, and the reason is that the right of burial is an interest in land: it is the authority on which the council permits the next interment in that plot, and it can be transferred or inherited. A council that could not say who holds it could neither honour it nor refuse somebody else. The phone number and postal address the council kept to write to the holder are not part of the right, and they go.',
    },
    {
      entity: 'property.lease_agreement', label: 'Leases and licences over council land', action: 'clear',
      columns: ['lessee_contact'],
      where: 'lessee_customer_id = $1',
      set: 'lessee_contact = NULL',
      rule: 'LEASE_OR_LICENCE_IN_FORCE',
      reason: 'KEPT, with the contact detail removed. `lessee_name` survives because a lease or licence is a contract the council is a party to, and over community land it is one the council granted after public notice under s.47 or s.47A of the Local Government Act. The council cannot be a party to an agreement whose other party it has forgotten. The rent schedule, the invoices raised and the obligations are about the agreement and are untouched.',
    },
    {
      entity: 'property.lease_obligation', label: 'Notes on a lease obligation', action: 'sweep',
      columns: ['detail', 'satisfied_note', 'note'],
      where: 'lease_id IN (SELECT id FROM property.lease_agreement WHERE lessee_customer_id = $1)',
      reason: 'An obligation is a thing the lessee had to do, and the notes against it are free text an officer typed, which is where a resident\'s personal circumstances end up. Swept, so the obligation still says what was required and whether it was met.',
    },
    {
      entity: 'property.legal_document', label: 'Deeds and agreements naming this person', action: 'keep',
      where: 'party_customer_id = $1',
      rule: 'LEGAL_INSTRUMENT_PARTY',
      reason: 'KEPT. A deed, a land title dealing, a covenant, an easement or a court order is an INSTRUMENT: its named parties are part of what the document does, and a copy with a party removed is evidence of nothing. The register is only the council\'s index to it, and the original is held in paper that cannot be amended at all, so de-identifying the index would make the council\'s own records disagree with the document in the safe.',
    },

    // =======================================================================
    // 12. Records that survive untouched, stated explicitly
    // =======================================================================
    // These carry no personal information of their own but reference the person,
    // and stating them makes the certificate honest: the preview a resident is
    // shown must say what SURVIVES as clearly as what goes.
    {
      entity: 'property.customer', label: 'Council customer reference number', action: 'keep',
      where: 'id = $1 AND customer_number IS NOT NULL',
      reason: 'KEPT. The system-assigned reference (e.g. CUST-000123). It appears on receipts and in general-ledger narrations, it says nothing about the person, and it is what proves WHICH record was erased without naming who was in it.',
    },
    {
      entity: 'property.customer', label: 'Consent record', action: 'keep',
      where: 'id = $1 AND consent_given',
      reason: 'KEPT. That consent was given, and when. Destroying the consent record would remove the council\'s evidence that it held the information lawfully in the first place.',
    },
  ];
}

/**
 * Tables that reference property.customer and are DELIBERATELY not in the plan.
 *
 * Everything else the catalogue finds and this file does not classify is a hard
 * block (rule UNCLASSIFIED_TABLE). This short list is the set of exceptions,
 * each with the reason it needs none — so "not in the plan" always means
 * somebody decided, never that somebody forgot.
 */
export const NO_PERSONAL_CONTENT: Record<string, string> = {
  'property.venue_debtor_run_item.customer_id':
    'Which hirer a debtor rules run acted on and what it did (flagged, held, warned, bookings cancelled). The council\'s record of a decision; the link holds no values and points at the record being erased.',
  'property.grant_award.recipient_customer_id':
    'The community group or person a grant was provided to. The grant, its amount and its acquittal are the council\'s public record of money given; the link is a foreign key to the record being erased, which holds the values.',
  'property.customer.merged_into_id':
    'A pointer from a retired duplicate to the surviving record. It holds no values, and the record it points at is the one being erased.',
  'property.rate_receipt.paid_by_customer_id':
    'The link itself is handled with the receipt above; the column is a foreign key, not a value.',
  'property.notification_message.customer_id':
    'Handled by the notification entries above.',
};

/* =============================================================================
 * THE PERSONAL DATA CENSUS — the second axis, and why one was not enough.
 *
 * Everything above hangs off ONE question the catalogue can answer: which tables
 * have a foreign key to property.customer. That question is exactly right for
 * the resident register and exactly blind to the three ways personal information
 * gets into this database WITHOUT one:
 *
 *   1. A SECOND COPY OF THE REGISTER, held outside it. imports.import_row.raw is
 *      every row of every file a council ever loaded, as jsonb, for ever — the
 *      customer file, the employee file and the staff-account file included. It
 *      has no foreign key to anything it describes, by design: the ledger's whole
 *      value is that it survives the records it created.
 *   2. A SEPARATE IDENTITY matched only by email — the "Have Your Say" account,
 *      the stakeholder CRM contact. Classified above, one at a time, by somebody
 *      who happened to know they existed.
 *   3. A POLYMORPHIC EDGE — entity_code='customer' + record_id, which is a
 *      customer reference the catalogue cannot see because it is not a key.
 *
 * A hand-maintained list of "tables with personal information in them" is the
 * thing that goes stale; that is the lesson the merge and the erasure plan have
 * both already learned the expensive way. So the census is DERIVED from the
 * catalogue on the same three mechanical rules every time it runs —
 *
 *   • any table carrying a column named like a person (PERSONAL_COLUMN_PATTERN),
 *   • any table in the `imports` schema, because the ledger holds whatever
 *     register was loaded through it and nothing about its own shape says so,
 *   • any table with an entity_code / record_id pair, because that is how this
 *     codebase spells a link it could not express as a key,
 *   • any table with a foreign key to another register OF PEOPLE — the employee
 *     register, the elected members register, the job-applicant register —
 *     because a row can be entirely about a named person without one of its own
 *     columns being called anything person-shaped. property.gov_vote is a
 *     councillor id and the word "against"; property.gov_interest_declaration is
 *     a councillor id and the nature of their pecuniary interest. Nothing in
 *     either column list says "person",
 *
 * — and anything the derivation finds that is neither in the plan above nor in
 * this register is a hard BLOCK (rule UNCLASSIFIED_PERSONAL_DATA), exactly like
 * an unclassified customer-referencing table.
 *
 * A register entry is a DECISION, not an exemption. 'not_personal' is a
 * legitimate answer — property.street.full_name is the street's name, not a
 * person's — but it has to be written down by somebody who looked.
 * ========================================================================== */

/** Schemas the census covers. `audit` is one table and is handled by its own
 *  structural and text scrub inside the erasure; see PrivacyService. */
export const CENSUS_SCHEMAS = ['property', 'platform', 'meta', 'imports', 'disposal', 'process'];
/* `process` was the census's blind spot, and it is worth naming the shape of it:
 * every other gap this mechanism was built to catch is a new TABLE in a schema it
 * already watches, and it catches those. A new SCHEMA is invisible, because the
 * list of schemas is the boundary of the search.
 *
 * `process` arrived with migration 0256, after this list was written, and it
 * carries free text about a subject record: `process.instance.subject_label` is
 * whatever an officer typed - routinely a resident's name or their address, and
 * rendered on the run as "About" - plus cancellation reasons, step notes and step
 * outcomes. None of it was in the census, so UNCLASSIFIED_PERSONAL_DATA could not
 * fire; none of it was in the sweep, so the text was never rewritten; and the
 * post-erasure verification searched the same list, so the resident's own
 * certificate did not report it as remaining either. An erasure ran, reported
 * success, and left the name where it was.
 * ------------------------------------------------------------------------- */
/* `disposal` was added when 0215 introduced it. The census is the mechanism that
 * stops a table full of resident information existing without anybody having
 * decided about it, and the disposal register is exactly such a table: it keeps
 * document titles — which carry property addresses by design — permanently and
 * on purpose. Adding the schema without the two entries below would fire
 * UNCLASSIFIED_PERSONAL_DATA and block every erasure in the council, so the
 * schema and its classifications land together or not at all. */

/**
 * Column names that mean "there is a person in this row".
 *
 * Deliberately over-inclusive. A false positive costs one line in the register
 * and makes somebody look; a false negative is a resident's address sitting in a
 * table nobody remembered.
 */
export const PERSONAL_COLUMN_PATTERN =
  '(^|_)(customer_id|full_name|first_name|last_name|given_name|surname|person_name|applicant|' +
  'email|phone|mobile|speaker|author_name|recipient|sent_to|to_address|date_of_birth|' +
  'home_address|postal_line1|residential_address|served_on_name|service_address)$';

export type PersonalDataDisposition =
  /** Named in erasurePlan() above; a resident erasure reaches it structurally. */
  | 'erasure_plan'
  /** No structural link at all. Reached only by the identifier text sweep. */
  | 'text_sweep'
  /** Holds personal information with a time limit, enforced by a retention sweep. */
  | 'retention_sweep'
  /** Must be kept, with the obligation named. De-identified where that is possible. */
  | 'statutory_keep'
  /** A person, but an EMPLOYEE or a job applicant: a different lawful basis and a
   *  different retention regime. A staff erasure is not a resident erasure. */
  | 'staff_record'
  /** A supplier, an agency or an organisation's contact — not a resident record. */
  | 'third_party'
  /** The pattern matched a column that does not describe a person. */
  | 'not_personal';

export interface PersonalDataEntry {
  label: string;
  disposition: PersonalDataDisposition;
  /** The named retention that governs it, when one does. */
  retention?: string;
  /** WHY it went that way. Shown on the staff screen with the census. */
  reason: string;
}

/**
 * The census. One entry per table the derivation finds that the erasure plan
 * above does not already classify.
 */
export const PERSONAL_DATA_REGISTER: Record<string, PersonalDataEntry> = {
  // -------------------------------------------------------------------------
  // BUILD 59 — migration 0518 (Changes v19)
  // -------------------------------------------------------------------------
  'property.document_link': { label: 'Documents linked to a requisition or order', disposition: 'not_personal',
    reason: 'Which existing document (another procurement attachment, a Content Manager record number or a web address) is linked to a requisition or purchase order, by which officer and when. Supplier quotes and contracts, not residents; the officer is a staff reference.' },
  // -------------------------------------------------------------------------
  // BUILD 58 — migration 0517 (Changes v18)
  // -------------------------------------------------------------------------
  'property.counter_receipt': { label: 'Counter receipts (receipt types)', disposition: 'erasure_plan',
    reason: 'Reached by the erasure plan through customer_id: the payer\'s name and email go, the money stays.' },
  'property.counter_receipt_line': { label: 'Counter receipt lines', disposition: 'statutory_keep', retention: 'Kept with the council\'s financial records, under its records authority.',
    reason: 'What each line of a counter receipt paid for: a receipt type, an amount, GST and the account it posted to. A financial record reconciled into the ledger. The reference is an application or assessment number, not a person; the payer is on property.counter_receipt and is de-identified there.' },
  'property.counter_receipt_tender': { label: 'Counter receipt tenders', disposition: 'statutory_keep', retention: 'Kept with the council\'s financial records, under its records authority.',
    reason: 'How a counter receipt was paid: cash, cheque, EFTPOS, card or money order, with a cheque number or the last four digits of a card. Needed to bank and reconcile the day; it holds no name or contact detail of the payer.' },
  'property.receipt_type': { label: 'Receipt types', disposition: 'not_personal',
    reason: 'Configuration: the council\'s list of things a counter takes money for, each with its ledger account, default amount and GST code. No person in it.' },
  'property.receipt_destination': { label: 'Receipt destinations', disposition: 'not_personal',
    reason: 'Configuration: where a receipt type\'s money goes (general ledger, rates, a debtors ledger). No person in it.' },
  'property.receipt_gst_code': { label: 'Receipt GST codes', disposition: 'not_personal',
    reason: 'Configuration: the GST codes receipt types carry and the rate each charges. No person in it.' },
  'property.receipting_settings': { label: 'Receipting settings', disposition: 'not_personal',
    reason: 'Configuration: the receipt layout, whether receipts print or email by default, and the accounts counter receipts post to.' },
  'platform.backup_restore_run': { label: 'Restores from a backup', disposition: 'staff_record',
    reason: 'Who restored which backup and when, from Administration, Restore. An operational record about staff actions, kept as evidence of what happened to the database.' },
  'property.org_structure_level': { label: 'Level names of each structure', disposition: 'not_personal',
    reason: 'Configuration: what a council calls each level of one of its structures. No person in it.' },
  // -------------------------------------------------------------------------
  // BUILD 46 — migration 0508
  // -------------------------------------------------------------------------
  'property.sr_officer_notice': {
    label: 'The email telling a request type\'s Responsible Officer about a new request',
    disposition: 'not_personal',
    reason: 'Found by the personal-column rule on to_email, which is the address of the council OFFICER responsible for the request type, not a resident. The row holds the request\'s reference and the subject line; the request itself, and whatever it says about the person who lodged it, is classified and erased through the service request.',
  },
  'property.po_send_log': {
    label: 'Each time a purchase order was emailed to a supplier',
    disposition: 'not_personal',
    reason: 'Found by the personal-column rule on to_email, which is a SUPPLIER\'s orders address (a business), with the outcome of the send. No resident appears in it.',
  },
  'property.ap_capture_item': {
    label: 'Supplier invoices waiting in the capture queue, and who is working on each',
    disposition: 'not_personal',
    retention: 'Kept with the bill it became, under the council\'s financial records authority.',
    reason: 'Found by the personal-column rule on from_email, which is the address a SUPPLIER emailed the invoice from, and the name of the council officer working on it. An invoice is a business document between the council and a supplier; no resident is a party to it.',
  },
  'property.timesheet_scan': {
    label: 'Scanned paper timesheets: the page image, what was read from it and the employee it was matched to',
    disposition: 'not_personal',
    retention: 'An employee record: kept with the timesheet it was filed on, under the council\'s staff records authority.',
    reason: 'Found by the foreign key to property.employee. It is a STAFF record about the hours an employee worked, governed by the staff records retention rather than a resident erasure, exactly as the timesheet it is filed on is.',
  },
  'property.purchase_requisition': {
    label: 'Purchase requisitions, with the approver the requisitioner nominated',
    disposition: 'not_personal',
    reason: 'Found by the foreign key to property.employee (the nominated approver, a council officer). A requisition is a purchasing record of the council, not a record about a resident.',
  },

  // -------------------------------------------------------------------------
  // DUE-DATE REMINDERS — migration 0299
  // -------------------------------------------------------------------------
  'property.due_reminder': {
    label: 'Reminders sent before a due date — one row per reminder actually sent',
    disposition: 'erasure_plan',
    retention: 'Kept with the record it reminded about, which is what decides how long that is.',
    reason:
      'Found by the POLY rule rather than by a personal column: the table carries entity_code and record_id, which is the shape this census looks for because a polymorphic link is how personal information reaches a table without a foreign key to the customer. Here the link points at a permit, an invoice or a rates instalment, each of which is classified in its own right, and the row itself holds no name, no address and no wording — what was SAID is the notification, which erasurePlan() redacts. It has a customer_id as well, so the plan reaches it structurally: that column is cleared and the row survives, because the row is what stops the sweep reminding a tombstoned resident about a permit the council still has to keep. See the entry in section 7.',
  },
  // -------------------------------------------------------------------------
  // PAYMENT GATEWAYS - migration 0307
  // -------------------------------------------------------------------------
  'property.gateway_request': {
    label: 'Payments sent to a bank - one row per attempt, written before the bank is asked',
    disposition: 'erasure_plan',
    retention:
      'Kept with the money it is evidence of. A financial transaction record, so the council\'s financial records authority governs it, not a resident request.',
    reason:
      'Found by the personal-column rule on customer_id, and reached structurally by the plan, which clears the card brand and the last four digits and sweeps the bank\'s own wording. The row itself survives, and that is a deliberate refusal rather than an oversight: this is the only table in the product that records a payment HANDED TO A BANK AND NEVER ANSWERED FOR. If a resident\'s card was charged for money the council never receipted, this row is the only way anybody finds out, and the only way they get refunded. Destroying it on request would take the resident\'s own remedy away along with the council\'s record. There is no card number in it to destroy - there is no column in this product one would fit in.',
  },
  'property.due_watch': {
    label: 'Which dates the council watches, and where a staff reminder is sent',
    disposition: 'not_personal',
    reason:
      'Found by the personal-column rule on notify_email, which here is the COUNCIL\'s own address — the inbox a digest of expiring contracts or overdue WHS actions goes to, typed by an administrator in Administration → Reminders. It is one row per thing the council watches, nine of them, with no link to any person: no customer_id, no name, no resident contact detail. A resident erasure has nothing to do here, and clearing it would switch a reminder off.',
  },

  // -------------------------------------------------------------------------
  // WATER BILLING — migration 0300
  // -------------------------------------------------------------------------
  'property.water_settings': {
    label: 'Water billing settings, and who the council files its state return as',
    disposition: 'not_personal',
    reason:
      'Found by the personal-column rule on swim_contact_email, which is the COUNCIL\'s own return contact: the officer and inbox the NSW Water Supply and Sewerage Performance Monitoring (SWIM) return is lodged under, typed by an administrator in Water Billing → Settings. One row, with no link to any person: no customer_id, no resident contact detail, nothing about a household. A resident erasure has nothing to do here, and clearing it would leave the council\'s annual return with nobody to send it from. The officer\'s own record is in the staff register, which a staff departure governs. The resident side of this module is property.water_account, which the erasure plan reaches.',
  },

  // -------------------------------------------------------------------------
  // PLANT AND FLEET — migration 0302
  // -------------------------------------------------------------------------
  'property.plant_settings': {
    label: 'Plant and fleet settings, and the inbox a commissioning notice goes to',
    disposition: 'not_personal',
    reason:
      'Found by the personal-column rule on commissioning_notify_email, which is the COUNCIL\'s own inbox: the procurement or stores address told that a new machine needs a fuel card, a toll tag and roadside assistance (F231), typed by an administrator in Plant and Fleet → Settings. One row, with no link to any person: no customer_id, no name, no resident contact detail and nothing about a household. A resident erasure has nothing to do here, and clearing it would switch the commissioning notice off, which the service reads as "no address means no notice". Nothing in the plant module reaches a resident at all: a council\'s own machine is not a person\'s record.',
  },
  'platform.theme_version': {
    label: 'Council theme versions: the colours and sizes of both apps, with who made, approved and published each one',
    disposition: 'staff_record',
    reason: 'The names are the staff members who changed, approved or published the look of the apps, kept as the record of who decided it (the approver must be somebody other than the author). No resident is ever named here.',
  },
  'property.fleet_driver': {
    label: 'The register of pool vehicle drivers: licence, classes, expiry, induction and key cabinet PIN (build 43)',
    disposition: 'staff_record',
    reason: 'Each row is a member of STAFF the fleet officer has checked is licensed and inducted to drive a council vehicle. It is a work health and safety and fleet record about employees, not a resident record, so a resident erasure must not reach it; a departing employee is removed with the employee register.',
  },
  'property.fbt_benefit': {
    label: 'Fringe benefits provided to employees, for FBT',
    disposition: 'staff_record',
    retention: 'Kept for five years after the FBT return it supports was lodged, as the FBT record-keeping rules require.',
    reason:
      'Each row is a benefit the council provided to a named EMPLOYEE (a car available for private use, an expense paid) and its value, which is what the council\'s FBT return and that employee\'s reportable fringe benefits amount are calculated from. It is a tax record about staff, not a resident record, so a resident erasure must not reach it; a departing employee is governed by the employee register and the tax retention period.',
  },
  'property.plant_usage': {
    label: 'Plant charge-outs — a machine, a job, the units it ran and what was recovered',
    disposition: 'staff_record',
    retention: 'Kept with the general ledger journal it posted, which is a financial record of the council.',
    reason:
      'Found by the FOURTH rule rather than by a column: employee_id names the OPERATOR who ran the machine, so the row is about a named person without one of its own columns being person-shaped. That person is an EMPLOYEE and this is an operational payroll-adjacent record rather than a resident one, so a resident erasure must not touch it: the row is the working behind a posted journal that charged a works job and credited plant income, and clearing the operator would leave a charge nobody can explain. A staff departure is governed by the employee register and its own retention, and the operator reference survives it for the same reason a timesheet does. There is deliberately no resident anywhere in this table: a council grader working on a council road involves no customer.',
  },

  // -------------------------------------------------------------------------
  // STORES AND INVENTORY — migration 0303
  // -------------------------------------------------------------------------
  'property.stock_issue': {
    label: 'Stores issue dockets — what left the store, to which job, and who took it',
    disposition: 'staff_record',
    retention: 'Kept with the general ledger journal it posted, which is a financial record of the council.',
    reason:
      'Found by the FOURTH rule rather than by a column: employee_id names the STAFF MEMBER who came to the counter (F257), so the row is about a named person without one of its own columns being person-shaped. taken_by beside it is the same thing as free text, because a storeman writing a name on a docket at a counter does not stop to pick from a list. That person is an EMPLOYEE and this is an operational stores record rather than a resident one, so a resident erasure must not touch it: the docket is the working behind a posted journal that charged a works job and took the value out of the inventory account, and clearing who took the stock would leave a charge nobody can account for, which is the exact thing a store is counted to prevent. A staff departure is governed by the employee register and its own retention, and the reference survives it for the same reason a timesheet does. There is deliberately no resident anywhere in this table: a bag of cold mix going out to a council road involves no customer.',
  },
  'property.stock_movement': {
    label: 'The stock movement ledger — every receipt, issue, return, count and transfer',
    disposition: 'staff_record',
    retention: 'Kept with the general ledger, because the sum of this table IS the balance of the inventory account.',
    reason:
      'Found by the FOURTH rule, the same way the issue docket above is and for the same reason: employee_id and taken_by carry the staff member a movement was handed to. This table is the only thing the stores module ever writes, and the quantity and value on hand are a cache recoverable from it, so a row cannot be cleared or removed without the store\'s own figures and the inventory account disagreeing by exactly that amount. A resident erasure must not touch it, and a staff departure does not either, for the reason given on the docket above. No resident reaches this table at all.',
  },

  // -------------------------------------------------------------------------
  // CONTRACT MANAGEMENT — migration 0304
  // -------------------------------------------------------------------------
  'property.procurement_contract': {
    label: 'The contracts register, and the officer who owns each contract',
    disposition: 'not_personal',
    reason:
      'Found by the personal-column rule on owner_email, which is the COUNCIL OFFICER who owns the contract: the address the module writes to before an expiry, a milestone or a notice date, typed by a contracts officer in Contract Management. The row is about an AGREEMENT WITH A BUSINESS, and the contract itself is a statutory disclosure: a council must publish contracts at or above the GIPA threshold under s.27E of the Government Information (Public Access) Act 2009, so the register is public information by law rather than personal information to be erased. There is no customer_id anywhere on it and a resident erasure has nothing to do here. The one case worth naming: a sole trader contracting with the council is a person, and their name is on the register the Act requires the council to publish, which is a disclosure Parliament decided rather than one this product can undo. The officer\'s own record is in the staff register, which a staff departure governs.',
  },
  // -------------------------------------------------------------------------
  // DEVELOPER CONTRIBUTIONS ALERTS — migration 0461
  // -------------------------------------------------------------------------
  'property.contribution_alert_sent': {
    label: 'Contributions alerts sent to officers',
    disposition: 'staff_record',
    reason: 'Found by the personal-column rule on email, which is the COUNCIL OFFICER\'s own work address an alert about an agreement obligation, a security or an overdue levy was sent to, copied at the moment it was sent so the register says where it went. It is about staff doing their work, never a resident: there is no customer_id and no resident contact detail. A staff departure is governed by the user register; this row is the council\'s record that an officer was told, which is what stops the same reminder going twice.',
  },
  'property.contribution_alert_setting': {
    label: 'Contributions alert settings',
    disposition: 'not_personal',
    reason: 'Found by the personal-column rule on send_email, which is a yes or no switch and not an address. Six rows of configuration (whether each alert is on, its lead time, and the officer it goes to by default). No resident is anywhere in it.',
  },
  'property.contract_settings': {
    label: 'Contract management settings, and the inbox a closed contract is reported to',
    disposition: 'not_personal',
    reason:
      'Found by the personal-column rule on records_notify_email, which is the COUNCIL\'s own inbox: the records officer told that a contract has closed and its file can be archived, typed by an administrator in Contracts → Settings. One row, with no link to any person: no customer_id, no name, no resident contact detail. A resident erasure has nothing to do here, and clearing it would switch the archive notice off, which the service reads as "no address means nobody is told" and reports on the contract rather than hiding.',
  },

  // -------------------------------------------------------------------------
  // THE THREE REGISTERS — migration 0305
  // -------------------------------------------------------------------------
  'property.register_settings': {
    label: 'Register settings, and the inbox an archivable document is reported to',
    disposition: 'not_personal',
    reason:
      'Found by the personal-column rule on records_notify_email, which is the COUNCIL\'s own inbox: the records officer told which legal documents are ready for the business classification scheme, typed by an administrator in Registers, Settings. One row, with no link to any person: no customer_id, no name, no resident contact detail. A resident erasure has nothing to do here, and clearing it would switch the archive notice off, which the service reports on the screen rather than hiding. Every other column on the row is a revenue account or a number of days.',
  },

  // -------------------------------------------------------------------------
  // PROCESS MAPPING — the council's own procedures, and the runs against them
  // -------------------------------------------------------------------------
  'process.instance': {
    label: 'Process runs — a live run of a mapped procedure, and what it is about',
    disposition: 'text_sweep',
    retention: 'Kept with the matter it was run against.',
    reason:
      'THE ONE TABLE IN THIS SCHEMA THAT HOLDS A RESIDENT. subject_label is free text an officer typed to say what the run is about, and on a run started against somebody\'s matter that is routinely their name or their address; the staff screen shows it as "About". cancelled_reason is the same kind of text. Both are rewritten by the identifier sweep, which is why this is erase_text rather than a keep: the RUN is the council\'s record of following its own procedure and has to survive, and the resident\'s name inside it does not have to. subject_entity and subject_id are a loose polymorphic link and are left alone - they point at a record that is itself classified, so erasing the record is what answers for them.',
  },
  'process.instance_step': {
    label: 'Process run steps — what happened at each step of a run',
    disposition: 'text_sweep',
    retention: 'Kept with the run.',
    reason:
      'notes and outcome are officer free text against a step, so a resident\'s name reaches them the same way it reaches a service-request note. Swept for the same reason and on the same terms as the run above.',
  },
  'process.instance_step_event': {
    label: 'Process run step events — the trail of what was done and when',
    disposition: 'text_sweep',
    retention: 'Kept with the run.',
    reason:
      'The event trail carries a notes column. The trail itself is evidence that the procedure was followed and is kept; the text is swept.',
  },
  'process.step': {
    label: 'Process steps — the definition of one step of a procedure',
    disposition: 'not_personal',
    retention: 'Kept as long as the process is mapped.',
    reason:
      'A step is a description of how the COUNCIL does something: who approves it, under what statute, in how many days, working in which register. It carries instructions, risk_note and control_note, which are written about the procedure rather than about a person, and an entity_code, which is a register name and not a record. Flagged by the census only because entity_code is how this codebase spells a polymorphic link; here it names a register, never a row.',
  },
  'process.step_record': {
    label: 'Process step records — which register a step creates or reads',
    disposition: 'not_personal',
    retention: 'Kept as long as the process is mapped.',
    reason:
      'A mapping from a step to a register, so a process map can say "this step raises a service request". entity_code is the register\'s name. No record id, no person.',
  },
  'process.process_link': {
    label: 'Process links — which procedure governs which part of the system',
    disposition: 'not_personal',
    retention: 'Kept as long as the process is mapped.',
    reason:
      'Configuration: this process governs that register, optionally for that record type. entity_code is a register name. Nothing about a person.',
  },

  // -------------------------------------------------------------------------
  // ENFORCEMENT — evidence that a lawful order was served
  // -------------------------------------------------------------------------
  'property.da_breach_service': {
    label: 'Served notices — who a breach notice was served on, where and how',
    disposition: 'statutory_keep',
    retention: 'Sentenced with the development application it belongs to, under the council\'s disposal authority.',
    reason:
      'KEPT, WITH NAMES, AND A RESIDENT ERASURE DOES NOT REACH IT. This is the council\'s evidence that it served a lawful order: the name of the person served, the address it was served at, the date, the time and the method. Erasing it would destroy the council\'s ability to show it acted lawfully — which is the same argument disposal.item carries, and it points the same way. `served_on_name` is deliberately a SNAPSHOT of the name as it stood on the day, not a link to the customer register, because what was served was served on that name; correcting the register later must not rewrite history. The person is still reachable through da_party, which IS classified, so an erasure still finds and answers for the relationship — it simply does not rewrite the evidence.',
  },
  'property.da_breach_notice': {
    label: 'Breach notices — the paper issued against a development application',
    disposition: 'statutory_keep',
    retention: 'Sentenced with the development application it belongs to.',
    reason:
      'The notice itself: its type, reference, what it required and by when. It names no person — service is recorded separately in da_breach_service — but it is the record the served notice refers to and is meaningless without it, so the two are kept on the same terms and sentenced with the application.',
  },
  'property.order_service': {
    label: 'Served orders — who an order or a notice of intention was served on, where and how',
    disposition: 'statutory_keep',
    retention: 'FA450-17.02 “Inspections and investigations”: minimum of 7 years after action completed, on a user-defined Completed Date. The action is completed when the MATTER finished, not when the order was given.',
    reason:
      'KEPT, WITH NAMES, AND A RESIDENT ERASURE DOES NOT REWRITE IT, on exactly the terms property.da_breach_service is kept on. This is the council’s evidence that it served a lawful order: the name of the party served, the address it was served at, the date, the time and the method. The period for compliance runs from service, so a record of service that could be edited is a period nobody can prove. `served_on_name` is deliberately a SNAPSHOT of the name as it stood on the day rather than a link to the customer register, because what was served was served on that name and correcting the register later must not rewrite history. The person is still reachable through the order itself, which IS in the erasure plan, so an erasure still finds and answers for the relationship; it simply does not rewrite the evidence. ONE ORDER PRODUCES SEVERAL ROWS HERE on purpose: the notice of intention, the order, an extension and a revocation are four documents, and the owner and the occupier of one lot are two parties.',
  },
  'property.order_work': {
    label: 'Work the council carried out under an order, and how it got onto the land',
    disposition: 'statutory_keep',
    retention: 'Sentenced with the order it belongs to, and not before the recovery has been paid or written off.',
    reason:
      'KEPT. It holds one person’s name, `consent_from_name`, and that name is the council’s answer to the only question that matters about this row: how it came to be on somebody’s land. Section 200 of the Local Government Act prevents a council entering residential premises, so the basis for entry is either the occupier’s recorded consent or the reference of an order of the Land and Environment Court, and a council that erased the name of whoever consented would be left with a record of an entry it could no longer justify. The cost is also the basis of a debt, reachable through the order, which the erasure plan keeps while anything is outstanding.',
  },

  // -------------------------------------------------------------------------
  // SENTENCING AND DISPOSAL — the register that is SUPPOSED to outlive the record
  // -------------------------------------------------------------------------
  'disposal.item': {
    label: 'Disposal register — what was destroyed, and under what authority',
    disposition: 'statutory_keep',
    retention: 'Permanent. The disposal register is itself a State record and should be sentenced as one.',
    reason:
      'This one keeps personal information deliberately and must not be swept. After a lawful destruction the file and its description are gone and this row is the ONLY evidence the destruction was lawful — what it was, under which authority and class, who authorised it and when. It therefore keeps the document title, which carries a property address, because a destruction register that cannot say what was destroyed does not discharge the obligation it exists for: it is what answers an audit, and what answers a GIPA application for a record that no longer exists. A resident erasure does NOT reach it, and that is the correct answer rather than an oversight — erasing the evidence of a lawful destruction would leave the council unable to show it acted lawfully, which is the opposite of what the resident was asking for.',
  },
  /* ------------------------------------------------------------------------
   * OUTCOME SENTENCING (migrations 0232, 0233). Both tables are caught by the
   * census's `poly` rule — an entity_code + record_id pair, which is how this
   * codebase spells a link no foreign key expresses — and the rule is right to
   * catch them: that shape is exactly how a resident's file gets reached
   * sideways. Here it does not, and the entries say why rather than the tables
   * being quietly renamed to slip past the rule.
   * --------------------------------------------------------------------- */
  'disposal.record_outcome': {
    label: 'Outcome sentencing — what happened to a record, and what that filed it as',
    disposition: 'not_personal',
    retention: 'Lives and dies with the business record it describes: deleting the application deletes the row.',
    reason:
      'NOT PERSONAL. `entity_code` is a REGISTER code (\'planning_application\') and `record_id` is the application\'s own id, so the pair is a link to a business record and never to a person. What is stored beside it is the disposal class the record\'s outcome earned, the rule that decided, and the facts as they stood — the determination, whether it was a subdivision, whether the consent lapsed, the number of lots, the outcome date. None of that is an identifier, a contact detail or a free-text field an officer can type a name into. The APPLICATION it points at does hold personal information and is classified in the plan above; a resident erasure reaches it there, and de-identifying an application does not change what the application was determined as — which is the fact this row holds. There is nothing here to erase and nothing here to sweep.',
  },
  'disposal.outcome_question': {
    label: 'Outcome sentencing — a records judgement a rule asked for, and the answer',
    disposition: 'not_personal',
    retention: 'Kept with the outcome decision it belongs to: it is the evidence of who decided and when.',
    reason:
      'NOT PERSONAL, in the resident sense. The row is a question about a RECORD ("is this a significant application?"), the question text as it was asked, and the answer — with `answered_by` naming the STAFF USER who answered, which is a staff attribution exactly like `sentenced_by` on a sentence and is the evidence that a person, not a rule, decided that a State archive is kept for ever. `entity_code` / `record_id` point at the application, not at its applicant. `note` is free text an officer writes about the RECORD; a resident erasure does not reach it structurally, and it should not — a records officer\'s reason for keeping a file for ever is a decision about the council\'s recordkeeping, not a copy of anybody\'s file.',
  },

  'disposal.hold': {
    label: 'Disposal holds — why disposal of something is frozen',
    disposition: 'statutory_keep',
    retention: 'Kept after release. A hold that stopped a destruction is evidence that it stopped it.',
    reason:
      '`reason` is free text written by an officer and will name a person: "GIPA application by <name>", "litigation — <matter>". It is kept after release rather than deleted because the question a hold answers at audit is not "what is frozen now" but "why was this not destroyed in 2027", and a deleted hold cannot answer it. Not swept, and a resident erasure does not reach it — a hold placed BECAUSE of a person is the record of a decision about them, not a copy of their file.',
  },

  // -------------------------------------------------------------------------
  // THE RECORDS REGISTER (migration 0214) — what each document IS
  //
  // Neither table matches PERSONAL_COLUMN_PATTERN — record_metadata's columns are
  // `title` and `author`, and the pattern has `author_name` — so the census does
  // not find them and nothing would ever have asked. That is precisely why they
  // are written down here: an unclassified table is only caught when a mechanical
  // rule happens to catch it, and the two tables that describe every document the
  // council holds are too important to be classified by accident. Widening the
  // pattern to reach `author` is a separate decision with a large blast radius and
  // is deliberately not made here.
  // -------------------------------------------------------------------------
  'platform.record_metadata': {
    label: 'Records register — what each stored document is, and which system is answerable for it',
    disposition: 'statutory_keep',
    retention: 'Kept with the document it describes, and after it: this row is what the disposal run requires before it will destroy anything.',
    reason:
      'KEPT, AND IT DOES HOLD PERSONAL INFORMATION. `title` is composed from the register, the business reference and the document date — '
      + '"s10.7 certificate — 12 Smith Street — 14/08/2019" — so a document title in local government carries a property address BY DESIGN, '
      + 'which is the same reason disposal.item and platform.edrms_capture are classified rather than waved through. `author` is the person or '
      + 'external party the document came from, and `external_container` is the business reference the document is filed against. None of that '
      + 'is configuration and calling it configuration would be the easy answer rather than the true one. '
      + 'It is kept because this is the register of what each document IS, and the disposal run refuses to destroy a document that has no row '
      + 'here at all — 0215/disposal-run.sql.ts sentences that one as `undescribed`, because a destruction that cannot be evidenced is '
      + 'indistinguishable from a data loss. Sweeping the titles out of this register would therefore not erase anything: it would make every '
      + 'document it describes permanently undestroyable, which is the opposite of what the resident asked for. '
      + 'The DOCUMENTS themselves are reached by the erasure plan through the tables that hold them; this row describes them and does not '
      + 'contain them. It also carries `custodian` — once that reads \'edrms\' the council\'s own records system owns the disposal, and the '
      + 'EDRMS_CUSTODY_RECORD rule reports the record number so a records officer can carry the request into the system that holds the record.',
  },
  'platform.record_class_map': {
    label: 'Records classification map — register and document type to a class',
    disposition: 'not_personal',
    reason:
      'NOT PERSONAL. One row per register and document type — "development application / stamped plan" — pointing at the classification, the '
      + 'disposal class and the container those documents belong in. It is a mapping between two kinds of TYPE, set once by the council\'s '
      + 'records manager in their own thesaurus terms; there is no identifier, no contact detail and no free-text field an officer can type a '
      + 'name into. The documents it classifies do hold personal information and are reached elsewhere. Classified rather than forgotten.',
  },

  // -------------------------------------------------------------------------
  // THE MIGRATION LEDGER — the shadow copy of the whole council
  // -------------------------------------------------------------------------
  'imports.import_row': {
    label: 'Migration ledger — the rows of every file ever loaded',
    disposition: 'retention_sweep',
    retention: 'MIGRATION_LEDGER_RETENTION_DAYS (default 30) for an applied row; MIGRATION_ERROR_RETENTION_DAYS (default 90) for an error row',
    reason:
      'THE SHARPEST ONE. `raw` and `mapped` are a complete second copy of whatever register the file held — every resident\'s name, postal address, email and phone, or every employee\'s, or every staff sign-in — sitting outside every access control that protects the real tables, with no foreign key to them and no expiry. What the ledger is FOR is re-run, revert and per-row error review, and a council does all three in the days after a load, not the years: after the window the row keeps its natural key, its verdict, its target table and its target id — which is everything a re-run needs — and the raw and mapped copies are replaced by an erasure notice. An ERROR row keeps its raw text longer, because an error is the one verdict somebody still has to read. A resident erasure reaches this table too, through the global text sweep.',
  },
  'imports.import_chunk': {
    label: 'Migration ledger — raw uploaded file text, in slices',
    disposition: 'retention_sweep',
    retention: 'Deleted when the file is parsed into rows; ABANDONED_UPLOAD_DAYS (default 7) for an upload nobody started; MIGRATION_LEDGER_RETENTION_DAYS for a batch that never got past parsing',
    reason:
      'The raw bytes of the uploaded file — a customer extract is every resident\'s name, postal address, email and phone as plain text. It is scaffolding, not a record: the loader deletes it the moment the rows are staged. Three ways it used to survive that: an upload nobody ever started, a batch that FAILED during parsing (so the delete never ran), and a batch cancelled before it began. All three are swept. Excluded from pg_dump by Backup.bat as well, so a slice cannot outlive the sweep inside a nightly backup.',
  },
  'imports.import_artifact': {
    label: 'Migration ledger — the undo log',
    disposition: 'retention_sweep',
    retention: 'MIGRATION_LEDGER_RETENTION_DAYS (default 30) for before_data',
    reason:
      'One row per record a batch wrote, which is how a load is reverted. `before_data` holds the PRIOR VALUES of the columns an update changed — so a load that corrected 40,000 addresses left 40,000 old addresses here. Revert is a days-scale operation: after the window the artifact row is kept (which record was written, by which batch, insert or update — that is the audit of the load) and before_data is replaced by a notice, at which point the batch can no longer be reverted and says so.',
  },
  'imports.import_credential': {
    label: 'Migration ledger — one-time staff passwords',
    disposition: 'retention_sweep',
    retention: 'Deleted by the read that returns it; expires_at otherwise, swept every maintenance tick',
    reason:
      'Plaintext temporary passwords generated by a staff sign-in load, with the login names they belong to. Deleted by the single read that collects them and, for the lists nobody ever collects, by the clock. Deliberately carries no audit trigger — an audit row would be a permanent copy of the thing being protected — and is excluded from pg_dump by Backup.bat, because a fourteen-day backup rotation would otherwise keep a one-hour password for a fortnight.',
  },
  'imports.import_batch': {
    label: 'Migration ledger — the batch header',
    disposition: 'not_personal',
    reason:
      'What was loaded, how, and how far it got: a file name, a column mapping (their headers to our field codes), counts, a stage and an error message. It matched the census because `column_mapping` can name a header called "email". No cell values are stored here — `summary.raggedRows` is row numbers and cell counts, not content. The file name itself is a council\'s own ("Ratepayers_2026.csv"), not a person\'s.',
  },
  'imports.import_batch_sequence': {
    label: 'Migration ledger — highest identifier seen per generator',
    disposition: 'not_personal',
    reason: 'A sequence code and a maximum value, so the generator can be pushed past a council\'s own numbering after a cutover. No personal information.',
  },
  'imports.property_transfer': {
    label: 'Land-title transfer feed',
    disposition: 'text_sweep',
    reason:
      'Rows from a NSW land-title feed: dealing numbers, folio identifiers and transferor / transferee names. Names on a land dealing are a PUBLIC register — the same reasoning as property.parcel and property.da_application — so the row is kept. A resident erasure still reaches this table through the global text sweep on the imports schema, and any residue is reported on the certificate.',
  },
  'imports.field_mapping': { label: 'Import field mappings', disposition: 'not_personal',
    reason: 'Configuration: which incoming header feeds which field. It matched the census because a mapping row can be named "email". It holds no values.' },
  'imports.source_format': { label: 'Import source formats', disposition: 'not_personal',
    reason: 'Configuration: the shape of a supplier\'s file. No values.' },

  // -------------------------------------------------------------------------
  // GOVERNANCE — the chamber, and the records a council must keep
  // -------------------------------------------------------------------------
  'property.gov_transcript': {
    label: 'Meeting transcripts — the verbatim record',
    disposition: 'retention_sweep',
    retention: 'GOV_TRANSCRIPT_RETENTION_DAYS (default 730) after the minutes of the meeting are CONFIRMED',
    reason:
      'A transcript is the verbatim record of everything said in the chamber, INCLUDING THE CLOSED SESSION — a named officer\'s personnel matter, a named ratepayer\'s hardship, legal advice the council is privileged in. It is not the statutory record: the MINUTES are, and they are kept for ever. The transcript is a working reference for drafting and defending them, and that purpose ends when the minutes are confirmed by resolution. So it is retained for a stated period after confirmation and then the words are destroyed — the transcript row survives, saying that a transcript existed, where it came from, who filed it and how large it was, which is the record that it was held and disposed of. Reading it already needs governance.confidential for any meeting that had closed business. A resident named in a debate is reached by the global text sweep.',
  },
  'property.gov_transcript_segment': {
    label: 'Meeting transcript segments',
    disposition: 'retention_sweep',
    retention: 'Deleted with the transcript above',
    reason: 'The same words, split by speaker and aligned to agenda items, and the table that actually gets read. `speaker` is a person\'s name and `body` is what they said. Disposed of with the transcript it belongs to.',
  },
  'property.gov_minutes': {
    label: 'Minutes of council meetings',
    disposition: 'statutory_keep',
    reason:
      'KEPT PERMANENTLY, WITH NAMES. Local Government Act 1993 s.375 requires the council to keep full and accurate minutes and to confirm them at a subsequent meeting; State Records Act 1998 and the local government disposal authority (FA450) class minutes as retained permanently as State archives. A minute that has been edited after confirmation is not a minute. The erasure does not sweep them, says so in the preview and reports the mention on the certificate, so the resident is told which record keeps their name and under which Act — the same answer the planning register gets.',
  },
  'property.gov_minute_item': { label: 'Minute items — the official wording', disposition: 'statutory_keep',
    reason: 'KEPT. The wording of the minute for one item of business, which is the part of the minutes that actually says what happened. Same basis as the minutes themselves (LGA 1993 s.375; FA450 permanent).' },
  'property.gov_minutes_version': { label: 'Minute versions', disposition: 'statutory_keep',
    reason: 'KEPT. A full jsonb snapshot per version, which is how an amendment to draft minutes is evidenced. It is a copy of the minutes and gets the minutes\' answer; destroying it would leave amendments that cannot be checked against what they amended.' },
  'property.gov_minute_amendment': { label: 'Amendments moved to draft minutes', disposition: 'statutory_keep',
    reason: 'KEPT. The previous and new wording of a minute a council resolved to amend, which is the evidence that the amendment was resolved rather than typed. Same basis as the minutes.' },
  'property.gov_resolution': { label: 'Resolutions of the council', disposition: 'statutory_keep',
    reason: 'KEPT. The text a council actually resolved, and the thing the whole module exists to record. A resolution naming a person names them because the council resolved it that way (LGA 1993 s.375; FA450 permanent).' },
  'property.gov_publication': { label: 'Publication records', disposition: 'statutory_keep',
    reason: 'KEPT. What was published, when, at what visibility and by whom — the evidence the council met its publication obligations. Withdrawal reasons are part of that evidence.' },
  'property.agenda_item': { label: 'Agenda items / business paper', disposition: 'statutory_keep',
    reason: 'KEPT. The business before the council at a meeting, which is a record of the meeting itself and is kept with the minutes it belongs to. A confidential item\'s closure ground is part of the record that the closure was lawful (LGA 1993 s.10A).' },
  'property.gov_report': { label: 'Council reports', disposition: 'statutory_keep',
    reason: 'KEPT. A report to council, its authorisation chain and its determination are the record of the advice on which a decision was taken. A report about a named ratepayer keeps the name for the same reason the resolution does.' },
  'property.gov_report_section': { label: 'Council report sections', disposition: 'statutory_keep',
    reason: 'KEPT. The body of the report, section by section. Same answer as the report.' },
  'property.gov_report_version': { label: 'Council report versions', disposition: 'statutory_keep',
    reason: 'KEPT. A jsonb snapshot per version — how an edit to an authorised report is proved. Same answer as the report.' },
  'property.gov_report_comment': { label: 'Review comments on reports', disposition: 'text_sweep',
    reason: 'NOT statutory. A reviewer\'s working comment on a draft ("check the owner\'s name") is internal correspondence, not part of the report the council determined. Swept for the resident\'s identifiers like any other officer note; the comment itself survives so the review trail still reads.' },
  'property.gov_interest_declaration': {
    label: 'Councillors\' declared interests',
    disposition: 'statutory_keep',
    reason:
      'KEPT, AND SENSITIVE. What a councillor declared, of what kind, against which item, and what they then did about it. Local Government Act 1993 Part 4 / the Model Code of Conduct require the declaration to be recorded and disclosed, and it is the record that makes a vote count lawful — a division taken with an undeclared pecuniary interest is voidable. It is information about the HOLDER OF A PUBLIC OFFICE in that capacity (rule PUBLIC_OFFICE_RECORD), not about a resident, and it must not be edited to satisfy a request by the councillor or by anyone else. Not swept; a mention is reported.',
  },
  'property.gov_action': { label: 'Actions arising from resolutions', disposition: 'staff_record',
    reason: 'Assigned to an EMPLOYEE, not a resident — the officer who has to do what the council resolved. The title and detail describe council work, and are swept for a resident\'s identifiers by the global sweep in the same way an appointment subject is.' },
  'property.gov_vote': { label: 'Divisions', disposition: 'statutory_keep',
    reason: 'KEPT. How each councillor voted. LGA 1993 s.375A requires a division on a planning matter to be recorded and made public; the rest is the record of the decision. It names a councillor, which is the point of it.' },
  'property.gov_meeting': { label: 'Council and committee meetings', disposition: 'statutory_keep',
    reason: 'KEPT. When the meeting was held, where, who chaired it and whether notice was given — the record every minute, resolution and division hangs off. It names the chair, which is why the census finds it, and that is a public office record (LGA 1993; FA450 permanent).' },
  'property.gov_meeting_attendance': { label: 'Councillor attendance', disposition: 'statutory_keep',
    reason: 'KEPT. Who was present, who was an apology and who was absent — the record quorum is judged against, and the record behind a s.234 vacancy for non-attendance.' },
  'property.committee_member': { label: 'Committee appointments', disposition: 'statutory_keep',
    reason: 'KEPT. Which councillor Council appointed to which committee, in what role, and between which dates (migration 0269). The census finds it because it holds a councillor id and nothing else person-shaped. It is a PUBLIC OFFICE record rather than a resident one: the appointment is made by resolution of Council, it is what decides who may lawfully read that committee’s closed session papers, and the ended rows are the only way to answer afterwards who was entitled on the night. There is nothing of the person’s own here beyond the office they held, so an erasure has nothing to reach. property.committee itself holds no person at all and so is not in the census.' },
  'property.gov_records_config': { label: 'Records-system connection settings', disposition: 'not_personal',
    reason: 'A URL, a dataset name and an API key for the council\'s records system. A credential, handled by the secret-encryption path, not personal information.' },
  'property.gov_records_capture': { label: 'Records-system capture log', disposition: 'not_personal',
    reason: 'What was pushed to the council\'s records system, its classification and whether it succeeded. Titles of published artefacts; no personal detail of its own.' },
  'property.gov_settings': { label: 'Governance settings', disposition: 'not_personal',
    reason: 'Council-level configuration, including the transcription provider credential. No personal information.' },
  'property.gov_late_exception': { label: 'Late-item exceptions', disposition: 'staff_record',
    reason: 'The signed exception admitting a report to an agenda after the cut-off, naming the officer who signed it and their title. A staff accountability record, kept with the meeting.' },
  'property.gov_report_contributor': { label: 'Report contributors', disposition: 'staff_record',
    reason: 'Which employee may write which section. Staff, keyed to property.employee.' },
  'property.gov_report_approval': { label: 'Report approvals', disposition: 'staff_record',
    reason: 'Who signed what, at which stage, and when. The authorisation trail — a staff accountability record kept with the report.' },

  // -------------------------------------------------------------------------
  // BRAND
  // -------------------------------------------------------------------------
  'platform.push_credential': { label: 'Apple and Google push credentials', disposition: 'not_personal',
    reason: 'The council\'s own Apple key id, team id and bundle identifier, and their Firebase project id and service-account address, plus the sealed private key. It matched the census on `fcm_client_email`, which is a ROBOT address Google mints for a service account (lgerp-push@<project>.iam.gserviceaccount.com) — it belongs to a project, not a person, and it cannot receive mail. One row per transport, no resident reference of any kind. The private key is protected by the secret vault rather than by erasure; see 0211_native_push.sql.' },

  'platform.council_logo': { label: 'Council logo', disposition: 'not_personal',
    reason: 'A council\'s own brand mark: file name, mime type, checksum, bytes and the staff user who uploaded it. One row per council, replaced by upsert, so there is never a set of old ones to reap. Not personal information; classified rather than forgotten.' },

  'platform.email_letterhead': { label: 'Email letterhead', disposition: 'not_personal',
    reason:
      'What sits above and below every email the council sends: which header to draw, how tall the crest is, and the council\'s OWN published contact details — its switchboard number, its customer service address and its website. One row, ever, enforced by a CHECK constraint. '
      + 'It matched the census on `footer_email` and `footer_phone`, and the census is right to look: a column called footer_email is exactly the shape of thing that quietly becomes a second copy of somebody\'s contact details. It is not one. These are the details a council prints on its letterhead and puts on a sign outside its office, entered by an administrator on a settings screen, and they name an organisation rather than a person. Erasing them because a resident asked to be forgotten would take the council\'s phone number off every future email to everybody else. '
      + 'Migration 0262 added `footer_links`, the labelled links along the bottom (the council\'s Facebook page, a map of the customer service centre, the payments portal). Same character and the same answer: a council\'s own published presence, not a person\'s. '
      + 'Classified rather than forgotten, the same way platform.council_logo above is.' },

  // -------------------------------------------------------------------------
  // THE TEST ENVIRONMENT (migration 0237)
  // -------------------------------------------------------------------------
  'platform.outbound_withheld': {
    label: 'Withheld outbound messages — what a non-production environment refused to send',
    disposition: 'retention_sweep',
    retention: 'Written only by a non-production environment, and replaced wholesale by the next Refresh-Test. In a production install the table is empty.',
    reason:
      'CLASSIFIED, KEPT, AND IT HOLDS NO USABLE CONTACT DETAIL. It matched the census on `recipient`, and the census is right to look: this is the ledger of every email, text message and push alert a TEST environment declined to send, and a ledger of who would have been contacted is exactly the shape of thing that quietly becomes a second copy of the contact register. '
      + 'So it is MASKED BEFORE IT IS EVER WRITTEN — `redactTarget` in apps/api/src/common/outbound-guard.ts reduces an address to enough to recognise ("g****a@example.com", "04(dots) (dots) 321", a push host with no path) and never enough to reach anybody. A Web Push endpoint path IS the credential that addresses somebody\'s device, so it is dropped entirely. There is no customer_id, no name and no message body: only the channel, the masked recipient, the notice title and the reason. '
      + 'It is kept rather than erased because it is the EVIDENCE THAT NOTHING WAS SENT — which is the question asked after a test run ("did four thousand residents just get that?"), and the answer has to survive a restart and a year. In production nothing ever writes to it, because production sends normally and withholds nothing.',
  },
  'platform.environment_stamp': {
    label: 'Environment stamp — whether this database is production or a copy',
    disposition: 'not_personal',
    retention: 'Kept permanently, deliberately: "this database was production until Tuesday, when it was refreshed into test" is the question asked after an incident.',
    reason:
      'NOT PERSONAL. One row in force at a time, plus its history: an environment name, when it was stamped, and by what — \'seed 0106\', \'refresh-test\'. `stamped_by` is free text naming a SCRIPT rather than a person, which is why it is not a foreign key to any register: the stampers are not users, and a key would make the honest answer unrepresentable. Classified rather than forgotten, because a table nobody has decided about is a table the erasure plan has fallen behind.',
  },
  'platform.environment_refresh': {
    label: 'Test-environment refreshes — when a copy of production was taken, and what was done to the contact details',
    disposition: 'not_personal',
    retention: 'Kept with the environment stamp, for the same reason.',
    reason:
      'NOT PERSONAL. The source database name, the backup file used, and whether resident contact details in the copy were KEPT or SCRAMBLED. It names nobody. It is worth keeping precisely because of that last field: "was that copy scrambled?" is a question a privacy officer asks about a test environment months later, and a decision nobody wrote down is a decision nobody made.',
  },

  // -------------------------------------------------------------------------
  // THE EDRMS DROP FOLDER (migration 0238) — where a record STOPS being ours
  //
  // Five tables that between them say, for every document the council holds,
  // which of its two records systems is answerable for it. The capture queue is
  // the one that matters: the moment `custodian = 'edrms'`, LGERP's disposal run
  // refuses to propose the record (0215/disposal-run.sql.ts, category 'edrms')
  // and the document's retention is discharged in the council's EDRMS instead.
  // A row that says WHICH record number over there holds THIS document is
  // therefore the only bridge between the two systems, and an erasure that
  // destroyed the bridge would leave a resident's request unactionable in the
  // system that actually holds the document.
  // -------------------------------------------------------------------------
  'platform.edrms_drop_config': {
    label: 'Records-system drop folder — how the council\'s EDRMS is fed',
    disposition: 'not_personal',
    reason:
      'One row: which of the folders declared in the environment file is written into, which ingestion profile shapes what is written, '
      + 'what metadata goes beside each document, and the column names in the council\'s return file. Deliberately NOT the path — that is '
      + 'declared in EDRMS_DROP_ROOTS by whoever installed iConciergeCRM — and not a credential, because a folder needs none. The closest thing to '
      + 'a name anywhere in it is `updated_by`, a staff user id. Classified rather than forgotten, which is the whole point of the census.',
  },
  'platform.edrms_batch': {
    label: 'Records-system drop folder — one pass of the writer',
    disposition: 'not_personal',
    retention: 'Kept. "Which environment wrote into this folder, and when" is the question asked after a test system is found to have been pointed at production\'s ingestion.',
    reason:
      'What one pass wrote: the environment it ran as, the real path of the drop root, counts, bytes, the manifest it produced, and — for a '
      + 'pass that declined to run — the sentence saying why. It names no resident and describes no document. It is kept permanently and '
      + 'deliberately, because 0238\'s rule 5 has to be answerable from the database as well as from a claim file on a share that anybody '
      + 'with the folder open can delete.',
  },
  'platform.edrms_capture': {
    label: 'Records-system capture queue — every document on its way to the council\'s EDRMS, and what became of it',
    disposition: 'statutory_keep',
    retention: 'Kept with the record it describes. After custody passes it is the council\'s only map from a document in iConciergeCRM to the record number that holds it in the EDRMS.',
    reason:
      'KEPT, AND IT DOES HOLD PERSONAL INFORMATION. `title` and `external_container` are copied from the records description AT QUEUE TIME, '
      + 'and a document title in local government carries a property address by design — "Hardship application, 9 Poplar Avenue" — which is '
      + 'the same reason the disposal register was brought into the census with its own classifications rather than waved through as '
      + 'configuration. It is not `not_personal` and saying so would be the easy answer rather than the true one. '
      + 'It is kept for the reason disposal.item is kept, pointed forwards instead of backwards: disposal.item is the evidence that a record '
      + 'was lawfully destroyed, and this is the evidence that a record was lawfully TRANSFERRED — what was sent, when, with which checksum, '
      + 'and which record number came back. Once that number is here the council\'s EDRMS is the custodian: iConciergeCRM will not propose the record '
      + 'for disposal, and an erasure or GIPA action against it has to be carried out over there. Sweeping the title out of this row would '
      + 'destroy the only thing that says WHICH record over there to carry it out on — it would not erase the resident\'s information, it '
      + 'would make the erasure impossible to aim. A resident erasure therefore does not reach it, and a mention is reported on the '
      + 'certificate so the records team can act on it in the system that actually holds the document.',
  },
  'platform.edrms_return_file': {
    label: 'Records-system returns — a result file from the council\'s ingestion, once',
    disposition: 'not_personal',
    retention: 'Kept. The file itself is moved to return/processed rather than deleted, and this row is what says which file was read, when, and what it did.',
    reason:
      'The header of one return file: its name as the council\'s ingestion wrote it, the sha256 that makes reading it twice a no-op, counts, '
      + 'and where it was moved to afterwards. No document content and no resident. What the file SAID is in edrms_return_line below, which is '
      + 'classified separately and on different terms.',
  },
  'platform.edrms_return_line': {
    label: 'Records-system returns — every line of every return file, including the ones that matched nothing',
    disposition: 'statutory_keep',
    retention: 'Kept with the return file it belongs to. A line that did not match is the one somebody has to look at, and it is usually looked at months later.',
    reason:
      'KEPT, AND NOT SWEPT, THOUGH IT CAN NAME A PROPERTY. `raw_line` is a truncated copy of the line the council\'s records system actually '
      + 'sent, and plenty of ingestions echo the document title back — so an address can land here, written by somebody else\'s software. '
      + '`error_text` is the EDRMS\'s own words about why it refused a document. It is kept because 0238\'s rule 4 is the failure this whole '
      + 'module is built against: a council discovering at audit that eighteen months of documents were never captured, because every error '
      + 'was swallowed by something trying to be tidy. "23 lines did not match" with nothing to show is a support call that cannot be answered. '
      + 'And it is deliberately NOT text-swept, unlike an officer\'s note: the value of this row is that it is what the other system said, '
      + 'verbatim, so that a disagreement about what the EDRMS said can be settled by reading it. A swept copy of somebody else\'s message is '
      + 'no longer evidence of anything. A resident erasure does not reach it; a mention is reported.',
  },

  // -------------------------------------------------------------------------
  // STAFF, SUPPLIERS AND AGENCIES — people, but not residents
  // -------------------------------------------------------------------------
  'platform.app_user': { label: 'Staff sign-in accounts', disposition: 'staff_record',
    reason: 'An employee\'s login, display name and email. Employment records are a different lawful basis and a different retention regime; a staff erasure is not a resident erasure and is not what this workflow does. Deactivating an account is the HR process, not this one.' },
  'platform.login_event': { label: 'Staff sign-in history', disposition: 'retention_sweep',
    retention: 'LOGIN_EVENT_RETENTION_DAYS (default 365)',
    reason: 'Two rows per staff session with the login name and display name. Already swept on a retention. It is in the global text sweep as well, because a resident who was ALSO a member of staff would otherwise leave their name here.' },
  'property.employee': { label: 'Employee records', disposition: 'staff_record',
    reason: 'Employment records: a different lawful basis, a different retention regime (long — a workers-compensation or superannuation question can arrive decades later) and a different process. Explicitly exempt from the resident text sweep for that reason.' },
  'property.applicant': { label: 'Job applicants', disposition: 'staff_record',
    reason: 'A person who applied for a job: name, email, phone, right-to-work status and a resume. Recruitment records, with their own retention under the disposal authority, and not part of a resident\'s record. A council should dispose of unsuccessful applications on that schedule; this system does not decide it.' },
  'property.hr_document': { label: 'HR documents', disposition: 'staff_record',
    reason: 'Documents filed against an employee or an applicant (entity_code / record_id), which is why the polymorphic rule caught it. It never points at a customer; the check constraint on the column does not permit it.' },
  'property.range_coach': { label: 'Coaches', disposition: 'staff_record',
    reason: 'A coach at the driving range — a staff member or a contractor, named so a lesson can be booked with them. Not a resident record.' },
  // Found by the fourth rule: a foreign key to property.employee or
  // property.applicant. Every one of them is an employment record, which is a
  // different lawful basis, a different retention (usually long — a workers
  // compensation or superannuation question can arrive decades later) and a
  // different process from a resident erasure. They are listed individually
  // rather than covered by "anything that points at an employee", because the
  // point of the census is that somebody looked at each one.
  'property.payslip': { label: 'Payslips', disposition: 'staff_record',
    reason: 'An employee\'s pay for a period, with tax and superannuation. A financial and taxation record with statutory retention — Fair Work Act 2009 s.535 requires employee records to be kept for seven years, and the ATO longer.' },
  'property.salary_line': { label: 'Salary history', disposition: 'staff_record',
    reason: 'What an employee was paid and when it changed. An employment record with its own retention.' },
  'property.timesheet': { label: 'Timesheets', disposition: 'staff_record',
    reason: 'Hours worked. Fair Work Act 2009 s.535 and the award require these to be kept; they are the evidence behind a payslip.' },
  /* ---- LEAVE (migration 0290) ------------------------------------------
     Caught by the fourth rule, a foreign key to property.employee, and every
     one of them is an employment record. Worth saying why rather than filing
     them with a shrug: a leave record is more sensitive than most of what is
     above it, because the TYPE of leave can disclose health or family
     circumstances — personal/carer's leave, parental leave, compassionate
     leave. That makes them staff records a council holds carefully, not
     records a resident erasure reaches into. */
  /* What comes off somebody's pay besides tax (migration 0291). Among the more
     revealing rows in the schema: a child-support deduction discloses a family
     law matter, a union deduction discloses union membership, and a salary
     sacrifice discloses a financial arrangement. All employment records, none
     of them reachable by a resident erasure, and all of them kept under the
     Fair Work employee-record retention rather than deleted on request. */
  'property.employee_deduction': { label: 'Payroll deductions', disposition: 'staff_record',
    reason: 'What is withheld from one employee\'s pay besides PAYG. Revealing by nature — a child-support deduction discloses a family law matter and a union deduction discloses union membership — and an employment record under Fair Work Act 2009 s.535, which requires the deductions made from an employee\'s pay to be kept for seven years. Not a resident record.' },
  'property.leave_request': { label: 'Leave requests', disposition: 'staff_record',
    reason: 'An employee\'s absence: the dates, the hours and the type. The TYPE can disclose health or family circumstances — personal/carer\'s, parental or compassionate leave — so it is among the more sensitive employment records a council holds. Fair Work Act 2009 s.535 requires leave records to be kept for seven years. Not a resident record and not reachable by a resident erasure.' },
  'property.leave_balance': { label: 'Leave balances', disposition: 'staff_record',
    reason: 'What leave an employee has accrued, taken and is owed. The owed figure is money — it is paid out on termination and sits in the council\'s employee-benefits provision — so it is an employment and financial record with a long retention, not something to be deleted on request.' },
  'property.leave_accrual': { label: 'Leave movements', disposition: 'staff_record',
    reason: 'Every movement behind a leave balance, which is what makes a balance explainable rather than asserted. Deleting these would leave a figure nobody could defend to the employee it belongs to. An employment record with the same retention as the balance it explains.' },
  'property.org_placement': { label: 'Secondary structure placements', disposition: 'staff_record',
    reason: 'Which unit of a cost-centre, WHS or reporting structure an employee sits in, and what portion of them. An organisational record about a member of staff; it carries no resident information and is kept with the employment record.' },
  'property.roster_shift': { label: 'Rostered shifts', disposition: 'staff_record',
    reason: 'Who was rostered where. An employment and operational record.' },
  'property.perf_review': { label: 'Performance reviews', disposition: 'staff_record',
    reason: 'An employee\'s performance review. An employment record, and a sensitive one; disposed of on the council\'s HR retention, not by a resident erasure.' },
  'property.onboarding_case': { label: 'Onboarding cases', disposition: 'staff_record',
    reason: 'A new employee\'s onboarding checklist. An employment record.' },
  'property.offboarding_case': { label: 'Offboarding cases', disposition: 'staff_record',
    reason: 'A departing employee\'s exit checklist. An employment record — and the one that should NOT be deleted early, because it is the evidence that access was removed.' },
  'property.hr_form_submission': { label: 'HR form submissions', disposition: 'staff_record',
    reason: 'A form an employee submitted — leave, a bank change, an emergency contact. An employment record, filed against the employee.' },
  'property.application': { label: 'Job applications', disposition: 'staff_record',
    reason: 'An application against a vacancy, linked to property.applicant. Recruitment records with their own retention under the disposal authority; not part of a resident\'s record.' },
  'property.approval_request': { label: 'Approval requests', disposition: 'staff_record',
    reason: 'A request routed to an employee for approval (leave, a purchase, a write-off). The delegation trail — a staff accountability record kept with the thing it approved.' },
  'property.approval_event': { label: 'Approval history', disposition: 'staff_record',
    reason: 'What happened to one approval request, step by step: raised, returned with a reason, resubmitted, escalated, approved and by what right. The officer named is a member of staff acting in their role, so this is the same staff accountability record as the request itself and is kept with it. No resident is named here; where a request is about a resident, that is on the thing it approves.' },
  'property.approval_delegation': { label: 'Planned approval delegations', disposition: 'staff_record',
    reason: 'One officer handing their approvals to another for a date range. An organisational record about two members of staff, and the evidence of why somebody other than the routed approver could decide a request on a given day, so it is kept with the approvals it covers.' },
  'property.held_change': {
    label: 'Changes held for approval',
    disposition: 'erasure_plan',
    retention: 'Kept with the record it changed: an employee\'s payroll details, a position, a supplier, an invoice or an asset.',
    reason: 'Payroll, position, supplier and capitalisation changes are about staff and suppliers and are kept as the approval trail behind the record. A write-off names a debtor in its summary, so the erasure plan sweeps the summary and label of a resident\'s write-offs (see the entry in section 7) and the amount survives.' },
  'property.access_review': { label: 'Access reviews', disposition: 'staff_record',
    reason: 'A manager confirming, or asking to change, a member of staff\'s access to the system. An access-control record about staff, kept with the access history.' },
  'property.access_review_queue': { label: 'Access reviews waiting to be raised', disposition: 'staff_record',
    reason: 'A note that a member of staff\'s role or position changed, so their access is reviewed. An access-control record about staff.' },
  'property.timesheet_reminder': { label: 'Timesheet reminders sent', disposition: 'staff_record',
    reason: 'That a member of staff was reminded to submit a week\'s timesheet. A payroll administration record about staff.' },
  'platform.sso_group_role': { label: 'Entra group to role mapping', disposition: 'not_personal',
    reason: 'Which identity-provider group gives which iConciergeCRM role. Groups and roles, not people.' },
  'platform.scim_group': { label: 'Groups sent by provisioning', disposition: 'not_personal',
    reason: 'The names and ids of the groups the council\'s identity provider keeps in step. Groups, not people.' },
  'platform.scim_group_member': { label: 'Who is in each provisioned group', disposition: 'not_personal',
    reason: 'A staff user id against a group id, kept in step by the identity provider. It goes with the staff account, which is classified in its own right.' },
  'platform.uptime_span': { label: 'Availability measurements', disposition: 'not_personal',
    reason: 'When each server was up: a host name, a build and two times. A machine, not a person.' },
  'platform.maintenance_window': { label: 'Planned maintenance', disposition: 'not_personal',
    reason: 'When maintenance was planned, why, and when the council was told. The officer who recorded it is a staff user id, kept as an operational record.' },
  'platform.incident': { label: 'Service incidents', disposition: 'not_personal',
    reason: 'Faults in the service, their times against targets and the root cause report. Who reported and who owned it are free-text staff or supplier names, kept as an operational record of the service, like the audit trail.' },
  'property.information_breach': { label: 'Information breach register', disposition: 'not_personal',
    reason: 'The council\'s register of actual and suspected breaches under the PRIS Act (WA) or the NSW mandatory notification scheme: what happened, how many people, the kinds of information, the assessment and the notifications. It names no affected individual; it counts them. Kept as the statutory register, and it must outlive any one person\'s erasure.' },
  'property.address_alignment': { label: 'Street and land registry address comparison', disposition: 'not_personal',
    reason: 'For each property, its street address beside the land registry\'s address for its parcels and what differs. Addresses of land, not of a person, and the reason an officer gave for accepting a difference.' },
  'property.gis_layer': { label: 'ArcGIS map layers', disposition: 'not_personal',
    reason: 'The address of each of the council\'s GIS layers, the attribute it is joined to iConciergeCRM on and the fields iConciergeCRM may write to it. Configuration, with the layer token sealed.' },
  'property.gis_sync_run': { label: 'GIS sync runs', disposition: 'not_personal',
    reason: 'Each pull from and push to a GIS layer: counts, and for each change the property or asset reference and the location or attribute values. Property and asset facts only; a push never carries an owner or anything about a person.' },
  'property.rating_review': { label: 'Rating reviews', disposition: 'not_personal',
    reason: 'A request to the rating team to check a property\'s valuation or category after a determination or a pool change, and the decision. It points at the property, the assessment and the application, and names no person.' },
  'platform.response_time_hour': { label: 'Response times by the hour', disposition: 'not_personal',
    reason: 'How many requests each route of the API answered in an hour and how fast, in timing buckets. Route names and counts only: no user, no record and no request content.' },
  'platform.restore_test': { label: 'Restore tests', disposition: 'not_personal',
    reason: 'When a backup was restored as a test, which file, how long it took and whether it passed. The officer who recorded a manual test is a staff user id, kept as an operational record like the audit trail.' },
  'platform.exit_export': { label: 'Exit exports', disposition: 'not_personal',
    reason: 'When a full export of the council\'s data was made, the folder it went to and its counts. The officer who started it is a staff user id, kept as an operational record.' },
  'platform.integration_client': { label: 'Integration clients', disposition: 'not_personal',
    reason: 'A council system that signs in to the API with client credentials: its name, client id, the hash of its secret and its limits. A system, not a person.' },
  'platform.integration_client_use': { label: 'Integration client use', disposition: 'not_personal',
    reason: 'When an integration client last asked for a token, and how many it has had. A system, not a person.' },
  'property.citizen_link': { label: 'Citizens of the council\'s own portal linked to an assessment', disposition: 'not_personal',
    reason: 'An assessment, the integration client that proved a citizen holds its rates notice, and the portal\'s own opaque reference for that citizen. No name, address or contact detail is held here; the assessment and its owners are classified in their own right.' },
  'property.citizen_link_attempt': { label: 'Failed citizen proofs, per assessment', disposition: 'not_personal',
    reason: 'A count of wrong proofs for an assessment number, so the check locks. No person is named.' },
  'property.payment_settlement_file': { label: 'Payment settlement files loaded', disposition: 'not_personal',
    reason: 'A BPAY or Australia Post file: its name, a fingerprint, counts and totals. No payer is named.' },
  'property.payment_settlement_item': { label: 'Payments received by BPAY, Australia Post and Payble', disposition: 'statutory_keep',
    reason: 'KEPT. A receipt of money against a rates assessment: the channel\'s receipt reference, the customer reference (an assessment number), the amount and the date. A financial record, retained with the rates ledger it posted to. No name or contact detail is held.' },
  'property.payble_config': { label: 'Payble connection', disposition: 'not_personal',
    reason: 'Whether Payble is switched on, and its sealed webhook secret. Configuration.' },
  'reporting.catalogue': { label: 'Reporting views published', disposition: 'not_personal',
    reason: 'The list of read-only reporting views and the tables they are built from. Configuration; the views themselves hold no copy of anything.' },
  'platform.access_grant': { label: 'Temporary access', disposition: 'staff_record',
    reason: 'A role lent to a member of staff for a date range while acting in another role, with who lent it and why. An access-control record about staff, and the evidence of why somebody could do something on a given day, so it is kept with the access history.' },
  'platform.staff_push_subscription': { label: 'Staff devices receiving notifications', disposition: 'not_personal',
    reason: 'The push address and keys of a browser a staff member turned notifications on for, tied to their staff user and removed with it. About staff sign-ins, not residents: no customer is linked and no resident erasure has anything to do here.' },
  'property.valuation_roll_import': { label: 'Landgate valuation roll imports', disposition: 'not_personal',
    reason: 'Each roll imported: its date, counts and who applied it. About properties, not people.' },
  'property.valuation_roll_line': { label: 'Lines of a Landgate valuation roll', disposition: 'not_personal',
    reason: 'A property\'s valuation number, address and old and new GRV or UV from the roll. Valuations attach to land, not to a person.' },
  'property.valuation_review': { label: 'Valuation reviews', disposition: 'not_personal',
    reason: 'An assessment\'s change of value or rating category and the interim it raised. Part of the rate record.' },
  'property.rate_deferment': { label: 'Deferred rates on the land', disposition: 'not_personal',
    reason: 'The deferred rates ledger of an assessment: amounts deferred, brought back and written off, with dates. It is a charge on the land and the council\'s claim on the State, kept with the rate record, and names no person.' },
  'property.esl_category': { label: 'Emergency Services Levy categories', disposition: 'not_personal',
    reason: 'Each year\'s ESL categories and their figures, as DFES publishes them. Configuration.' },
  'property.esl_remittance': { label: 'ESL remittances to DFES', disposition: 'not_personal',
    reason: 'Each quarter\'s ESL raised, concessions and the amount paid to DFES. Council finance, about no person.' },
  'property.rate_scenario': { label: 'Rating scenarios', disposition: 'not_personal',
    reason: 'A modelled rating configuration and its assumptions. Configuration, about categories and charges rather than people.' },
  'property.rate_scenario_line': { label: 'Lines of a rating scenario', disposition: 'not_personal',
    reason: 'A rate in the dollar, minimum or charge for a category in a modelled scenario. Configuration.' },
  'property.rate_revenue_budget': { label: 'Rates revenue budget', disposition: 'not_personal',
    reason: 'The council\'s budgeted rate revenue for each rating category in each year. Configuration.' },
  'property.settlement_wording': { label: 'Settlement statement wording', disposition: 'not_personal',
    reason: 'The paragraphs the council prints on its settlement statements and responses to orders and requisitions, by state. Configuration.' },
  'property.rate_small_balance_batch': { label: 'Small balance write-off batches', disposition: 'not_personal',
    reason: 'Each batch of small balances written off: its threshold, totals and who proposed and approved it.' },
  'property.rate_small_balance_line': { label: 'Small balance write-off lines', disposition: 'not_personal',
    reason: 'The assessment and the balance written off in a batch. Part of the rate record, which is kept and de-identified at the assessment.' },
  'property.rate_prepaid_posting': { label: 'Prepaid rates postings', disposition: 'not_personal',
    reason: 'The total of credit balances moved to the rates received in advance liability on a day, and its journals.' },
  'property.recovery_letter_template': { label: 'Debt recovery letter templates', disposition: 'not_personal',
    reason: 'The wording of the letter for each debt recovery stage, with merge fields. Configuration.' },
  'property.election': { label: 'Elections', disposition: 'not_personal',
    reason: 'Each local government election: its dates, nomination period and deposit. Configuration.' },
  'property.election_ward': { label: 'Election wards', disposition: 'not_personal',
    reason: 'The wards contested at an election and their vacancies. Configuration.' },
  'property.candidate_nomination': { label: 'Candidate nominations', disposition: 'not_personal',
    reason: 'A candidate standing for election is a matter of public record once nominations close; the nomination, deposit and checks are kept as the record of the election.' },
  'property.trust_category': { label: 'Trust categories', disposition: 'not_personal',
    reason: 'The council\'s trust categories and the accounts they are held in. Configuration.' },
  'property.trust_type': { label: 'Trust types', disposition: 'not_personal',
    reason: 'The types of trust holding within each category. Configuration.' },
  'property.trust_refund': { label: 'Trust refunds', disposition: 'not_personal',
    reason: 'A refund of money held in trust to an accounts payable creditor, with its confirmation and approval. A financial record; the person is the creditor, erased there in its own right.' },
  'property.trust_interest': { label: 'Interest on trust holdings', disposition: 'not_personal',
    reason: 'Interest posted against a trust holding. A financial record of the holding.' },
  'property.borrowing_allocation': { label: 'Loan interest allocation', disposition: 'not_personal',
    reason: 'How a loan\'s interest is shared across business units. Configuration.' },
  'property.lease_liability': { label: 'Lease liabilities (AASB 16)', disposition: 'not_personal',
    reason: 'The council\'s leases as lessee: lessor, term, payments, rate and the liability. A financial record.' },
  'property.lease_liability_payment': { label: 'Lease liability payments', disposition: 'not_personal',
    reason: 'Each lease payment split into principal and interest. A financial record.' },
  'property.grant_award': { label: 'Grants register', disposition: 'not_personal',
    reason: 'Grants received from funding bodies and provided to community groups: amounts, dates, conditions and acquittal. A grant provided names its recipient only by a link to the customer or creditor record, which is erased in its own right; the grant itself is the council\'s public record of money given.' },
  'property.grant_funder': { label: 'Grant funders', disposition: 'not_personal',
    reason: 'Funding bodies, how their money arrives and the report format they take. Organisations, not people.' },
  'property.grant_claim': { label: 'Grant claims invoiced to funders', disposition: 'not_personal',
    reason: 'A claim on a funder raised as an AR invoice, and whether it has been paid. A financial record.' },
  'property.reserve_budget': { label: 'Reserve budgets', disposition: 'not_personal',
    reason: 'Budgeted transfers and interest for each reserve in each year. Configuration.' },
  'property.bank_statement_file': { label: 'Bank statement files', disposition: 'not_personal',
    reason: 'Statement files loaded into a bank reconciliation: name, format, hash, line count and total. The council\'s own bank account, not a person.' },
  'property.ar_direct_debit_run': { label: 'Debtor direct debit runs', disposition: 'statutory_keep',
    retention: 'Financial transaction records, kept for seven years after the run under the council\'s disposal authority.',
    reason: 'The instalments debited in a run, with the account details used, kept as the council\'s record of what it took from whom. Financial record.' },
  'property.venue_debtor_rule_settings': { label: 'Debtor rules on bookings: settings', disposition: 'not_personal',
    reason: 'The days overdue, smallest amount, action and warning period. Configuration.' },
  'property.venue_debtor_run': { label: 'Debtor rules runs', disposition: 'not_personal',
    reason: 'When each run happened, the settings it used and how many hirers and bookings it acted on. The hirers are in the run items, classified by link.' },
  'property.venue_debtor_run_item': { label: 'Debtor rules run items', disposition: 'not_personal',
    reason: 'What a run did to a hirer, by link to the customer record only; the amounts are the council\'s receivables.' },
  'property.ar_invoice_group': { label: 'Invoice and receipt groups', disposition: 'not_personal',
    reason: 'How the council groups what it bills, with the wording printed on its invoices and its payment terms. Configuration.' },
  'property.ar_invoice_template': { label: 'Invoice templates', disposition: 'not_personal',
    reason: 'Ready-made invoices: description and lines from the fees schedule. Configuration.' },
  'property.ap_settings': { label: 'Accounts payable settings', disposition: 'not_personal', reason: 'Bill approval, local postcodes and the contractor super rate. Configuration.' },
  'property.ap_supplier_flag': { label: 'Supplier flags', disposition: 'not_personal', reason: 'The categories a council reports supplier spend by. Configuration.' },
  'property.ap_invoice_approval': { label: 'Bill approvals', disposition: 'staff_record', reason: 'Which officer submitted, approved or declined a supplier bill, and when. A financial control record about staff.' },
  'property.ap_match_override': { label: 'Coding corrections at invoice matching', disposition: 'staff_record', reason: 'An authorised officer\'s correction of the account or GST carried from an order, with the reason. A financial control record about staff.' },
  'property.procurement_quote_band': { label: 'Purchasing policy quote bands', disposition: 'not_personal', reason: 'How many quotes are required at each value. Configuration.' },
  // IT Service Management (build 41). Records are about the council's own staff and its IT, never a resident.
  'property.itsm_supplier_sla': { label: 'IT supplier service levels', disposition: 'third_party', reason: 'The support email a supplier gives for its IT service levels. A supplier\'s business address, not a resident.' },
  'property.procurement_tender_invite': { label: 'Suppliers invited to quote', disposition: 'third_party', reason: 'Which suppliers were invited to quote and the business email the request went to. Suppliers, not residents.' },
  'property.procurement_panel': { label: 'Supplier panels', disposition: 'not_personal', reason: 'Pre-qualified panels by service type and term.' },
  'property.procurement_panel_member': { label: 'Supplier panel members', disposition: 'third_party', reason: 'Which suppliers are on a panel. Suppliers, not residents.' },
  'property.contract_kpi': { label: 'Contract KPIs', disposition: 'not_personal', reason: 'The measures a council sets for a contract.' },
  'property.contract_kpi_result': { label: 'Contract KPI results', disposition: 'not_personal', reason: 'A contractor\'s result against a measure for a period.' },
  'property.pcard_card': { label: 'Purchasing cards', disposition: 'staff_record', reason: 'The officer a council card is issued to, its last four digits and its limits. About staff, not residents.' },
  'property.pcard_txn': { label: 'Purchasing card transactions', disposition: 'staff_record', reason: 'What a cardholder bought, how they coded it and who approved it. A financial record about staff.' },
  'property.pcard_txn_event': { label: 'Purchasing card transaction history', disposition: 'staff_record', reason: 'Who coded, approved or returned a card transaction, and when.' },
  'property.pcard_statement': { label: 'Purchasing card statements', disposition: 'not_personal', reason: 'The bank card statement files imported: reference, period, hash and totals.' },
  'property.pay_group': { label: 'Pay groups', disposition: 'not_personal', reason: 'The groups employees are paid in and how often. Configuration.' },
  'property.employment_history': { label: 'Employment history', disposition: 'staff_record', reason: 'Changes to an employee\'s position, salary, pay basis, employment type and status, with when and by whom. A payroll record about staff.' },
  'property.fuel_feed_settings': { label: 'Fuel bowser feed settings', disposition: 'not_personal', reason: 'Which tank and stock item the bowser dispenses, and whether a fully resolved file is posted by itself. Holds nothing about a person.' },
  'property.payroll_settings': { label: 'Payroll settings', disposition: 'not_personal', reason: 'The council\'s maximum super contribution base and payroll switches. Holds nothing about a person.' },
  'property.final_pay': { label: 'Final pay calculations', disposition: 'staff_record', reason: 'A termination pay calculation for an employee. A payroll record about staff.' },
  'property.external_pay_code': { label: 'External payroll pay codes', disposition: 'not_personal', reason: 'Which external pay code each interpreted bucket maps to, from a date. Holds nothing about a person.' },
  'property.external_pay_export': { label: 'External payroll exports', disposition: 'staff_record', reason: 'The hours file sent to the external payroll for a pay group and period, by employee number. A payroll record about staff.' },
  'property.external_pay_export_line': { label: 'External payroll export lines', disposition: 'staff_record', reason: 'One employee\'s hours for one pay code on an export, and whether the external payroll accepted it. A payroll record about staff.' },
  'property.external_payroll_import': { label: 'External payroll imports', disposition: 'staff_record', reason: 'A log of employee and leave balance files loaded from the external payroll, with the lines it could not apply. A payroll record about staff.' },
  'property.pay_adjustment': { label: 'Pay adjustments', disposition: 'staff_record', reason: 'Back pay worked out for an employee and the pay run that paid it. A payroll record about staff.' },
  'property.payroll_journal': { label: 'Payroll journals', disposition: 'staff_record', reason: 'Costing corrections and wages accruals posted from payroll, some naming the employee whose wages were moved. A payroll record about staff.' },
  'property.pay_calendar': { label: 'Pay calendar', disposition: 'not_personal', reason: 'Each pay group\'s pay periods, pay dates and whether a period is locked. Holds nothing about a person.' },
  'property.timesheet_correction': { label: 'Timesheet corrections', disposition: 'staff_record', reason: 'An approved timesheet\'s original and corrected entries with the reason and who decided. A payroll record about staff.' },
  'property.payroll_parallel_run': { label: 'Payroll parallel runs', disposition: 'staff_record', reason: 'A line by line comparison of interpreted hours with the payroll system\'s results, by employee number. A payroll record about staff.' },
  'property.leave_request_evidence': { label: 'Leave evidence links', disposition: 'staff_record', reason: 'Which personnel file document is the evidence for a leave request. A payroll record about staff.' },
  'property.leave_request_amendment': { label: 'Leave amendments', disposition: 'staff_record', reason: 'An approved leave request\'s dates and hours before and after a change, with the reason. A payroll record about staff.' },
  'property.award_rule_set': { label: 'Award rule sets', disposition: 'not_personal', reason: 'Dated versions of the award rules with their approval and test evidence. Holds nothing about a person.' },
  'property.allowance_type': { label: 'Allowance catalogue', disposition: 'not_personal', reason: 'The allowances a council pays and their rates. Holds nothing about a person.' },
  'property.employee_allowance': { label: 'Standing allowances', disposition: 'staff_record', reason: 'Allowances an employee receives for each day or week worked. A payroll record about staff.' },
  'property.timesheet_allowance_claim': { label: 'Allowance claims', disposition: 'staff_record', reason: 'Allowances claimed on an employee\'s timesheet. A payroll record about staff.' },
  'property.higher_duties': { label: 'Higher duties', disposition: 'staff_record', reason: 'Periods an employee worked at a higher classification, with approval. A payroll record about staff.' },
  'property.crew_entry': { label: 'Crew entries', disposition: 'staff_record', reason: 'Hours a supervisor entered for a crew, with who entered them. A payroll record about staff.' },
  'property.flexi_scheme': { label: 'Flexi schemes', disposition: 'not_personal', reason: 'Bandwidth, core hours and settlement rules for flexi-time. Holds nothing about a person.' },
  'property.flexi_settlement': { label: 'Flexi settlements', disposition: 'staff_record', reason: 'An employee\'s flexi hours worked, expected and carried for a settlement period. A payroll record about staff.' },
  'property.asset_import': { label: 'Asset register imports', disposition: 'not_personal', reason: 'A log of infrastructure register files loaded into the asset register, by asset number. Holds nothing about a person.' },
  'property.inventory_account_rule': { label: 'Inventory account designations', disposition: 'not_personal', reason: 'Which ledger account holds which stock item and location. Holds nothing about a person.' },
  'property.job_visit': { label: 'Works visits', disposition: 'not_personal', reason: 'When a crew or officer is scheduled to do the work on a job, where, and how it went. A record of council works, not about a resident.' },
  'property.work_crew': { label: 'Works crews', disposition: 'not_personal', reason: 'The crews a council sends out and who leads them. Configuration.' },
  'property.work_crew_member': { label: 'Works crew members', disposition: 'not_personal', reason: 'Which staff are on which crew. Configuration.' },
  'property.waste_property_bin': { label: 'Bins at a property', disposition: 'not_personal', reason: 'The extra and resized bins a property has. A fact about the property and its service, not about a person.' },
  'property.job_field_record': { label: 'Job field records', disposition: 'not_personal', reason: 'Photographs and notes a crew records on a works job with where they were taken. A record of council works, not about a person.' },
  'property.infringement_stage': { label: 'Infringement enforcement stages', disposition: 'not_personal', reason: 'The statutory stages a council sets, with their days and fees. Holds nothing about a person.' },
  'property.infringement_stage_settings': { label: 'Infringement stage settings', disposition: 'not_personal', reason: 'The jurisdiction and whether notices move on by themselves. Holds nothing about a person.' },
  'property.infringement_fee': { label: 'Infringement stage fees', disposition: 'statutory_keep', retention: 'Kept with the penalty notice it belongs to, and goes when that notice goes.', reason: 'The costs added to a penalty notice at each enforcement stage. Part of the notice, which holds no more about the person than the notice itself and follows the penalty notice rules.' },
  'property.budget_phasing_profile': { label: 'Budget phasing profiles', disposition: 'not_personal', reason: 'How a year\'s budget is spread across the months. Holds nothing about a person.' },
  'property.budget_version': { label: 'Budget versions', disposition: 'not_personal', reason: 'The draft, adopted, revised and forecast budgets of a financial year. Holds nothing about a person.' },
  'property.budget_line': { label: 'Budget lines', disposition: 'not_personal', reason: 'A budget amount for an account, cost centre or job. Holds nothing about a person.' },
  'property.budget_line_detail': { label: 'Budget line workings', disposition: 'not_personal', reason: 'The quantities and rates a zero-based budget line is built from. Holds nothing about a person.' },
  'property.budget_approval_step': { label: 'Budget review approval chain (build 51)', disposition: 'staff_record', reason: 'The steps a cost centre\'s budget review goes through, which may name a position or a member of STAFF as an approver. Configuration about employees, never a resident.' },
  'property.budget_review_submission': { label: 'Budget review submissions (build 51)', disposition: 'staff_record', reason: 'A cost centre\'s quarterly budget review as submitted, with the member of STAFF it was nominated to, if any. A record of an internal approval about employees, never a resident.' },
  'property.budget_review_round': { label: 'Budget review rounds (build 51)', disposition: 'not_personal', reason: 'A quarterly, monthly or annual review of a budget, the Responsible Accounting Officer\'s statement and the council\'s resolution. Holds nothing about a resident.' },
  'property.budget_review_step': { label: 'Budget review approval steps (build 51)', disposition: 'not_personal', reason: 'Each step of a submitted budget review, the position it went to and its decision. Holds nothing about a resident.' },
  'property.budget_variation': { label: 'Budget variations', disposition: 'not_personal', reason: 'A change to a budget line asked for at a review, and why. Holds nothing about a resident.' },
  'property.budget_setting': { label: 'Budget settings (build 51)', disposition: 'not_personal', reason: 'The parts of the account number a council budgets at, and the Responsible Accounting Officer named on the statement. Configuration.' },
  'platform.ops_check_ack': { label: 'System Health acknowledgements (build 51)', disposition: 'not_personal', reason: 'Which failing check an administrator set aside, why and until when. Holds nothing about a resident.' },
  'property.budget_submission': { label: 'Budget submissions', disposition: 'not_personal', reason: 'Whether a cost centre\'s budget has been submitted and approved, and the comment. Holds nothing about a person.' },
  'property.budget_salary_settings': { label: 'Salary model settings', disposition: 'not_personal', reason: 'The hours, on-cost rates and accounts the salary model uses. Holds nothing about a person.' },
  'property.budget_salary_change': { label: 'Salary model structure changes', disposition: 'not_personal', reason: 'Positions added, removed or changed in a budget version. About positions in the establishment, not people. Holds nothing about a person.' },
  'property.ltfp_model': { label: 'Long term financial plans', disposition: 'not_personal', reason: 'A plan, its base budget and the council\'s acceptance. Holds nothing about a person.' },
  'property.ltfp_scenario': { label: 'Long term financial plan scenarios', disposition: 'not_personal', reason: 'A scenario of a plan. Holds nothing about a person.' },
  'property.ltfp_assumption': { label: 'Long term financial plan assumptions', disposition: 'not_personal', reason: 'The inflators a scenario applies. Holds nothing about a person.' },
  'property.venue_terms': { label: 'Venue hire terms', disposition: 'not_personal', reason: 'The terms and conditions of hire a council sets for a venue and hirer type, and their versions. Holds nothing about a person.' },
  'property.venue_pricing_rule': { label: 'Venue pricing rules', disposition: 'not_personal', reason: 'Surcharges, discounts, minimum hire and packages on venue hire. Holds nothing about a person.' },
  'property.venue_resource': { label: 'Venue resources', disposition: 'not_personal', reason: 'Equipment, furniture and staff that can be booked with a venue, and how many there are. Holds nothing about a person.' },
  'property.venue_booking_resource': { label: 'Resources on a venue booking', disposition: 'not_personal', reason: 'How many of each resource a booking has. Holds nothing about a person.' },
  'property.venue_closure': { label: 'Venue closures', disposition: 'not_personal', reason: 'When a venue is closed and why. Holds nothing about a person.' },
  'property.venue_closure_booking': { label: 'Bookings a closure cancelled', disposition: 'not_personal', reason: 'Which bookings a closure cancelled and what was refunded; the booking itself carries any personal detail. Holds nothing about a person.' },
  'property.venue_change_rule': { label: 'Venue change rules', disposition: 'not_personal', reason: 'What a hirer may change, the notice and the fee. Holds nothing about a person.' },
  'property.venue_approval_rule': { label: 'Venue direct confirmation rules', disposition: 'not_personal', reason: 'Which bookings are confirmed without an officer. Holds nothing about a person.' },
  'property.venue_booking_terms': { label: 'Hire terms a hirer accepted', disposition: 'erasure_plan', retention: 'Kept with the booking it belongs to.', reason: 'Which version of the hire terms was accepted, when and from where. The erasure plan clears the network address and the link to the person (see the entry in section 7); that the terms were accepted stays with the booking.' },
  'property.venue_change_request': { label: 'Changes asked for on a venue booking', disposition: 'erasure_plan', retention: 'Kept with the booking it belongs to.', reason: 'A change to a booking, its fee and the decision. The erasure plan clears the link to the person and what was asked for (see the entry in section 7).' },
  'property.venue_event_status': { label: 'Venue event status pipelines', disposition: 'not_personal', reason: 'The statuses each kind of event passes through. Holds nothing about a person.' },
  'property.venue_run_item': { label: 'Event run sheets', disposition: 'not_personal', reason: 'Timed activities for an event and which team runs them. Holds nothing about a person.' },
  'property.venue_catering_item': { label: 'Venue catering menus', disposition: 'not_personal', reason: 'Menu items and packages with their prices. Holds nothing about a person.' },
  'property.venue_event_catering': { label: 'Catering on an event', disposition: 'not_personal', reason: 'Which menu items an event has and how many. Holds nothing about a person.' },
  'property.venue_reminder_rule': { label: 'Venue reminder rules', disposition: 'not_personal', reason: 'When reminders are sent and what they say. Holds nothing about a person.' },
  'property.venue_reminder_sent': { label: 'Venue reminders sent', disposition: 'not_personal', reason: 'Which reminder went for which booking; what was said is on the hirer\'s notifications. Holds nothing about a person.' },
  'property.venue_event': { label: 'Venue events', disposition: 'erasure_plan', retention: 'Kept with the bookings and money it belongs to.', reason: 'A performance, exhibition or function and its arrangements. The erasure plan clears the hirer\'s contact details, the name typed to sign the contract and the dietary notes (see the entry in section 7).' },
  'property.venue_proposal': { label: 'Venue proposals', disposition: 'erasure_plan', retention: 'Kept with the event.', reason: 'A proposal sent to a hirer and whether it was accepted. The erasure plan clears the name typed to accept it and the network address (see the entry in section 7).' },
  'property.venue_event_status_log': { label: 'Venue event progress', disposition: 'erasure_plan', retention: 'Kept with the event.', reason: 'Each status change on an event with the officer who made it. The erasure plan clears the notes, which can name the hirer (see the entry in section 7).' },
  'property.venue_event_order': { label: 'Event orders', disposition: 'erasure_plan', retention: 'Kept with the event.', reason: 'Each issue of an event order or banquet event order. The erasure plan replaces its content, which carries the hirer\'s contact details and dietary notes (see the entry in section 7).' },
  'property.venue_program': { label: 'Programs', disposition: 'not_personal', reason: 'Workshops, classes and holiday programs with their places, fees and age range. Holds nothing about a person.' },
  'property.venue_program_session': { label: 'Program sessions', disposition: 'not_personal', reason: 'When each session of a program runs. Holds nothing about a person.' },
  'property.venue_program_attendance': { label: 'Program attendance', disposition: 'not_personal', reason: 'Whether a registration attended a session; the person is on the participant record, which the erasure plan clears.' },
  'property.venue_program_offer': { label: 'Program waitlist offers', disposition: 'not_personal', reason: 'When a place was offered and what became of the offer; the person is on the participant record, which the erasure plan clears.' },
  'property.venue_participant': { label: 'Program participants', disposition: 'erasure_plan', retention: 'Kept with the program records.', reason: 'The people a resident registers for programs, often their children, with their date of birth for the age check. The erasure plan clears the names, date of birth and notes (see the entry in section 7).' },
  'property.venue_program_registration': { label: 'Program registrations', disposition: 'erasure_plan', retention: 'Kept with the program and its fees.', reason: 'A place in a program, its status and its fee invoice. It links the resident by customer_id, which the plan handles with the customer record; the participant\'s own details are cleared on the participant record (see the entry in section 7).' },
  'property.reporting_settings': { label: 'Financial reporting settings', disposition: 'not_personal', reason: 'The material variance threshold and the list of payments note. Holds nothing about a person.' },
  'property.finance_dashboard': { label: 'Finance dashboards', disposition: 'staff_record', reason: 'A dashboard a member of staff built, with its tiles. Belongs to the officer who made it; holds no resident information.' },
  'property.gl_history_line': { label: 'General ledger history from the old system', disposition: 'statutory_keep', retention: 'Kept with the council\'s financial records for their retention period, and disposed of under the disposal authority.', reason: 'Prior-year journal lines brought across at go-live. Part of the council\'s accounting records, which cannot be rewritten; it is not linked to any customer record.' },
  'property.payroll_history': { label: 'Pay history from the old system', disposition: 'staff_record', reason: 'Payslips from the old payroll system for employees and former employees. A payroll record about staff, kept for the period payroll records must be kept.' },
  'property.legacy_archive_record': { label: 'Legacy archive records', disposition: 'erasure_plan', retention: 'Sentenced under the council\'s disposal authority with the class of record it belongs to, as the record would have been in the old system.', reason: 'KEPT, AND A RESIDENT ERASURE DOES NOT REWRITE IT. These are the council\'s own records from the system it ran before, brought across read only because a council cannot delete its records. Each is shown only to staff who may see the module it came from. A resident\'s current details live in the customer register, which the erasure plan handles; the archive is the record of what the council held at the time, and is destroyed through the disposal process rather than on request.' },
  'property.report_layout': { label: 'Report layouts', disposition: 'staff_record', reason: 'The columns and order an officer chose for a report, and whether they shared it. Belongs to the officer; holds no resident information.' },
  'property.lsl_scheme': { label: 'Long service leave scheme', disposition: 'not_personal', reason: 'The qualifying service, entitlement and pro rata rules the council works to. Configuration.' },
  'property.timesheet_template': { label: 'Standard timesheet weeks', disposition: 'staff_record', reason: 'An employee\'s usual working week, used to fill in their timesheet. A record about staff.' },
  'property.plant_service_record': { label: 'Plant service history', disposition: 'not_personal', reason: 'Each service on a machine, its reading, cost and job. Holds nothing about a resident.' },
  'property.plant_compliance': { label: 'Plant registration, inspection, certification and insurance', disposition: 'not_personal', reason: 'The expiry dates and references of a machine\'s registration and certificates. Holds nothing about a person.' },
  'property.attractive_item': { label: 'Attractive items register', disposition: 'staff_record', reason: 'Equipment the council tracks and which officer holds it. About staff, not residents.' },
  'property.attractive_item_event': { label: 'Attractive item history', disposition: 'staff_record', reason: 'When an item was issued, returned, sighted or lost. About staff, not residents.' },
  'property.report_schedule': { label: 'Scheduled reports', disposition: 'staff_record', reason: 'A list an officer set to be emailed to staff on a schedule. About staff, not residents.' },
  'property.report_schedule_recipient': { label: 'Scheduled report recipients', disposition: 'staff_record', reason: 'Which members of staff receive a scheduled report.' },
  'property.report_schedule_run': { label: 'Scheduled report sends', disposition: 'staff_record', reason: 'When a scheduled report went to a member of staff and how many rows it held; the rows themselves are not kept.' },
  'property.prosecution': { label: 'Prosecutions', disposition: 'erasure_plan', retention: 'Kept with the court record of the matter.', reason: 'A matter before a court, the defendant as charged and the court\'s decision. Kept as the council\'s statutory record (see the entry in section 7).' },
  'property.infringement_adjustment': { label: 'Requests to withdraw, write off or reduce a penalty notice', disposition: 'not_personal', reason: 'The request, its reason and who decided it; the person is on the notice itself.' },
  'property.ltfp_override': { label: 'Long term financial plan figures', disposition: 'not_personal', reason: 'A figure for an account and year in a plan scenario, from a register or typed by an officer. Holds nothing about a person.' },
  'property.ranger_premises': { label: 'Licensed premises (kennels, catteries)', disposition: 'erasure_plan', retention: 'Kept with the licence and its inspections.', reason: 'Premises licensed and inspected on a cycle, with the holder. See the entry in section 7.' },
  'property.ranger_inspection': { label: 'Ranger inspections', disposition: 'erasure_plan', retention: 'Kept 7 years after action completed.', reason: 'Licensed premises, firebreak and ad hoc inspections, with the owner and what was found. See the entry in section 7.' },
  'property.compliance_case': { label: 'Compliance cases', disposition: 'erasure_plan', retention: 'Kept 7 years after action completed.', reason: 'An alleged breach of a local law: who and where, what was alleged, the steps and the outcome. See the entries in section 7.' },
  'property.compliance_case_event': { label: 'Compliance case steps', disposition: 'not_personal', reason: 'The steps taken on a case and by which officer; the person is on the case itself.' },
  'property.volunteer': { label: 'Bushfire brigade volunteers', disposition: 'staff_record', reason: 'Brigade members, their contact details and next of kin. Volunteers working for the council, not residents dealing with it.' },
  'property.volunteer_medical': { label: 'Volunteer medical information', disposition: 'staff_record', reason: 'Medical information a brigade member chose to give, seen only by those with orders.volunteer_medical.' },
  'property.volunteer_credential': { label: 'Volunteer clearances and licences', disposition: 'staff_record', reason: 'A brigade member\'s working with children check, licences and certificates, with their expiry.' },
  'property.employee_instrument': { label: 'Industrial instruments covering an employee', disposition: 'staff_record', reason: 'Which awards and enterprise agreements cover an employee, from when, and the rate for each. A payroll record about staff.' },
  'property.pay_rate_schedule': { label: 'Pay rate schedules', disposition: 'not_personal', reason: 'The date a new schedule of grade and step rates applies from, and who loaded and approved it. Configuration.' },
  'property.pay_rate_dated': { label: 'Dated grade and step rates', disposition: 'not_personal', reason: 'The hourly rate for a grade and step from a date. Holds nothing about a person.' },
  'property.award_custom_rule': { label: 'Council-defined pay rules', disposition: 'not_personal', reason: 'A pay rule the council wrote: its conditions, what it pays, and who wrote and approved it. Configuration.' },
  'property.timesheet_check': { label: 'Timesheet checks', disposition: 'not_personal', reason: 'The checks a timesheet passes before it is submitted and whether each stops it or warns. Configuration.' },
  'property.award_scenario': { label: 'Award engine test scenarios', disposition: 'not_personal', reason: 'An invented week of timesheet lines and what the engine should pay for it, for testing rule sets. Holds nothing about a person.' },
  'property.timesheet_entry_document': { label: 'Files attached to a timesheet line', disposition: 'not_personal', reason: 'Which timesheet line a timesheet document is for. The document itself is classified with timesheet documents.' },
  'property.job_schedule': { label: 'Recurring work schedules', disposition: 'not_personal', reason: 'Routine work, how often it falls due and how it is coded. Configuration.' },
  'property.job_schedule_occurrence': { label: 'Recurring work raised', disposition: 'not_personal', reason: 'Which job was raised for which due date of a schedule.' },
  'property.job_coding_rule': { label: 'Job coding rules', disposition: 'not_personal', reason: 'How a job raised from a request of a type, about an asset class or in a locality is coded. Configuration.' },
  'property.venue_booking_cart': { label: 'Bookings of several spaces', disposition: 'erasure_plan', retention: 'Kept with the venue bookings and their invoice.', reason: 'One reference for several venue spaces booked together, with the hirer and the one invoice. See the entry in section 7.' },
  'property.roster_pattern': { label: 'Roster patterns', disposition: 'not_personal', reason: 'A repeating cycle of shifts for a unit. Configuration.' },
  'property.roster_pattern_shift': { label: 'Shifts in a roster pattern', disposition: 'staff_record', reason: 'A shift in a repeating pattern, sometimes with the employee who works it. A rostering record about staff.' },
  'property.roster_availability': { label: 'Staff availability for rostering', disposition: 'staff_record', reason: 'When an employee cannot work or would prefer to, for rostering. A record about staff.' },
  'property.roster_rule': { label: 'Roster rules', disposition: 'not_personal', reason: 'The break, longest shift and rest rules shifts are checked against. Configuration.' },
  'property.asset_feed_import': { label: 'Asset Vision files loaded', disposition: 'not_personal', reason: 'Each lifecycle or forecast file loaded from Asset Vision, with its counts. Holds nothing about a person beyond the staff member who loaded it.' },
  'property.asset_feed_row': { label: 'Asset Vision file rows', disposition: 'not_personal', reason: 'Each row of an Asset Vision file as it arrived and what it matched. Asset condition and cost figures only.' },
  'property.asset_forecast': { label: 'Asset Vision ten year forecast', disposition: 'not_personal', reason: 'Forecast spending by asset class and financial year. Holds nothing about a person.' },
  'property.risk': { label: 'Risk register', disposition: 'not_personal', reason: 'Organisational and operational risks with their ratings, controls and owner. The owner is a member of staff in their role; nothing here is about a resident.' },
  'property.risk_treatment': { label: 'Risk treatments', disposition: 'not_personal', reason: 'Actions to treat a risk, with the staff member responsible in their role.' },
  'property.risk_review': { label: 'Risk reviews', disposition: 'not_personal', reason: 'Each review of a risk, its rating and the reviewer in their role.' },
  'property.risk_appetite': { label: 'Risk appetite', disposition: 'not_personal', reason: 'The highest band the council accepts by category. Holds nothing about a person.' },
  'property.time_clock_event': { label: 'Clock on and off', disposition: 'staff_record', reason: 'When an employee clocked on and off from their device, and where the device was if they allowed it, behind the timesheet line it became. A record about staff, kept with their time records.' },
  'property.hr_letter_template': { label: 'Offer and contract letter templates', disposition: 'not_personal', reason: 'The council\'s wording for offer and contract letters, with merge fields. Holds nothing about a person.' },
  'property.hr_letter': { label: 'Offer and contract letters', disposition: 'staff_record', reason: 'A letter made for a candidate from a template, with the salary and start offered and their answer. Kept with the recruitment file.' },
  'property.new_starter_entry': { label: 'New starter details', disposition: 'staff_record', reason: 'The tax file number declaration, super fund, bank account and emergency contact a new starter gave, held until payroll applies them to their employee record. A record about staff.' },
  'property.pool_vehicle_booking': { label: 'Pool vehicle bookings', disposition: 'staff_record', reason: 'Which member of staff booked which pool vehicle, when, for what and where, with the kilometres. A record about staff and fleet use.' },
  'property.award_register': { label: 'Award register', disposition: 'not_personal', reason: 'Each award the council pays under: its serial, Gazette reference, dates and term. Holds nothing about a person.' },
  'property.award_increase': { label: 'Award increases', disposition: 'not_personal', reason: 'The pay increases an award sets and the schedule of rates each became. Holds nothing about a person beyond the officer who answered for it.' },
  'property.award_minimum': { label: 'Award minimum rates', disposition: 'not_personal', reason: 'Table 1 of the award: the minimum weekly rate for each band and level. Holds nothing about a person.' },
  'property.award_allowance': { label: 'Award allowances', disposition: 'not_personal', reason: 'Table 2 of the award: each allowance and its amount by date. Holds nothing about a person.' },
  'property.award_pack_load': { label: 'Award packs loaded', disposition: 'not_personal', reason: 'Each award pack loaded, its version, fingerprint and whether its signature checked. Holds nothing about a person beyond the officer who loaded it.' },
  'property.stp_sbr_settings': { label: 'STP lodgement channel', disposition: 'not_personal', reason: 'The ATO channel settings: environment, endpoints, BTC\'s software ID and the sealed machine credential. Holds nothing about a person beyond the officers who changed it.' },
  'property.stp_lodgement': { label: 'STP lodgements to the ATO', disposition: 'staff_record', reason: 'Each pay event iConciergeCRM sent to the ATO: the declaration and who made it, the message with tax file numbers masked, and the ATO\'s answer. A payroll record about staff, kept as the employer\'s record of its reporting.' },
  'property.stp_lodgement_message': { label: 'ATO messages about a lodgement', disposition: 'staff_record', reason: 'What the ATO said about a lodgement, per payee where it named one. A payroll record about staff.' },
  'property.eftpos_settings': { label: 'EFTPOS settings', disposition: 'not_personal', reason: 'Whether EFTPOS through Linkly is on, and its endpoints. Holds nothing about a person.' },
  'property.eftpos_terminal': { label: 'EFTPOS PIN pads', disposition: 'not_personal', reason: 'Each paired PIN pad, its counter and its sealed pairing secret. Holds nothing about a person beyond the officer who paired it.' },
  'property.eftpos_transaction': { label: 'EFTPOS transactions', disposition: 'statutory_keep', reason: 'Each amount sent to a PIN pad and the bank\'s answer: card type, a masked card number and the bank\'s references, never a full card number. Kept as part of the financial record of the payment (with the receipt it paid) for the period the council keeps financial records; holds no customer identifier.' },
  'property.asset_vision_api': { label: 'Asset Vision API connection', disposition: 'not_personal', reason: 'The address, sealed key, paths and field names for Asset Vision. Holds nothing about a person.' },
  'property.kb_article_request_type': { label: 'Articles suggested for a request type', disposition: 'not_personal', reason: 'Which help articles to offer on which request type. Holds nothing about a person.' },
  'property.kb_article_feedback': { label: 'Help article feedback', disposition: 'erasure_plan', retention: 'Kept as counts; comments cleared on request.', reason: 'Whether an article helped, with an optional comment. See the entry in section 7.' },
  'property.search_document': { label: 'Search index', disposition: 'erasure_plan', retention: 'Rebuilt from the records it copies.', reason: 'A copy of the text of records, for searching. See the entry in section 7.' },
  'property.search_queue': { label: 'Search index queue', disposition: 'not_personal', reason: 'Which records changed and need indexing. Points at records only.' },
  'property.ai_feature_setting': { label: 'AI feature switches', disposition: 'not_personal', reason: 'Configuration. Holds nothing about a person.' },
  'property.ai_audit_log': { label: 'AI prompts and responses', disposition: 'erasure_plan', retention: 'Kept as the record of what was sent to the AI provider.', reason: 'Prompts may quote a resident. See the entry in section 7.' },
  'property.sr_triage_settings': { label: 'Triage settings', disposition: 'not_personal', reason: 'The duplicate distance and window. Holds nothing about a person.' },
  'property.sr_triage': { label: 'Triage suggestions', disposition: 'erasure_plan', retention: 'Kept for reporting acceptance rates.', reason: 'What was suggested for a request, with a one-line summary. See the entry in section 7.' },
  'property.state_pack_load': { label: 'State configuration packs loaded', disposition: 'not_personal', reason: 'When a state pack was loaded and by which officer.' },
  'property.sr_survey_settings': { label: 'Survey settings', disposition: 'not_personal', reason: 'Whether surveys are sent, the sample and the low score. Holds nothing about a person.' },
  'property.sr_survey_question': { label: 'Survey questions', disposition: 'not_personal', reason: 'The wording of up to five questions. Holds nothing about a person.' },
  'property.sr_survey_type_rule': { label: 'Survey rules per request type', disposition: 'not_personal', reason: 'Which request types are left out or sampled. Holds nothing about a person.' },
  'property.sr_survey_key': { label: 'Survey link signing key', disposition: 'not_personal', reason: 'The key that signs survey links. Holds nothing about a person.' },
  'property.sr_survey': { label: 'Surveys after a request', disposition: 'erasure_plan', retention: 'Scores kept for reporting; the resident and their comment cleared on request.', reason: 'One survey per finished request with the answers. See the entry in section 7.' },
  'property.sr_survey_followup': { label: 'Low score follow ups', disposition: 'erasure_plan', retention: 'Kept as a record of the follow up.', reason: 'The team leader\'s follow up of a low score. See the entry in section 7.' },
  'property.webhook_subscription': { label: 'Outbound webhook subscriptions', disposition: 'not_personal', reason: 'An integration client\'s address, events and sealed signing secret. Holds nothing about a person.' },
  'property.webhook_delivery': { label: 'Outbound webhook delivery log', disposition: 'not_personal', reason: 'What was sent to an integration client and its answer. The events carry record ids and references, never a resident\'s name or contact details.' },
  'property.inbound_mailbox': { label: 'Shared mailboxes read for requests', disposition: 'not_personal', reason: 'A council mailbox and the request type its mail starts as. Holds nothing about a person.' },
  'property.inbound_email_settings': { label: 'Email in protections', disposition: 'not_personal', reason: 'The attachment size limit, blocked file types and loop limit. Holds nothing about a person.' },
  'property.inbound_email': { label: 'Emails received into requests', disposition: 'erasure_plan', retention: 'Kept as the mailbox\'s handling log; the sender cleared on request.', reason: 'Who sent each email and what became of it. See the entry in section 7.' },
  'property.privacy_notice': { label: 'Collection notices', disposition: 'not_personal', reason: 'The words residents read before giving the council information. Holds nothing about a person.' },
  'property.assistant_conversation': { label: 'Assistant conversations', disposition: 'erasure_plan', retention: 'Kept for reporting; the resident cleared on request.', reason: 'A chat with a signed-in resident. See the entry in section 7.' },
  'property.assistant_message': { label: 'Assistant messages', disposition: 'erasure_plan', retention: 'The log of each chat; removed on request.', reason: 'Every message both ways with what it answered from. See the entry in section 7.' },
  'property.cc_config': { label: 'Contact centre connection', disposition: 'not_personal', reason: 'The platform, region, API client and sealed secrets. Holds nothing about a person.' },
  'property.cc_call': { label: 'Phone calls', disposition: 'erasure_plan', retention: 'Kept for reporting; the caller is cleared on request.', reason: 'A call with the caller\'s number. See the entry in section 7.' },
  'property.cc_call_request': { label: 'Requests raised from calls', disposition: 'not_personal', reason: 'Which call a request came from. Points at records handled elsewhere.' },
  'property.sla_calendar': { label: 'Service level calendars', disposition: 'not_personal', reason: 'The council\'s opening hours. Holds nothing about a person.' },
  'property.sla_calendar_hours': { label: 'Opening hours', disposition: 'not_personal', reason: 'One day\'s opening hours. Holds nothing about a person.' },
  'property.sla_closure': { label: 'Closure days', disposition: 'not_personal', reason: 'A day the council is closed. Holds nothing about a person.' },
  'property.sr_sla_policy': { label: 'Service level policies', disposition: 'not_personal', reason: 'Response and resolution targets per request type and priority. Holds nothing about a person.' },
  'property.sr_sla_settings': { label: 'Service level settings', disposition: 'not_personal', reason: 'What counts as a response, and the warning percentage. Holds nothing about a person.' },
  'property.sr_sla_escalation_rule': { label: 'Escalation rules', disposition: 'not_personal', reason: 'Who is told when a service level is missed: council staff mailboxes, never a resident.' },
  'property.sr_sla_event': { label: 'Service level warnings, breaches and escalations', disposition: 'not_personal', reason: 'When a request\'s service level was missed and which staff were told. Points at the request, which is handled with the request.' },
  'property.complaint_category': { label: 'Complaint categories', disposition: 'not_personal', reason: 'The council\'s classification of complaints. Holds nothing about a person.' },
  'property.complaint_stage': { label: 'Complaint stages', disposition: 'not_personal', reason: 'The names of the lifecycle stages. Holds nothing about a person.' },
  'property.complaint_settings': { label: 'Complaint timeframes', disposition: 'not_personal', reason: 'How long the council allows to acknowledge and resolve. Holds nothing about a person.' },
  'property.complaint_external_body': { label: 'Oversight bodies', disposition: 'not_personal', reason: 'The Ombudsman and other bodies a complaint can go to. Holds nothing about a person.' },
  'property.complaint': { label: 'Complaints, compliments and suggestions', disposition: 'erasure_plan', retention: 'Kept as the record of how the council handled a complaint about itself; the contact details are cleared on request.', reason: 'A complaint with the customer\'s details. See the entries in section 7.' },
  'property.complaint_note': { label: 'Notes on complaints', disposition: 'erasure_plan', retention: 'Kept with the complaint.', reason: 'The conversation on a complaint, including the customer\'s own words. See the entry in section 7.' },
  'property.complaint_access': { label: 'Managers named on a restricted complaint', disposition: 'not_personal', reason: 'Which staff may read a restricted complaint. Points at staff users, never a resident.' },
  'property.complaint_action': { label: 'Improvement actions from complaints', disposition: 'not_personal', reason: 'What the council will change, who owns it and by when. About the council\'s own work.' },
  'property.complaint_stage_history': { label: 'Complaint stage history', disposition: 'not_personal', reason: 'When a complaint moved stage and which officer moved it. Points at the complaint.' },
  'property.complaint_event': { label: 'Complaint timeframe breaches', disposition: 'not_personal', reason: 'When a complaint missed a timeframe and which staff were told.' },
  'property.record_view': { label: 'Who viewed a record', disposition: 'not_personal', retention: 'Kept for the retention period set on the privacy screen, then purged.', reason: 'Which member of staff opened which record and when. It names staff, not the resident, and it is the evidence a privacy complaint about access relies on, so it is not erased with the resident.' },
  'property.record_view_setting': { label: 'Which records log a view', disposition: 'not_personal', reason: 'Configuration. Holds nothing about a person.' },
  'property.record_view_retention': { label: 'How long views are kept', disposition: 'not_personal', reason: 'Configuration. Holds nothing about a person.' },
  'property.letter_template': { label: 'Correspondence templates', disposition: 'not_personal', reason: 'The council\'s wording with merge fields. Holds nothing about a person.' },
  'property.letter_template_version': { label: 'Correspondence template versions', disposition: 'not_personal', reason: 'Earlier wording of a template. Holds nothing about a person.' },
  'property.letter_sent': { label: 'Letters and templated emails sent', disposition: 'erasure_plan', retention: 'Kept with the record it was sent from; the address is cleared on request.', reason: 'Which letter went to whom. See the entry in section 7.' },
  'property.ticketing_settings': { label: 'Ticketing settings', disposition: 'not_personal', reason: 'Whether ticketing is on, the revenue account, the sealed wallet credentials and the other platform\'s connection. Holds nothing about a person.' },
  'property.ticket_refund_policy': { label: 'Ticket refund policies', disposition: 'not_personal', reason: 'How much comes back how close to an event. Holds nothing about a person.' },
  'property.ticket_seat_map': { label: 'Seat maps', disposition: 'not_personal', reason: 'A venue\'s seating layout. Holds nothing about a person.' },
  'property.ticket_seat': { label: 'Seats', disposition: 'not_personal', reason: 'Each seat in a seat map. Holds nothing about a person.' },
  'property.ticket_event': { label: 'Ticketed events', disposition: 'not_personal', reason: 'An event tickets are sold for. Holds nothing about a person.' },
  'property.ticket_type': { label: 'Ticket types', disposition: 'not_personal', reason: 'The ticket types and prices of an event. Holds nothing about a person.' },
  'property.ticket_price_window': { label: 'Early-bird prices', disposition: 'not_personal', reason: 'A discounted price for a time. Holds nothing about a person.' },
  'property.ticket_event_seat': { label: 'Seat states for an event', disposition: 'not_personal', reason: 'Whether each seat is available, held or sold, pointing at the ticket. Holds nothing about a person itself.' },
  'property.ticket_season': { label: 'Seasons and bundles', disposition: 'not_personal', reason: 'A season or bundle on sale. Holds nothing about a person.' },
  'property.ticket_order': { label: 'Ticket orders', disposition: 'erasure_plan', retention: 'Kept as the financial record of the sale.', reason: 'A purchase with the buyer\'s details. See the entry in section 7.' },
  'property.ticket': { label: 'Tickets', disposition: 'erasure_plan', retention: 'Kept with the order.', reason: 'One admission, with the holder\'s name. See the entry in section 7.' },
  'property.ticket_season_pass': { label: 'Season passes', disposition: 'erasure_plan', retention: 'Kept with the order.', reason: 'A pass sold to a customer. See the entry in section 7.' },
  'property.ticket_credit': { label: 'Ticket credits', disposition: 'erasure_plan', retention: 'Kept until used, refunded or expired.', reason: 'A credit a customer holds. See the entry in section 7.' },
  'property.ticket_credit_use': { label: 'Ticket credits used', disposition: 'not_personal', reason: 'Which credit paid towards which order, and how much. Points at records handled above.' },
  'property.ticket_external_event': { label: 'Events on another ticketing platform', disposition: 'not_personal', reason: 'An event pulled in from another platform. Holds nothing about a person.' },
  'property.ticket_external_sale': { label: 'Sales on another ticketing platform', disposition: 'erasure_plan', retention: 'Kept for reporting; the buyer is cleared on request.', reason: 'A sale pulled in from another platform, with the buyer. See the entry in section 7.' },
  'property.employee_fbt': { label: 'Employee fringe benefits', disposition: 'staff_record', reason: 'An employee\'s reportable fringe benefit and taxable value for an FBT year. A payroll record about staff.' },
  'property.elected_member_payment': { label: 'Elected member fees and allowances', disposition: 'statutory_keep', retention: 'Kept with the council\'s financial records; disclosed in the annual report.', reason: 'What the mayor, deputy mayor and councillors were paid, by type. Elected members, whose remuneration the council must report publicly; not a resident record.' },
  'property.bank_rule': { label: 'Bank rules', disposition: 'not_personal',
    reason: 'Which ledger account a recurring bank statement item belongs to (account fees, merchant fees). Configuration.' },
  'property.ar_settings': { label: 'Receivables settings', disposition: 'not_personal',
    reason: 'The invoicing threshold. Configuration.' },
  'property.cashier_location': { label: 'Cashier locations', disposition: 'not_personal',
    reason: 'The council\'s receipting counters. Configuration.' },
  'property.cashier_assignment': { label: 'Cashier counter assignments', disposition: 'not_personal',
    reason: 'Which counter a staff member receipts at. About staff accounts, not residents.' },
  'property.cashier_session': { label: 'Cashier sessions', disposition: 'not_personal',
    reason: 'A staff member\'s receipting session: when it opened and closed, what was counted and expected by tender, and the difference. A financial control record about staff, not residents.' },
  'property.land_charge_type': { label: 'One-off land charge types', disposition: 'not_personal',
    reason: 'The council\'s catalogue of one-off land charges (a hazard reduction burn, firebreak works): fee, income account and interest treatment. Configuration.' },
  'property.wa_rebate_claim': { label: 'Rebate claims to the State', disposition: 'not_personal',
    reason: 'Each WA rebate claim batch: its number, year, totals, lodgement and response dates and file hash. The lines name the assessments and are de-identified on erasure.' },
  'property.recovery_stage_rule': { label: 'Debt recovery stages and fees', disposition: 'not_personal',
    reason: 'When each recovery stage is taken, the smallest balance it applies to and the fee it charges. Configuration.' },
  'property.recovery_run': { label: 'Debt recovery runs', disposition: 'not_personal',
    reason: 'Each recovery run: its date, counts, fees total, the staff user or the schedule that ran it, and the assessment numbers of any that failed. The actions themselves are recovery actions on the assessment and follow it.' },
  'property.notice_extract_run': { label: 'Rates notice print files sent to the notice supplier', disposition: 'not_personal',
    reason: 'Each print file made for the notice production supplier: its year, type, layout, counts, total and hash, and the staff user who made it. The file itself is not kept, so no name or address is held here.' },
  'property.notice_return_run': { label: 'Status files and notice documents returned by the notice supplier', disposition: 'not_personal',
    reason: 'Each return from the notice supplier: counts matched and unmatched, and the notice numbers that could not be matched. Notice numbers only; the PDFs are attachments on the assessment and follow it.' },
  'property.m365_settings': { label: 'Microsoft 365 calendar and SharePoint settings', disposition: 'not_personal',
    reason: 'Whether appointments go into hosts\' Outlook calendars and which registers are copied to which SharePoint library. Configuration. No customer register can be chosen, so nothing about a resident is filed outside iConciergeCRM.' },
  'property.ledger_export_profile': { label: 'Export layouts for another finance system', disposition: 'not_personal',
    reason: 'The columns, headings and formats of each general ledger, debtor or receipt export. Configuration.' },
  'property.ledger_export_run': { label: 'Exports run for another finance system', disposition: 'not_personal',
    reason: 'Each export run: its range, row count, total, file hash and the staff user who ran it. The file itself is not kept.' },
  'platform.role_cost_centre_scope': { label: 'Cost centre ranges a role may buy for', disposition: 'not_personal',
    reason: 'The cost centre code prefixes a role is limited to on requisitions and orders. Configuration of a role, not of a person.' },
  'property.gl_journal_category': { label: 'Journal categories', disposition: 'not_personal',
    reason: 'The list of journal categories and whether each may reach a control account. Configuration.' },
  'property.gl_module_period_rule': { label: 'How each module closes', disposition: 'not_personal',
    reason: 'For each ledger module, whether it closes with the period, stays open until rollover or closes by itself. Configuration.' },
  'property.gl_period_module': { label: 'Module status in each period', disposition: 'not_personal',
    reason: 'Whether each module is open or closed in each accounting period, when it closed, the staff user who closed it and any imbalance warning. A financial control record of the council.' },
  'property.gl_period_close_run': { label: 'Period close log', disposition: 'not_personal',
    reason: 'Each check, close, rollover and reopening of a period, with the checklist as it stood and the staff user who ran it. A financial control record.' },
  'property.recon_schedule': { label: 'Reconciliation schedule', disposition: 'not_personal',
    reason: 'How often each module is reconciled, and the tolerance. Configuration.' },
  'property.recon_signoff': { label: 'Reconciliation sign-off register', disposition: 'not_personal',
    reason: 'Each reconciliation prepared and signed off: the ledger and module balances, the explanation of any difference, and the two staff users who prepared and signed it. A financial control record; it names no resident.' },
  'property.fbt_year': { label: 'FBT rates by year', disposition: 'not_personal',
    reason: 'The FBT rate, gross-up rates, statutory fraction and reporting threshold for each FBT year. Reference data.' },
  'platform.role_gl_scope': { label: 'Account ranges a role may journal to', disposition: 'not_personal',
    reason: 'The account code prefixes a role is limited to. Configuration of a role, not of a person.' },
  'property.approval_kind': { label: 'Approval paths', disposition: 'not_personal',
    reason: 'The council\'s own configuration of how each kind of approval is routed, escalated and when a second person signs. Positions, amounts and days; no person.' },
  'property.staff_mobile_user_order': { label: 'Staff mobile view tile order', disposition: 'staff_record',
    reason: 'The order one staff member arranged their mobile view\'s tiles in. A preference of a staff sign-in, nothing about a resident.' },
  'property.workflow_structure': { label: 'Structure each workflow follows', disposition: 'not_personal',
    reason: 'Which organisation structure Service Requests follows. Configuration, about no person.' },
  'property.staff_mobile_module': { label: 'Staff mobile view switches', disposition: 'not_personal',
    reason: 'Which tiles the staff mobile view offers. Configuration, about no person.' },
  'property.finance_setting': { label: 'Finance settings', disposition: 'not_personal',
    reason: 'When the council\'s financial year starts and what it calls the four parts of an account number. Configuration, about no person.' },
  'property.tracking_category': { label: 'Tracking categories', disposition: 'not_personal',
    reason: 'The kinds of tag a council puts on a ledger line (fund, grant, asset, ward, work type, fleet). Configuration, about no person.' },
  'property.tracking_value': { label: 'Tracking values', disposition: 'not_personal',
    reason: 'The values of a tracking category: a fund, a grant title, an asset number, a ward, a plant number. Reference data about council money and things, not about a person.' },
  'property.account_tracking_rule': { label: 'Account tracking rules', disposition: 'not_personal',
    reason: 'Which tracking categories an account hides, offers or requires. Configuration, about no person.' },
  'property.transaction_line_tracking': { label: 'Tracking tags on ledger lines', disposition: 'not_personal',
    reason: 'The tags on one ledger, bill, invoice, order or pay costing line. A finance record holding only a line reference and a tag value; who the line is about lives on the line itself and is handled there.' },
  'property.employee_cost_split': { label: 'Employee wage cost splits', disposition: 'staff_record',
    reason: 'How one employee\'s wages are spread across account numbers, projects and percentages. A payroll record about staff.' },
  'property.stp_payee_line': { label: 'Single Touch Payroll payee lines', disposition: 'staff_record',
    reason: 'What was reported to the ATO for one employee in one pay event. A taxation record; the council cannot alter what it has already reported.' },
  'property.whs_incident': { label: 'Work health and safety incidents', disposition: 'statutory_keep',
    reason: 'KEPT. Work Health and Safety Act 2011 (NSW) s.38 and Regulation cl.699 — a notifiable incident record must be kept for at least five years and must not be edited without a safety reason. It may name a member of the public who was involved or who witnessed it, so a resident erasure REPORTS a mention for an officer to deal with (rule WHS_INCIDENT_NAMED) rather than sweeping it. Already exempt from the text sweep for that reason.' },
  'property.ap_creditor': { label: 'Suppliers (accounts payable)', disposition: 'third_party',
    reason: 'A supplier the council pays. Often a sole trader, so the name and the contact details can be a person\'s — but the record exists because of a CONTRACT and a payment, and it carries statutory financial retention exactly as accounts receivable does. Not reachable by a resident erasure, and not something one should quietly delete out of a reconciled ledger.' },
  'property.sr_vendor': { label: 'Service-request contractors', disposition: 'third_party',
    reason: 'The contractor a job is dispatched to. An organisation and its work email; a contract record, not a resident record.' },
  'property.da_referral_body': { label: 'DA referral bodies', disposition: 'third_party',
    reason: 'The agencies a development application is referred to (Transport for NSW, Rural Fire Service). An organisation and its lodgement mailbox.' },
  'property.external_authority': { label: 'Other authorities that own things in the council\'s area', disposition: 'third_party',
    reason: 'The same shape as property.da_referral_body above, and classified the same way for the same reason. Found by the personal-column rule on `phone` and `email`, which here are ORGANISATIONS\' PUBLISHED FAULT LINES — Sydney Water\'s 13 20 90, Ausgrid\'s 13 13 88, the NBN damage line — of the kind printed on a bill and on the side of a van, typed into the register by an administrator in Service Requests, Other authorities. Not one of them is a person\'s contact detail, and `after_hours_phone` exists precisely because what is recorded here is an organisation\'s switchboard rather than anybody\'s mobile. There is no customer_id on the table and no link to one: a row is a statement about who owns a water main, which is true whether or not any resident has ever reported anything. A resident erasure therefore has nothing to do here, and clearing a number would do active harm — it is the number a resident standing in front of a burst main at two in the morning is given. Where a referral touches a RESIDENT\'S record it is on property.service_request (referred_authority_id, referral_note), which the erasure plan reaches as part of the request itself. The one case worth naming, because the trolley-collection row invites it: a council that types a named contact at a retailer into `notes` or `email` has put a person into a third-party register, exactly as a sole trader\'s name sits on property.ap_creditor, and the screen says so rather than pretending the column cannot hold one.' },
  'property.community_organisation': { label: 'Stakeholder organisations', disposition: 'third_party',
    reason: 'The organisation itself — a sporting club, a chamber of commerce — with its switchboard and general email. The PEOPLE at it are property.community_contact, which the erasure plan above classifies and de-identifies.' },
  'property.stp_payer': { label: 'STP payer (the council itself)', disposition: 'not_personal',
    reason: 'The council\'s own ABN, branch and contact details as the reporting employer to the ATO. It is the council, not a person.' },

  // -------------------------------------------------------------------------
  // FALSE POSITIVES — written down because somebody looked
  // -------------------------------------------------------------------------
  'property.street': { label: 'Street register', disposition: 'not_personal',
    reason: '`full_name` here is the STREET\'s full name — "Poplar Avenue, Armidale NSW 2350". The register is about land, exactly like property.property and property.parcel, and it is exempt from the resident text sweep for the same reason: a resident called Parade must not have the street swept out from under the register.' },
  'property.animal_settings': { label: 'Companion animal settings', disposition: 'not_personal',
    reason: 'Configuration: the statutory holding periods, how long an annual permit runs, the renewal window, and the POUND. Found by the personal-column rule on `pound_phone`, which is the pound\'s own published telephone number \u2014 printed on a notice and given to an owner whose animal has been seized, and in most NSW councils it is an animal welfare organisation\'s switchboard rather than anybody\'s mobile. There is no customer_id on the table and no link to one, a resident erasure has nothing to do here, and clearing the number would do active harm: it is the number somebody rings to find out whether their dog is alive.' },
  'property.venue': { label: 'Venues and facilities', disposition: 'not_personal',
    reason: 'A hall, a park or a sportsground. `contact_phone` and `contact_email` are the council\'s booking line for it, not a person\'s.' },
  'property.sr_request_type': { label: 'Service-request catalogue', disposition: 'not_personal',
    reason: 'Configuration. `responsible_email` and `actioning_officer_email` are ROLE mailboxes a council routes work to (depot@…, rangers@…), set by an administrator, not a person\'s address collected from them.' },
  'property.sr_workflow_step': { label: 'Service-request workflow steps', disposition: 'not_personal',
    reason: 'Configuration. `officer_email` is the role mailbox a step notifies.' },
  'property.sr_action_group': { label: 'Service-request action groups', disposition: 'not_personal',
    reason: 'Configuration: a team and the mailbox that reaches it.' },
  'property.engagement_project': { label: 'Engagement projects', disposition: 'not_personal',
    reason: 'A consultation project. `project_manager_email` is the responsible OFFICER\'s work address, published on the project page so residents can ask about it — staff contact detail, not resident information.' },
  'property.parking_document_kind': { label: 'Documents accepted as proof for a parking permit', disposition: 'not_personal',
    reason: 'Found by the personal-column rule on `must_name_applicant`, which is a BOOLEAN RULE and not anybody\'s name: it is how a council says "this document only counts if it is in the applicant\'s own name", which is the commonest reason an officer refuses one. The table is thirteen rows of reference data — driver licence, tenancy agreement, utility account, pensioner card — with the council\'s guidance beside each and how recent it has to be. There is no customer_id, no name, no address and no link to any person: it is the LIST of what the council will accept, not anything anybody uploaded. What they actually uploaded is property.parking_evidence and the file behind it, both of which the erasure plan destroys outright, and what the council relied on is property.parking_verification, which the plan sweeps. A resident erasure has nothing to do here, and clearing a row would take a document kind out of the council\'s accepted list.' },
};

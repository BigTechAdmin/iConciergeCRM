import { BadRequestException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { NotificationsService } from '../notifications/notifications.service';
import { EmailService } from '../email/email.service';
import { PermitsService } from '../permits/permits.service';
import { ParkingPermitService } from '../parking/parking-permit.service';

/* =============================================================================
 * NOTHING IN THIS PRODUCT EVER FIRED BEFORE A DATE.
 *
 * ============================== WHAT WAS THERE ===============================
 *
 * Nineteen places compute "due" or "overdue" and almost none of them act. A
 * development application has a statutory clock and an overdue dashboard tile; a
 * service request has a due date, a 48-hour "nearly due" filter and an SLA
 * report; a permit has an expiry date and a count of permits expiring within
 * thirty days; an asset work order, a WHS action, a governance action and a
 * process review each have a due date and an overdue flag. All of it is
 * DISPLAYED, on a screen, to whoever happens to open it.
 *
 * So the product's answer to "tell me before this falls due" was: look at it.
 *
 * Three specific consequences, which is what this service is for:
 *
 *   1. A RATEPAYER IS TOLD NOTHING UNTIL THEY ARE LATE. The instalment due date
 *      exists and the interest run reads it. The first contact the ratepayer has
 *      about that date is a notice that interest has been charged.
 *   2. `PermitsService.expireOverdue` CALLS ITSELF A SCHEDULED SWEEP AND IS NOT
 *      ONE. Its own comment reads "this is an unattended overnight sweep, so it
 *      is also the one place where a notification failure has nobody watching",
 *      and its only caller is a button in PermitsWorkspace. A permit past its
 *      expiry therefore keeps `status='active'` until somebody presses it, while
 *      the register's `isExpired` flag reads correctly off the date: the screen
 *      says expired and the record says current.
 *   3. NOTHING EVER EXPIRES A CONTRACT. `procurement_contract.end_date` is
 *      selected for display and compared to nothing, anywhere. The contracts
 *      register is a public document under GIPA s.27E and it lists contracts as
 *      active years after they ended.
 *
 * ============================ HOW THIS IS BUILT ==============================
 *
 * In the shape of the one thing in this product that already does it properly.
 * `property.community_reminder` (0145, 0194) carries a due date, a LEAD TIME in
 * days, an `auto_send` that defaults to false so an upgrade does not start
 * emailing, and a `last_run_at` that makes it fire once.
 *
 * No new mechanism: a hook on the maintenance tick that already exists, the same
 * way the watchdog, the public-holiday recompute, the EDRMS drop and the
 * community reminders all run. The work is small and bounded (one query per
 * enabled watch, capped) so it is done inline rather than on the job queue.
 *
 * ========================= WHAT STOPS IT SENDING TWICE =======================
 *
 * A row in `property.due_reminder` with a unique index behind it, written in the
 * same transaction as the notice. The tick runs every sixty seconds, so a flag
 * somebody remembers to set would have been sixty reminders an hour. That table
 * is also the thing this product did not have at all: there was no sent_notice,
 * reminder_log, notified_at or last_reminder column anywhere in it.
 *
 * ============================ AND WHAT IS OFF ===============================
 *
 * Every watch ships DISABLED. Installing a release must never start sending mail
 * to residents, which is the rule `community_reminder.auto_send` already follows.
 * The two STATUS sweeps are on, because they send nothing: they make a record
 * agree with a date it already carries.
 * ===========================================================================*/

/** What a reminder is about, and how to find the ones that are coming up. */
interface DueWatch {
  /** Stored in property.due_watch.watch_key. Never renamed: a council's lead
   *  time is keyed on it. */
  key: string;
  label: string;
  /** One sentence on the screen saying what this watches and who hears about it. */
  what: string;
  /** A RESIDENT is told through the notification fan-out, which consults their
   *  preferences and leaves a copy in their app. STAFF are emailed a digest at
   *  the address on the watch row, because staff have no inbox in this product
   *  and inventing one was not this delivery's work. */
  audience: 'resident' | 'staff';
  /** property.due_reminder.entity_code, so the register reads back per record. */
  entityCode: string;
  defaultLeadDays: number;
  /** The heading on the resident's notice. The label above is written for the
   *  council's own screen ("A permit is about to expire"); a resident reads
   *  "Your permit expires soon", which is a different sentence and not one to
   *  derive from the other with a regular expression. Resident watches only. */
  noticeTitle?: string;
  /** The catalogue event key for a resident-facing watch. Seeded in
   *  db/seed/0136, and the literal has to appear here for the wording to be
   *  findable: db/messagingtest.js asserts every catalogue key is in the bundle. */
  eventKey?: string;
  /** Where a person goes to see the thing itself. */
  screen: string;
  /**
   * The records entering the lead window. `$1` is the lead time in days.
   *
   * Must return: id, due_date, customer_id (NULL for staff), reference, detail,
   * amount (NULL where there is none). A row whose due date has passed is NOT
   * returned — a reminder is something that arrives before a date, and what to
   * do after it is the module's own business.
   */
  sql: string;
}

const RESIDENT_WATCHES: DueWatch[] = [
  {
    key: 'permit.expiring',
    label: 'A permit is about to expire',
    what: 'Tells the permit holder before their permit expires, so they can renew it rather than '
      + 'finding out by being asked for it.',
    audience: 'resident', entityCode: 'permit', defaultLeadDays: 21,
    noticeTitle: 'Your permit expires soon',
    eventKey: 'permit.expiring', screen: 'Permits → Register',
    sql: `
      SELECT p.id, p.expiry_date AS due_date, p.applicant_customer_id AS customer_id,
             p.permit_number AS reference,
             COALESCE((SELECT t.name FROM property.permit_type t WHERE t.id = p.permit_type_id), 'Permit') AS detail,
             NULL::numeric AS amount
        FROM property.permit p
       WHERE p.status IN ('active', 'issued')
         AND p.applicant_customer_id IS NOT NULL
         AND p.expiry_date IS NOT NULL
         AND p.expiry_date >= current_date
         AND p.expiry_date <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'animal_registration.expiring',
    label: 'A dog or cat registration is about to expire',
    what: 'Tells the owner before an annual permit or a term registration (WA one, three year or '
      + 'lifetime terms) runs out, by their chosen channel, so the renewal is made before the animal is '
      + 'unregistered. WP13.08.',
    audience: 'resident', entityCode: 'animals', defaultLeadDays: 30,
    noticeTitle: 'Your pet registration expires soon',
    screen: 'Animals → Register',
    sql: `
      SELECT r.id, r.expires_on AS due_date, a.customer_id,
             a.animal_number AS reference,
             (initcap(a.species) || COALESCE(' ' || a.name, '')) AS detail,
             NULL::numeric AS amount
        FROM property.animal_registration r JOIN property.animal a ON a.id = r.animal_id
       WHERE r.status = 'active' AND r.kind IN ('annual_permit', 'term')
         AND a.status = 'active' AND a.customer_id IS NOT NULL
         AND r.expires_on IS NOT NULL
         AND r.expires_on >= current_date
         AND r.expires_on <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'ar.invoice_due',
    label: 'A sundry invoice is about to fall due',
    what: 'Tells the debtor before the invoice is overdue. A reminder before the date costs the '
      + 'council nothing and is the cheapest debt recovery there is.',
    audience: 'resident', entityCode: 'ar_invoice', defaultLeadDays: 7,
    noticeTitle: 'An invoice is due soon',
    eventKey: 'ar.invoice_due', screen: 'Finance → Receivables → Invoices',
    sql: `
      SELECT i.id, i.due_date, d.customer_id, i.invoice_number AS reference,
             COALESCE(NULLIF(TRIM(i.description), ''), 'Invoice') AS detail, i.balance AS amount
        FROM property.ar_invoice i
        JOIN property.ar_debtor d ON d.id = i.debtor_id
       WHERE i.balance > 0.005 AND i.status <> 'cancelled'
         AND d.customer_id IS NOT NULL
         AND i.due_date >= current_date
         AND i.due_date <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'rates.instalment_due',
    label: 'A rates instalment is about to fall due',
    what: 'Tells the ratepayer before an instalment is due. Today the first thing they hear about '
      + 'that date is a notice that interest has been charged.',
    audience: 'resident', entityCode: 'rate_assessment', defaultLeadDays: 10,
    noticeTitle: 'A rates instalment is due soon',
    eventKey: 'rates.instalment_due', screen: 'Rates → Assessments',
    sql: `
      SELECT ai.id, ai.due_date, ra.ratepayer_customer_id AS customer_id,
             ra.assessment_number AS reference,
             ('Instalment ' || ai.seq::text) AS detail, ai.amount
        FROM property.assessment_instalment ai
        JOIN property.rate_assessment ra ON ra.id = ai.assessment_id
       WHERE ra.status = 'active' AND ra.balance > 0.005
         AND ra.ratepayer_customer_id IS NOT NULL
         AND ai.due_date >= current_date
         AND ai.due_date <= (current_date + ($1 || ' days')::interval)::date`,
  },
];

const STAFF_WATCHES: DueWatch[] = [
  {
    key: 'investment.maturing',
    label: 'An investment is due for redemption',
    what: 'A term deposit that matures with nobody ready to redeem or roll it over rolls at the '
      + 'bank\'s rate, not the council\'s, and the money is not where the cash flow forecast expects it. (M07 WP02.22)',
    audience: 'staff', entityCode: 'investment', defaultLeadDays: 14,
    screen: 'Financials → Investments',
    sql: `
      SELECT i.id, i.maturity_date AS due_date, NULL::uuid AS customer_id,
             COALESCE(i.reference, '—') AS reference,
             (i.institution || ', ' || replace(i.instrument_type, '_', ' ') || ' at ' || i.interest_rate || '%') AS detail, i.principal AS amount
        FROM property.investment i
       WHERE i.status = 'active' AND i.maturity_date IS NOT NULL
         AND i.maturity_date >= current_date
         AND i.maturity_date <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'loan_repayment.due',
    label: 'A loan repayment is due',
    what: 'A repayment not raised in accounts payable in time is paid late, and the lender charges for it. (M07 WP02.21)',
    audience: 'staff', entityCode: 'borrowing', defaultLeadDays: 14,
    screen: 'Financials → Borrowings',
    sql: `
      SELECT r.id, r.due_date, NULL::uuid AS customer_id, COALESCE(b.reference, '—') AS reference,
             (b.lender || ', repayment ' || r.seq) AS detail, r.total AS amount
        FROM property.borrowing_repayment r JOIN property.borrowing b ON b.id = r.borrowing_id
       WHERE b.status = 'active' AND NOT r.is_paid AND r.ap_invoice_id IS NULL
         AND r.due_date >= current_date
         AND r.due_date <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'contract.expiring',
    label: 'A contract is about to end',
    what: 'A contract that ends without anybody noticing is either a service that stops or a '
      + 'supplier that keeps invoicing against nothing. Both are found at the audit.',
    audience: 'staff', entityCode: 'procurement_contract', defaultLeadDays: 90,
    screen: 'Procurement → Contracts Register',
    sql: `
      SELECT c.id, c.end_date AS due_date, NULL::uuid AS customer_id,
             COALESCE(c.contract_number, '—') AS reference,
             (c.title || COALESCE(' — ' || c.contractor_name, '')) AS detail, c.value AS amount
        FROM property.procurement_contract c
       WHERE c.status = 'active' AND c.end_date IS NOT NULL
         AND c.end_date >= current_date
         AND c.end_date <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'tender.closing',
    label: 'A tender is about to close',
    what: 'The last working day before a tender closes is when the evaluation panel has to be '
      + 'booked and the late submissions start arriving.',
    audience: 'staff', entityCode: 'procurement_tender', defaultLeadDays: 7,
    screen: 'Procurement → Tenders & Quotes',
    sql: `
      SELECT t.id, t.close_date AS due_date, NULL::uuid AS customer_id,
             COALESCE(t.tender_number, '—') AS reference, t.title AS detail, t.estimated_value AS amount
        FROM property.procurement_tender t
       WHERE t.status IN ('draft', 'invited') AND t.close_date IS NOT NULL
         AND t.close_date >= current_date
         AND t.close_date <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'asset_work_order.due',
    label: 'Asset work is about to fall due',
    what: 'Scheduled maintenance and inspections on the asset register. An inspection missed is '
      + 'how a condition rating stops being evidence.',
    audience: 'staff', entityCode: 'asset', defaultLeadDays: 14,
    screen: 'Assets → Work Orders',
    sql: `
      SELECT w.id, w.due_date, NULL::uuid AS customer_id,
             COALESCE(w.wo_number, '—') AS reference,
             (COALESCE(w.wo_type, 'Work') || ' — ' || LEFT(w.description, 50)) AS detail,
             NULL::numeric AS amount
        FROM property.asset_work_order w
       WHERE w.status NOT IN ('complete', 'cancelled') AND w.due_date IS NOT NULL
         AND w.due_date >= current_date
         AND w.due_date <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'plant_compliance.expiring',
    label: 'A machine\'s registration, inspection, certification or insurance is about to expire',
    what: 'A vehicle driven on an expired registration, or a crane lifting on a lapsed load test, is '
      + 'uninsured and unlawful the day after the date. WP10.23.',
    audience: 'staff', entityCode: 'plant', defaultLeadDays: 30,
    screen: 'Plant → Register → Compliance',
    sql: `
      SELECT k.id, k.expires_on AS due_date, NULL::uuid AS customer_id,
             p.plant_number AS reference, (k.name || COALESCE(' ' || k.reference, '')) AS detail, NULL::numeric AS amount
        FROM property.plant_compliance k JOIN property.plant p ON p.id = k.plant_id
       WHERE k.status = 'current' AND p.status NOT IN ('decommissioned', 'disposed')
         AND k.expires_on >= current_date
         AND k.expires_on <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'plant_service.due',
    label: 'A machine is coming due for a service',
    what: 'A service regime set by days falls due. Regimes set by the odometer or hour meter are on '
      + 'the service due list, which reads the latest meter reading. WP10.19.',
    audience: 'staff', entityCode: 'plant', defaultLeadDays: 14,
    screen: 'Plant → Service Due',
    sql: `
      SELECT r.id, (r.last_service_date + r.interval_days) AS due_date, NULL::uuid AS customer_id,
             p.plant_number AS reference, r.name AS detail, NULL::numeric AS amount
        FROM property.plant_service_regime r JOIN property.plant p ON p.id = r.plant_id
       WHERE r.is_active AND r.interval_days IS NOT NULL AND r.last_service_date IS NOT NULL
         AND p.status NOT IN ('decommissioned', 'disposed')
         AND (r.last_service_date + r.interval_days) >= current_date
         AND (r.last_service_date + r.interval_days) <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'ranger_inspection.due',
    label: 'A ranger inspection is coming due',
    what: 'A licensed premises inspection, a firebreak inspection or a reinspection after a comply by '
      + 'date. WP13.14, WP13.16.',
    audience: 'staff', entityCode: 'ranger_inspection', defaultLeadDays: 7,
    screen: 'Ranger Services → Inspections',
    sql: `
      SELECT i.id, i.scheduled_for AS due_date, NULL::uuid AS customer_id,
             i.inspection_number AS reference, replace(i.kind, '_', ' ') AS detail, NULL::numeric AS amount
        FROM property.ranger_inspection i
       WHERE i.conducted_at IS NULL AND i.scheduled_for IS NOT NULL
         AND i.scheduled_for >= current_date
         AND i.scheduled_for <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'compliance_case.deadline',
    label: 'The deadline in a compliance notice is coming up',
    what: 'The date a person was given to fix an alleged breach. The day after it is when the '
      + 'ranger goes back. WP13.18.',
    audience: 'staff', entityCode: 'compliance_case', defaultLeadDays: 3,
    screen: 'Ranger Services → Cases',
    sql: `
      SELECT k.id, k.comply_by AS due_date, NULL::uuid AS customer_id,
             k.case_number AS reference, replace(k.category, '_', ' ') AS detail, NULL::numeric AS amount
        FROM property.compliance_case k
       WHERE k.status NOT IN ('resolved', 'closed_no_action') AND k.comply_by IS NOT NULL
         AND k.comply_by >= current_date
         AND k.comply_by <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'regulatory_order.comply_by',
    label: 'The period to comply with an order is ending',
    what: 'An order given with a date to comply by (or the extended date), with no compliance '
      + 'recorded yet. WP13.18.',
    audience: 'staff', entityCode: 'regulatory_order', defaultLeadDays: 7,
    screen: 'Orders → Worklist',
    sql: `
      SELECT o.id, COALESCE(o.extended_to, o.comply_by) AS due_date, NULL::uuid AS customer_id,
             o.order_number AS reference, LEFT(COALESCE(o.recipient_name, ''), 60) AS detail, NULL::numeric AS amount
        FROM property.regulatory_order o
       WHERE o.stage = 'given' AND o.compliance IS NULL
         AND COALESCE(o.extended_to, o.comply_by) >= current_date
         AND COALESCE(o.extended_to, o.comply_by) <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'volunteer_credential.expiring',
    label: 'A brigade volunteer\'s clearance, licence or certificate is about to expire',
    what: 'A working with children check, a driver\'s licence or a first aid certificate held by an '
      + 'active brigade member. WP13.21.',
    audience: 'staff', entityCode: 'volunteer', defaultLeadDays: 30,
    screen: 'Ranger Services → Volunteers',
    sql: `
      SELECT k.id, k.expires_on AS due_date, NULL::uuid AS customer_id,
             v.member_number AS reference, k.kind AS detail, NULL::numeric AS amount
        FROM property.volunteer_credential k JOIN property.volunteer v ON v.id = k.volunteer_id
       WHERE v.status = 'active' AND k.expires_on IS NOT NULL
         AND k.expires_on >= current_date
         AND k.expires_on <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'whs_action.due',
    label: 'A work health and safety action is about to fall due',
    what: 'A corrective action raised from an incident. This is the register a regulator asks for '
      + 'by name, and the one where "we did not get to it" is not an answer.',
    audience: 'staff', entityCode: 'whs_incident', defaultLeadDays: 7,
    screen: 'WHS → Incidents',
    sql: `
      SELECT a.id, a.due_on AS due_date, NULL::uuid AS customer_id,
             LEFT(a.title, 60) AS reference,
             COALESCE(NULLIF(TRIM(a.assigned_to), ''), 'Unassigned') AS detail, NULL::numeric AS amount
        FROM property.whs_action a
       WHERE a.status = 'open' AND a.due_on IS NOT NULL
         AND a.due_on >= current_date
         AND a.due_on <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'gov_action.due',
    label: 'An action from a Council resolution is about to fall due',
    what: 'What the Council resolved and gave somebody to do. The report back to Council is the '
      + 'deadline this one is really about.',
    audience: 'staff', entityCode: 'gov_report', defaultLeadDays: 14,
    screen: 'Governance → Actions',
    sql: `
      SELECT a.id, a.due_date, NULL::uuid AS customer_id,
             COALESCE(a.reference, LEFT(a.title, 60)) AS reference,
             COALESCE((SELECT e.first_name || ' ' || e.last_name FROM property.employee e WHERE e.id = a.assigned_employee_id), 'Unassigned') AS detail,
             NULL::numeric AS amount
        FROM property.gov_action a
       WHERE a.status IN ('open', 'in_progress') AND a.due_date IS NOT NULL
         AND a.due_date >= current_date
         AND a.due_date <= (current_date + ($1 || ' days')::interval)::date`,
  },
  /* ---- THE THREE CONTRACT DATES A COUNCIL IS HELD TO --------------------
     `contract.expiring` above watches the end date, which is the obvious one.
     These three are the ones that cost money quietly.

     A MILESTONE OR NOTIFICATION DATE is the dangerous one, because a services
     contract that requires sixty days written notice either way EXTENDS ITSELF
     by another term if nobody writes, and the council then cannot go to market.

     A RETENTION OR GUARANTEE RELEASE is the council holding somebody else's
     money. A bank guarantee nobody returned ties up the contractor's facility
     for years, and it is the council's to give back.

     A COMPLIANCE DOCUMENT is the one that stops work: an expired public
     liability certificate means a contractor who may not be on site, and the
     council finds out when there is an incident. */
  {
    key: 'contract_milestone.due',
    label: 'A contract milestone or notice date is about to fall due',
    what: 'A payment milestone, a review, a deliverable, or a date by which the council has to '
      + 'write to the contractor. The last of those is the expensive one: a term that requires '
      + 'notice either way renews itself if nobody writes.',
    audience: 'staff', entityCode: 'procurement_contract', defaultLeadDays: 21,
    screen: 'Contracts → the contract → Milestones',
    sql: `
      SELECT m.id, m.due_date, NULL::uuid AS customer_id,
             COALESCE(c.contract_number, '—') AS reference,
             (initcap(replace(m.kind, '_', ' ')) || ': ' || m.name
               || COALESCE(' — ' || c.title, '')) AS detail,
             m.value AS amount
        FROM property.contract_milestone m
        JOIN property.procurement_contract c ON c.id = m.contract_id
       WHERE m.state = 'pending' AND m.due_date IS NOT NULL
         AND c.closed_at IS NULL
         AND m.due_date >= current_date
         AND m.due_date <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'contract_security.release',
    label: 'A retention or guarantee is due for release',
    what: 'Money or a bank guarantee the council is holding and has to give back. This is the '
      + 'obligation most often missed, because nothing goes wrong when it is missed except to '
      + 'the contractor whose facility is tied up.',
    audience: 'staff', entityCode: 'procurement_contract', defaultLeadDays: 30,
    screen: 'Contracts → the contract → Securities held',
    sql: `
      SELECT s.id, s.release_due AS due_date, NULL::uuid AS customer_id,
             COALESCE(c.contract_number, '—') AS reference,
             (initcap(replace(s.kind, '_', ' ')) || COALESCE(' ' || s.reference, '')
               || COALESCE(' — ' || c.title, '')) AS detail,
             s.amount
        FROM property.contract_security s
        JOIN property.procurement_contract c ON c.id = s.contract_id
       WHERE s.released_at IS NULL AND s.release_due IS NOT NULL
         AND s.release_due >= current_date
         AND s.release_due <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'contractor_compliance.expiring',
    label: 'A contractor\'s insurance or licence is about to expire',
    what: 'A certificate of currency, a workers compensation policy or a SafeWork licence. An '
      + 'expired one is a contractor who may not be on site, and the council usually finds out '
      + 'when there is an incident rather than when the policy lapsed.',
    audience: 'staff', entityCode: 'ap_creditor', defaultLeadDays: 30,
    screen: 'Contracts → Contractor Compliance',
    sql: `
      SELECT d.id, d.expiry_date AS due_date, NULL::uuid AS customer_id,
             COALESCE(cr.creditor_number, '—') AS reference,
             (cr.name || ' — ' || d.name) AS detail, d.cover_amount AS amount
        FROM property.contractor_compliance_doc d
        JOIN property.ap_creditor cr ON cr.id = d.creditor_id
       WHERE d.superseded_by IS NULL AND d.expiry_date IS NOT NULL
         AND cr.is_active
         AND d.expiry_date >= current_date
         AND d.expiry_date <= (current_date + ($1 || ' days')::interval)::date`,
  },

  /* ---- THE THREE REGISTERS -----------------------------------------------
     Four dates, and each one costs the council something different when it
     passes unnoticed.

     A RIGHT OF BURIAL that expires is a plot the council may resell and a
     family who believed they held it. The notice is the council's chance to
     offer a renewal before that happens.

     A LEASE'S NOTICE DATE is the dangerous one, and it is the same shape as the
     contract notice date above: a lease requiring written notice either way
     EXTENDS ITSELF by another term when nobody writes, and the council then
     cannot go to market or recover the premises.

     AN OPTION DATE belongs to the lessee, not the council, and the council has
     to be ready for it rather than surprised by it.

     A LEGAL DOCUMENT'S ACTION DATE is the date somebody has to do something
     about a deed, which is not the same as the date it expires. Both are
     watched; this watch is the one with a person's homework on it. */
  {
    key: 'cemetery_right.expiring',
    label: 'A right of burial is about to expire',
    what: 'A renewable interment right reaching the end of its term. If it lapses unnoticed the '
      + 'plot can be offered to somebody else while a family still believes they hold it, so the '
      + 'notice is the council\'s chance to offer a renewal first.',
    audience: 'staff', entityCode: 'cemetery_right', defaultLeadDays: 90,
    screen: 'Registers \u2192 Cemetery \u2192 Rights of burial',
    sql: `
      SELECT r.id, r.expires_on AS due_date, r.holder_customer_id AS customer_id,
             r.reference,
             (r.holder_name || ', ' || concat_ws(' ', cm.code, s.code,
                NULLIF(p.row_ref, ''), p.plot_number)) AS detail,
             r.fee_amount AS amount
        FROM property.cemetery_right r
        JOIN property.cemetery_plot p ON p.id = r.plot_id
        JOIN property.cemetery cm ON cm.id = p.cemetery_id
        LEFT JOIN property.cemetery_section s ON s.id = p.section_id
       WHERE r.state = 'current' AND r.expires_on IS NOT NULL
         AND r.expires_on >= current_date
         AND r.expires_on <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'lease.notice_due',
    label: 'A lease needs notice given, or is about to end',
    what: 'The date by which the council has to write to a lessee, computed from the lease\'s end '
      + 'date and its notice period. A lease requiring notice either way renews itself for another '
      + 'term if nobody writes, and the council then cannot go to market or recover the premises.',
    audience: 'staff', entityCode: 'lease_agreement', defaultLeadDays: 180,
    screen: 'Registers \u2192 Leases and licences \u2192 the lease',
    sql: `
      SELECT l.id, COALESCE(l.notice_due_date, l.end_date) AS due_date,
             l.lessee_customer_id AS customer_id, l.reference,
             (l.lessee_name || ', ' || l.premises
               || CASE WHEN l.notice_due_date IS NOT NULL
                       THEN ' (notice due, lease ends ' || l.end_date || ')'
                       ELSE ' (lease ends)' END) AS detail,
             NULL::numeric AS amount
        FROM property.lease_agreement l
       WHERE l.state IN ('current','holdover')
         AND COALESCE(l.notice_due_date, l.end_date) IS NOT NULL
         AND COALESCE(l.notice_due_date, l.end_date) >= current_date
         AND COALESCE(l.notice_due_date, l.end_date)
             <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'lease_obligation.due',
    label: 'A lease obligation is about to fall due',
    what: 'An insurance certificate, an inspection, an annual report or a licence renewal that a '
      + 'lessee or the council has to produce. The insurance one is why this watch exists: a '
      + 'tenant who produced a certificate once and never again is uninsured and nobody noticed.',
    audience: 'staff', entityCode: 'lease_agreement', defaultLeadDays: 30,
    screen: 'Registers \u2192 Leases and licences \u2192 the lease \u2192 Obligations',
    sql: `
      SELECT o.id,
             LEAST(COALESCE(o.due_date, 'infinity'::date),
                   COALESCE(o.evidence_expiry, 'infinity'::date)) AS due_date,
             l.lessee_customer_id AS customer_id, l.reference,
             (l.lessee_name || ', ' || o.name || ' (' || o.responsible || ')') AS detail,
             NULL::numeric AS amount
        FROM property.lease_obligation o
        JOIN property.lease_agreement l ON l.id = o.lease_id
       WHERE o.satisfied_at IS NULL AND l.state IN ('current','holdover')
         AND (o.due_date IS NOT NULL OR o.evidence_expiry IS NOT NULL)
         AND LEAST(COALESCE(o.due_date, 'infinity'::date),
                   COALESCE(o.evidence_expiry, 'infinity'::date)) >= current_date
         AND LEAST(COALESCE(o.due_date, 'infinity'::date),
                   COALESCE(o.evidence_expiry, 'infinity'::date))
             <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'legal_document.action',
    label: 'A legal document has an action or an expiry coming up',
    what: 'A date somebody has to do something about a deed or an agreement: exercise an option, '
      + 'review it, give notice, or the date it stops operating. The action date and the expiry '
      + 'date are different questions and this watch covers whichever of them comes first.',
    audience: 'staff', entityCode: 'legal_document', defaultLeadDays: 30,
    screen: 'Registers \u2192 Legal documents',
    sql: `
      SELECT d.id,
             LEAST(COALESCE(d.action_date, 'infinity'::date),
                   COALESCE(d.expiry_date, 'infinity'::date)) AS due_date,
             d.party_customer_id AS customer_id, d.reference,
             (d.title || COALESCE(', ' || d.action_detail, ', expiry')) AS detail,
             NULL::numeric AS amount
        FROM property.legal_document d
       WHERE d.state = 'current'
         AND (d.action_date IS NOT NULL OR d.expiry_date IS NOT NULL)
         AND LEAST(COALESCE(d.action_date, 'infinity'::date),
                   COALESCE(d.expiry_date, 'infinity'::date)) >= current_date
         AND LEAST(COALESCE(d.action_date, 'infinity'::date),
                   COALESCE(d.expiry_date, 'infinity'::date))
             <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'award_increase.due',
    label: 'An award pay increase is coming due and its rates are not approved',
    what: 'An increase the award sets (from the award register, loaded from BTC\'s award pack) whose '
      + 'schedule of pay rates has not been approved by a second officer. Paying late means back pay. WF-B1.',
    audience: 'staff', entityCode: 'award', defaultLeadDays: 60,
    screen: 'Payroll → Award Engine → Is our award current?',
    sql: `
      SELECT i.id, COALESCE(i.schedule_date, i.applies_from) AS due_date, NULL::uuid AS customer_id,
             i.award AS reference, (trim(to_char(i.percent, 'FM990.99')) || '% increase') AS detail, NULL::numeric AS amount
        FROM property.award_increase i LEFT JOIN property.pay_rate_schedule s ON s.effective_from = i.schedule_date
       WHERE i.included_reason IS NULL AND COALESCE(s.status, 'none') NOT IN ('approved', 'applied')
         AND COALESCE(i.schedule_date, i.applies_from) >= current_date
         AND COALESCE(i.schedule_date, i.applies_from) <= (current_date + ($1 || ' days')::interval)::date`,
  },
  {
    key: 'award.expiring',
    label: 'The award is reaching its nominal expiry with no new award loaded',
    what: 'The award in force reaches the end of its term and no award replacing it is on the register. '
      + 'It keeps applying until it is replaced; this is the prompt to look for the new one. WF-B1.',
    audience: 'staff', entityCode: 'award', defaultLeadDays: 120,
    screen: 'Payroll → Award Engine → Is our award current?',
    sql: `
      SELECT r.id, r.nominal_expiry AS due_date, NULL::uuid AS customer_id, r.award AS reference,
             'Nominal expiry' AS detail, NULL::numeric AS amount
        FROM property.award_register r
       WHERE r.nominal_expiry IS NOT NULL AND r.operative_from <= current_date
         AND NOT EXISTS (SELECT 1 FROM property.award_register n WHERE n.family = r.family AND n.operative_from > r.operative_from)
         AND r.nominal_expiry >= current_date
         AND r.nominal_expiry <= (current_date + ($1 || ' days')::interval)::date`,
  },
];

/** Every watch, in the order a council reads them. */
export const WATCHES: DueWatch[] = [...RESIDENT_WATCHES, ...STAFF_WATCHES];

const BY_KEY = new Map(WATCHES.map((w) => [w.key, w]));

/** At most this many reminders from one watch in one tick. */
const PER_WATCH_CAP = 200;

@Injectable()
export class DueRemindersService implements OnApplicationBootstrap {
  private readonly log = new Logger(DueRemindersService.name);

  /** Distinct constant so this lock can never collide with another feature's.
   *  Checked against the three in use (728_411_901 maintenance, 902 watchdog,
   *  942 holidays and community events, which collide with each other). */
  private static readonly LOCK_KEY = 728_411_903;

  /** council -> the YYYY-MM-DD this process has already swept. The tick is every
   *  sixty seconds and a day's reminders are a day's reminders, so the queries
   *  run once a day per council rather than 1,440 times — the same shape
   *  PublicHolidaysService needed for the same reason. Bounded by the tenancy. */
  private readonly sweptToday = new Map<string, string>();

  constructor(
    private readonly tenant: TenantService,
    private readonly maintenance: MaintenanceService,
    private readonly notifications: NotificationsService,
    private readonly email: EmailService,
    private readonly permits: PermitsService,
    private readonly parkingPermits: ParkingPermitService,
  ) {}

  onApplicationBootstrap(): void {
    if (String(process.env.DUE_REMINDERS ?? 'true').toLowerCase() === 'false') {
      this.log.log('Due-date reminders disabled (DUE_REMINDERS=false).');
      return;
    }
    this.maintenance.onCouncilTick('reminders.due', async (council) => { await this.runFor(council); });
  }

  /* =========================================================================
   * THE REGISTRY, AS ROWS
   * ===================================================================== */

  /**
   * Make sure every watch in code has a row, disabled, with its default lead.
   *
   * THROUGH withUser WITH A NULL USER, and that is the accurate statement rather
   * than a way round db/attributiontest.js, which is what caught this. The table
   * is audited, because a council's decision to start sending residents mail is
   * a change an auditor asks about. This write is not that decision: it is the
   * registry in code appearing as rows, run on a maintenance tick where there is
   * no person at all, with every row disabled. `withUser(council, null)` records
   * it as the server acting on its own behalf, which is true; `tenant.query`
   * would have recorded the same blank while claiming nothing, and stamping
   * whoever happened to open the screen on it would have asserted something that
   * did not happen.
   *
   * `user` is passed only from `save`, where a person really is deciding and the
   * UPDATE beside it carries their name.
   */
  private async syncWatches(council: string, user: string | null = null): Promise<void> {
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `INSERT INTO property.due_watch (watch_key, is_enabled, lead_days)
         SELECT k, false, l FROM unnest($1::text[], $2::int[]) AS t(k, l)
         ON CONFLICT (watch_key) DO NOTHING`,
        [WATCHES.map((w) => w.key), WATCHES.map((w) => w.defaultLeadDays)]);
    });
  }

  /** The watches and the council's settings for them, for the screen. */
  async list(council: string) {
    await this.syncWatches(council);
    const rows = await this.tenant.query<any>(council,
      `SELECT watch_key, is_enabled, lead_days, second_lead_days, notify_email, notes, updated_at
         FROM property.due_watch`);
    const byKey = new Map(rows.map((r) => [r.watch_key, r]));
    const known = WATCHES.map((w) => {
      const r: any = byKey.get(w.key) || {};
      return {
        key: w.key, label: w.label, what: w.what, audience: w.audience, screen: w.screen,
        isEnabled: r.is_enabled === true,
        leadDays: r.lead_days ?? w.defaultLeadDays,
        secondLeadDays: r.second_lead_days ?? null,
        notifyEmail: r.notify_email ?? null,
        notes: r.notes ?? null,
        defaultLeadDays: w.defaultLeadDays,
        needsEmail: w.audience === 'staff',
      };
    });
    /* A ROW WHOSE WATCH NO LONGER EXISTS IN CODE IS NAMED, NOT HIDDEN. It holds a
       council's lead time and the fact that they turned something on; a screen
       that silently drops it is a screen that loses a decision. */
    const unknown = rows.filter((r) => !BY_KEY.has(r.watch_key))
      .map((r) => ({ key: r.watch_key, isEnabled: r.is_enabled === true, leadDays: r.lead_days }));
    return { watches: known, unknown };
  }

  async save(council: string, user: string | null, dto: {
    key: string; isEnabled?: boolean; leadDays?: number; secondLeadDays?: number | null;
    notifyEmail?: string | null; notes?: string | null;
  }) {
    const w = BY_KEY.get(String(dto?.key || ''));
    if (!w) throw new BadRequestException(`There is no reminder called "${dto?.key}".`);
    const lead = Math.max(0, Math.min(365, Number(dto.leadDays ?? w.defaultLeadDays)));
    const second = dto.secondLeadDays == null || dto.secondLeadDays === ('' as any)
      ? null : Math.max(0, Math.min(lead - 1, Number(dto.secondLeadDays)));
    const email = (dto.notifyEmail ?? '').trim() || null;
    /* A STAFF WATCH WITH NOWHERE TO SEND IS REFUSED RATHER THAN SWITCHED ON. The
       alternative is a council ticking a box, believing they will be told about
       expiring contracts, and nothing arriving — which is worse than the gap it
       was meant to close, because it looks closed. */
    if (dto.isEnabled && w.audience === 'staff' && !email) {
      /* A BadRequest and not a 500: the sentence IS the point. A plain Error
         reaches the officer as "something went wrong", and what they need to be
         told is which box to fill in. */
      throw new BadRequestException(`"${w.label}" is sent to the council rather than to a resident, `
        + 'so it needs an email address to send it to. Add one and switch it on again.');
    }
    await this.syncWatches(council, user);
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.due_watch
            SET is_enabled=$2, lead_days=$3, second_lead_days=$4, notify_email=$5, notes=$6, updated_by=$7
          WHERE watch_key=$1`,
        [w.key, dto.isEnabled === true, lead, second, email, (dto.notes ?? '').trim() || null, user]);
    });
    return this.list(council);
  }

  /** What has been sent, most recent first — the register for the screen. */
  async sent(council: string, opts: { watchKey?: string; limit?: number } = {}) {
    const limit = Math.max(1, Math.min(500, Number(opts.limit ?? 200)));
    const params: any[] = [limit];
    let where = '';
    if (opts.watchKey) { params.push(opts.watchKey); where = `WHERE r.watch_key = $${params.length}`; }
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.watch_key AS "watchKey", r.entity_code AS "entityCode", r.record_id AS "recordId",
              r.due_date AS "dueDate", r.lead_days AS "leadDays", r.channel, r.sent_at AS "sentAt",
              c.full_name AS "customerName", c.customer_number AS "customerNumber"
         FROM property.due_reminder r
         LEFT JOIN property.customer c ON c.id = r.customer_id
         ${where}
        ORDER BY r.sent_at DESC
        LIMIT $1`, params);
    return rows.map((r) => ({ ...r, label: BY_KEY.get(r.watchKey)?.label ?? r.watchKey }));
  }

  /**
   * What is coming up, whether or not the watch is on — so a council can see
   * what switching one on would have told people about.
   */
  async upcoming(council: string, watchKey: string, leadDays?: number) {
    const w = BY_KEY.get(String(watchKey || ''));
    if (!w) throw new BadRequestException(`There is no reminder called "${watchKey}".`);
    const [cfg] = await this.tenant.query<any>(council,
      `SELECT lead_days FROM property.due_watch WHERE watch_key=$1`, [w.key]);
    const lead = Math.max(0, Math.min(365, Number(leadDays ?? cfg?.lead_days ?? w.defaultLeadDays)));
    const rows = await this.tenant.query<any>(council, `${w.sql} ORDER BY due_date LIMIT 200`, [lead]);
    const already = new Set((await this.tenant.query<any>(council,
      `SELECT record_id || ':' || due_date::text AS k FROM property.due_reminder
        WHERE watch_key=$1 AND lead_days=$2`, [w.key, lead])).map((r) => r.k));
    return {
      key: w.key, label: w.label, leadDays: lead,
      rows: rows.map((r) => ({
        recordId: r.id, dueDate: r.due_date, reference: r.reference, detail: r.detail,
        amount: r.amount == null ? null : Number(r.amount),
        alreadyTold: already.has(`${r.id}:${String(r.due_date).slice(0, 10)}`),
      })),
    };
  }

  /* =========================================================================
   * THE SWEEP
   * ===================================================================== */

  /**
   * One pass for one council: the status corrections first, then every enabled
   * watch at each of its lead times.
   *
   * ONCE A DAY, not once a tick. A day's reminders are a day's reminders, and the
   * queries are joins over the whole permit, invoice and instalment registers.
   * `sweptToday` is in memory per process, and the advisory lock plus the unique
   * index are what make that safe across several of them: a second instance that
   * sweeps the same day sends nothing, because every row it would send is already
   * in property.due_reminder.
   */
  async runFor(council: string, opts: { force?: boolean } = {}): Promise<{ sent: number; corrected: number }> {
    const today = new Date().toISOString().slice(0, 10);
    if (!opts.force && this.sweptToday.get(council) === today) return { sent: 0, corrected: 0 };

    const got = await this.tenant.query<{ ok: boolean }>(council,
      `SELECT pg_try_advisory_lock($1) AS ok`, [DueRemindersService.LOCK_KEY]);
    if (!got[0]?.ok) return { sent: 0, corrected: 0 };
    try {
      this.sweptToday.set(council, today);
      const corrected = await this.correctStatuses(council);
      await this.syncWatches(council);
      const enabled = await this.tenant.query<any>(council,
        `SELECT watch_key, lead_days, second_lead_days, notify_email FROM property.due_watch WHERE is_enabled`);
      let sent = 0;
      for (const row of enabled) {
        const w = BY_KEY.get(row.watch_key);
        if (!w) continue;
        for (const lead of [Number(row.lead_days), row.second_lead_days == null ? null : Number(row.second_lead_days)]) {
          if (lead == null || !Number.isFinite(lead)) continue;
          try { sent += await this.runWatch(council, w, lead, row.notify_email); }
          catch (e: any) { this.log.warn(`Reminder ${w.key} (${lead} days) did not run: ${e?.message || e}`); }
        }
      }
      return { sent, corrected };
    } finally {
      await this.tenant.query(council, `SELECT pg_advisory_unlock($1)`, [DueRemindersService.LOCK_KEY]).catch(() => {});
    }
  }

  /** One watch at one lead time. */
  private async runWatch(council: string, w: DueWatch, leadDays: number, notifyEmail: string | null): Promise<number> {
    const rows = await this.tenant.query<any>(council,
      `${w.sql} ORDER BY due_date LIMIT ${PER_WATCH_CAP + 1}`, [leadDays]);
    if (!rows.length) return 0;
    /* ALREADY-TOLD IS READ IN ONE QUERY, not asked per row: a council with four
       thousand instalments falling due in the same week would otherwise be four
       thousand round trips on a background tick. The unique index is still what
       enforces it; this is only to avoid doing the work. */
    const told = new Set((await this.tenant.query<any>(council,
      `SELECT record_id::text || ':' || due_date::text AS k FROM property.due_reminder
        WHERE watch_key=$1 AND lead_days=$2`, [w.key, leadDays])).map((r) => r.k));
    const due = rows.filter((r) => !told.has(`${r.id}:${String(r.due_date).slice(0, 10)}`)).slice(0, PER_WATCH_CAP);
    if (!due.length) return 0;

    if (w.audience === 'staff') return this.tellStaff(council, w, leadDays, notifyEmail, due);

    let sent = 0;
    for (const r of due) {
      /* THE CLAIM IS WRITTEN FIRST, and this is the one ordering decision in the
         file. The alternative — notify, then record — loses the record if the
         process dies in between and sends the same ratepayer the same reminder on
         the next tick. This way a crash costs at most one reminder nobody got,
         which is the same trade the watchdog's cool-down makes and for the same
         reason (ops/watchdog.service.ts: "if the process dies mid-send we lose
         one alert; the alternative ordering loses the cool-down and sends
         forever"). A conflict on the unique index means another instance got
         there first, and this one simply moves on. */
      const claimed = await this.tenant.query<any>(council,
        `INSERT INTO property.due_reminder (watch_key, entity_code, record_id, due_date, lead_days, customer_id, channel)
         VALUES ($1,$2,$3,$4,$5,$6,'notification')
         ON CONFLICT (watch_key, record_id, due_date, lead_days) DO NOTHING
         RETURNING id`,
        [w.key, w.entityCode, r.id, r.due_date, leadDays, r.customer_id]);
      if (!claimed.length) continue;

      const when = this.longDate(r.due_date);
      const money = r.amount == null ? null
        : `$${Number(r.amount).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const ok = await this.notifications.notifyCustomer(council, {
        customerId: r.customer_id,
        categoryCode: 'service_updates',
        title: `${w.noticeTitle ?? w.label} — ${r.reference}`,
        body: this.residentBody(w, r.reference, r.detail, when, money, leadDays),
        moduleCode: w.entityCode,
        sourceRecordId: r.id,
        eventKey: w.eventKey,
        merge: {
          reference: String(r.reference ?? ''), detail: String(r.detail ?? ''),
          dueDate: when, amount: money ?? '', daysAhead: String(leadDays),
        },
      });
      if (ok?.sent) sent++;
      /* A notice the resident has switched off is still RECORDED as dealt with,
         deliberately: the council asked, the resident's preference answered, and
         asking again tomorrow would be the same question. notifyCustomer has
         already decided the one case where a preference does not apply
         (ALWAYS_DELIVERED, which is the demands for money). */
    }
    return sent;
  }

  /** The sentence a resident reads. Plain, dated, and says what to do. */
  private residentBody(w: DueWatch, reference: any, detail: any, when: string, money: string | null, leadDays: number): string {
    const ref = String(reference ?? '');
    const what = String(detail ?? '').trim();
    if (w.key === 'permit.expiring') {
      return `Your ${what || 'permit'} ${ref} expires on ${when}. If you still need it, contact the council to renew it `
        + 'before that date.';
    }
    if (w.key === 'ar.invoice_due') {
      return `Invoice ${ref}${what && what !== 'Invoice' ? ` (${what})` : ''} is due on ${when}`
        + `${money ? `, and ${money} is outstanding` : ''}. This is a reminder only — if you have already paid, `
        + 'thank you and you can ignore it.';
    }
    if (w.key === 'rates.instalment_due') {
      return `${what || 'An instalment'} on assessment ${ref} is due on ${when}`
        + `${money ? `, and the amount is ${money}` : ''}. Paying by the due date avoids interest.`;
    }
    return `${ref}${what ? ` — ${what}` : ''} falls due on ${when}, which is ${leadDays} day${leadDays === 1 ? '' : 's'} away.`;
  }

  /**
   * A staff-facing watch: one email listing everything in the window.
   *
   * ONE EMAIL PER WATCH PER DAY, not one per record. Fifty expiring work orders
   * is a list somebody reads; fifty emails is a filter rule somebody writes, and
   * then the reminder has been switched off without anybody deciding to.
   */
  private async tellStaff(council: string, w: DueWatch, leadDays: number, notifyEmail: string | null, due: any[]): Promise<number> {
    if (!notifyEmail) return 0;
    const [{ name: councilName } = { name: 'Council' }] = await this.tenant.query<any>(council,
      `SELECT name FROM platform.council LIMIT 1`);
    const rowsHtml = due.map((r) => {
      const money = r.amount == null ? ''
        : `$${Number(r.amount).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      return `<tr><td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(String(r.reference ?? ''))}</td>`
        + `<td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(String(r.detail ?? ''))}</td>`
        + `<td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(this.longDate(r.due_date))}</td>`
        + `<td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">${esc(money)}</td></tr>`;
    }).join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(w.label)}</title></head><body>`
      + `<p>${esc(w.label)} — ${due.length} item${due.length === 1 ? '' : 's'} within ${leadDays} day${leadDays === 1 ? '' : 's'}.</p>`
      + `<table style="border-collapse:collapse;font:13px Arial,sans-serif">`
      + `<thead><tr><th style="text-align:left;padding:6px 10px">Reference</th><th style="text-align:left;padding:6px 10px">What</th>`
      + `<th style="text-align:left;padding:6px 10px">Due</th><th style="text-align:right;padding:6px 10px">Value</th></tr></thead>`
      + `<tbody>${rowsHtml}</tbody></table>`
      + `<p>Open ${esc(w.screen)} in ${esc(councilName)} to deal with these.</p></body></html>`;

    /* The claim rows go in BEFORE the send, all of them, for the reason given on
       the resident path. One row per record, so tomorrow's digest carries only
       what is new, which is what makes a daily email readable. */
    const claimed: any[] = [];
    for (const r of due) {
      const ins = await this.tenant.query<any>(council,
        `INSERT INTO property.due_reminder (watch_key, entity_code, record_id, due_date, lead_days, channel)
         VALUES ($1,$2,$3,$4,$5,'email')
         ON CONFLICT (watch_key, record_id, due_date, lead_days) DO NOTHING RETURNING id`,
        [w.key, w.entityCode, r.id, r.due_date, leadDays]);
      if (ins.length) claimed.push(r);
    }
    if (!claimed.length) return 0;
    await this.email.sendQueued(council, {
      to: notifyEmail,
      subject: `${w.label} — ${claimed.length} within ${leadDays} day${leadDays === 1 ? '' : 's'}`,
      html,
    }, {
      commsBody: `${w.label}: ${claimed.length} item(s) within ${leadDays} days.`,
      // At most one digest per watch per lead time per day, however often the
      // sweep runs — including after a restart that cleared sweptToday.
      dedupeKey: `due:${w.key}:${leadDays}:${new Date().toISOString().slice(0, 10)}`,
    });
    return claimed.length;
  }

  /* =========================================================================
   * THE TWO STATUS CORRECTIONS, which send nothing and are therefore always on.
   * ===================================================================== */
  private async correctStatuses(council: string): Promise<number> {
    let n = 0;
    /* WF-B1: AN APPROVED SCHEDULE OF PAY RATES WHOSE DATE HAS COME becomes the
       rates in force. The pay engine already pays each period at the rates for
       its date; this keeps every other screen reading today's rates right. */
    try {
      n += await this.tenant.withUser(council, null, async (c) => {
        const due = (await c.query(`SELECT effective_from::text AS d FROM property.pay_rate_schedule WHERE status='approved' AND effective_from <= current_date ORDER BY effective_from`)).rows;
        for (const r of due) {
          await c.query(`INSERT INTO property.pay_rate (award, grade, step, hourly_rate) SELECT award, grade, step, hourly_rate FROM property.pay_rate_dated WHERE effective_from=$1
                         ON CONFLICT (award, grade, step) DO UPDATE SET hourly_rate = EXCLUDED.hourly_rate`, [r.d]);
          await c.query(`UPDATE property.pay_rate_schedule SET status='applied', applied_at=now() WHERE effective_from=$1`, [r.d]);
        }
        return due.length;
      });
    } catch (e: any) { this.log.warn(`Pay rate schedules did not apply: ${e?.message || e}`); }
    /* THE PERMIT SWEEP THAT ALWAYS DESCRIBED ITSELF AS SCHEDULED. Delegated to
       PermitsService rather than reimplemented, because expiring a permit also
       tells the holder, and a second copy of that would drift. */
    try {
      const r = await this.permits.expireOverdue(council, null);
      n += Number(r?.expired || 0);
    } catch (e: any) { this.log.warn(`Permit expiry sweep did not run: ${e?.message || e}`); }

    /* THE PARKING RENEWAL NOTICE, a month out. Not a status correction, but it
       belongs in the same nightly pass for the same reason the permit sweep
       does: it is the one place that already runs unattended over every
       council, and a notice that needed configuring is a notice most councils
       would never switch on. It records that it sent, so this is idempotent. */
    try {
      const r = await this.parkingPermits.sendExpiryNotices(council, null, { days: 30 });
      n += Number(r?.sent || 0);
    } catch (e: any) { this.log.warn(`Parking expiry notices did not run: ${e?.message || e}`); }

    /* AND THE ONE NOTHING HAS EVER DONE. A contract whose end date has passed is
       not an active contract, and the contracts register is published under GIPA
       s.27E. There is nobody to tell — the supplier knows when their contract
       ended — so this is a single statement and not a notification. */
    try {
      const r = await this.tenant.withUser(council, null, async (c) => c.query(
        `UPDATE property.procurement_contract
            SET status='expired'
          WHERE status='active' AND end_date IS NOT NULL AND end_date < current_date`));
      n += Number((r as any)?.rowCount || 0);
    } catch (e: any) { this.log.warn(`Contract expiry sweep did not run: ${e?.message || e}`); }
    return n;
  }

  /** "31 August 2026" — what a council writes on a notice. */
  private longDate(d: any): string {
    const dt = d instanceof Date ? d : new Date(String(d));
    if (Number.isNaN(dt.getTime())) return String(d ?? '');
    return dt.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
}

const esc = (v: string) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

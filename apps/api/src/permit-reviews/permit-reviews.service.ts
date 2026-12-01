import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';
import { PermitsService } from '../permits/permits.service';
import { TrustService } from '../hub/trust.service';

/* =============================================================================
 * REVIEWS OF DETERMINATION AND BOND REFUND CLAIMS (build 21a).
 *
 * Two things a resident used to do on paper and can now do in the app.
 *
 * A REVIEW OF DETERMINATION. Someone whose approval was refused, or who
 * disagrees with its conditions, asks for it to be looked at again, within the
 * council's review period. A different officer decides it: upheld (the
 * decision stands), varied (conditions changed, with what changed recorded),
 * or overturned (a refused application goes back for assessment). A review is
 * open once per approval at a time. Whether a review fee applies, and the
 * review period, are the council's to set and confirm.
 *
 * A BOND REFUND CLAIM. A resident sees the bonds and deposits the council holds
 * for them (the Trust Register) and claims one back once the works are done.
 * An officer may inspect, then raises the refund through the Trust Register's
 * own refund flow (creditor, bank details confirmed by call back, a second
 * person approving). The app never asks for bank details: a bank account typed
 * into a form is how refunds are redirected by fraud, so the council calls the
 * resident on the number it already holds to confirm it.
 *
 * A resident sees only their own approvals, reviews, bonds and claims.
 * ===========================================================================*/

const trim = (v: any, max = 2000): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asYmd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? ymd(v) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const daysBetween = (a: string, b: string) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000);
const CONDITION_STATUSES = ['approved', 'issued', 'active'];

@Injectable()
export class PermitReviewsService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService, private readonly permits: PermitsService, private readonly trust: TrustService) {}

  // ---- rules ------------------------------------------------------------------
  async rules(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT code, label, amount, confirmed_at AS "confirmedAt" FROM property.permit_review_rule ORDER BY code`);
    return rows.map((r) => ({ ...r, amount: r.amount == null ? null : Number(r.amount), confirmed: !!r.confirmedAt }));
  }
  async saveRule(council: string, user: string | null, code: string, dto: any) {
    const amount = dto?.amount === '' || dto?.amount == null ? null : Number(dto.amount);
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) throw new BadRequestException('The amount is 0 or more.');
    if (code === 'review_days' && amount != null && (!Number.isInteger(amount) || amount < 1)) throw new BadRequestException('The review period is a whole number of days, 1 or more.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.permit_review_rule SET amount=$2,
              confirmed_at = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_at END,
              confirmed_by = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_by END, updated_at=now()
        WHERE code=$1 RETURNING code`, [code, amount]));
    if (!r.rowCount) throw new NotFoundException('That is not one of these rules.');
    return this.rules(council);
  }
  async confirmRule(council: string, user: string | null, code: string) {
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.permit_review_rule SET confirmed_at=now(), confirmed_by=$2, updated_at=now() WHERE code=$1 AND amount IS NOT NULL RETURNING code`, [code, user]));
    if (!r.rowCount) throw new BadRequestException('Set it before confirming it.');
    return this.rules(council);
  }
  private async rule(council: string, code: string, what: string) {
    const r = (await this.tenant.query<any>(council, `SELECT amount, confirmed_at FROM property.permit_review_rule WHERE code=$1`, [code]))[0];
    if (!r || !r.confirmed_at) throw new BadRequestException(`The council has not confirmed the ${what} yet.`);
    return Number(r.amount);
  }

  // ---- reviews ----------------------------------------------------------------
  private static revCols = `r.id, r.review_number AS "reviewNumber", r.permit_id AS "permitId", p.permit_number AS "permitNumber", t.name AS "permitType",
    r.customer_id AS "customerId", r.requested_by_name AS "requestedBy", r.about, r.grounds, r.status, r.decision_note AS "decisionNote",
    r.decided_on AS "decidedOn", r.lodged_in_app AS "lodgedInApp", r.created_at AS "lodgedAt", p.status AS "permitStatus", p.refused_reason AS "refusedReason",
    r.original_decider AS "originalDecider", i.invoice_number AS "invoiceNumber"`;
  private static revFrom = `property.permit_review r JOIN property.permit p ON p.id=r.permit_id JOIN property.permit_type t ON t.id=p.permit_type_id LEFT JOIN property.ar_invoice i ON i.id=r.fee_invoice_id`;
  private static revShape(r: any) { return { ...r, decidedOn: asYmd(r.decidedOn) }; }
  async listReviews(council: string, status?: string) {
    const rows = await this.tenant.query<any>(council, `SELECT ${PermitReviewsService.revCols} FROM ${PermitReviewsService.revFrom}
      WHERE ($1::text IS NULL OR r.status=$1::text) ORDER BY (r.status='lodged') DESC, r.created_at DESC LIMIT 2000`,
      [status && ['lodged', 'upheld', 'varied', 'overturned', 'withdrawn'].includes(status) ? status : null]);
    return rows.map(PermitReviewsService.revShape);
  }
  async getReview(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${PermitReviewsService.revCols} FROM ${PermitReviewsService.revFrom} WHERE r.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('That review is not there.');
    return PermitReviewsService.revShape(r);
  }
  /** Whether an approval can be reviewed now, and if so what about. */
  async reviewable(council: string, permitId: string) {
    const p = (await this.tenant.query<any>(council, `SELECT id, status, decision_date, applicant_customer_id, applicant_name, updated_by,
        (SELECT count(*)::int FROM property.permit_condition c WHERE c.permit_id=property.permit.id) AS conditions FROM property.permit WHERE id=$1`, [permitId]))[0];
    if (!p) throw new NotFoundException('That approval is not on the register.');
    const about = p.status === 'refused' ? 'refusal' : CONDITION_STATUSES.includes(p.status) && p.conditions > 0 ? 'conditions' : null;
    const open = (await this.tenant.query<any>(council, `SELECT 1 FROM property.permit_review WHERE permit_id=$1 AND status='lodged'`, [permitId]))[0];
    const decided = asYmd(p.decision_date);
    let daysLeft: number | null = null, reason: string | null = null;
    if (!about) reason = 'Only a refused application, or an approval with conditions, can be reviewed.';
    else if (open) reason = 'A review of this decision is already under way.';
    else {
      const days = (await this.tenant.query<any>(council, `SELECT amount, confirmed_at FROM property.permit_review_rule WHERE code='review_days'`))[0];
      if (!days?.confirmed_at) reason = 'The council has not confirmed its review period yet.';
      else if (decided) { daysLeft = Number(days.amount) - daysBetween(decided, ymd(new Date())); if (daysLeft < 0) reason = `The ${Number(days.amount)} days to ask for a review have passed.`; }
    }
    return { permit: p, about, canReview: !reason, reason, daysLeft };
  }
  async requestReview(council: string, user: string | null, permitId: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const rv = await this.reviewable(council, permitId);
    if (opts.residentCustomerId && rv.permit.applicant_customer_id !== opts.residentCustomerId) throw new ForbiddenException('That approval is not one of yours.');
    if (!rv.canReview) throw new BadRequestException(rv.reason);
    const grounds = trim(dto?.grounds, 4000);
    if (!grounds || grounds.length < 20) throw new BadRequestException('Explain why the decision should be looked at again (a few sentences).');
    const fee = await this.rule(council, 'review_fee', 'review fee');
    let name = rv.permit.applicant_name as string | null;
    if (rv.permit.applicant_customer_id) name = (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [rv.permit.applicant_customer_id]))[0]?.full_name || name;
    const id = await this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(`SELECT meta.next_sequence_value('PERMIT_REVIEW') AS v`)).rows[0].v;
      return (await c.query(`INSERT INTO property.permit_review (review_number, permit_id, customer_id, requested_by_name, about, grounds, original_decider, lodged_in_app, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [n, permitId, rv.permit.applicant_customer_id, name || 'Applicant', rv.about, grounds, rv.permit.updated_by, !!opts.residentCustomerId, user])).rows[0].id;
    });
    if (fee > 0.005 && rv.permit.applicant_customer_id) {
      const debtor = await this.debtorFor(council, user, rv.permit.applicant_customer_id, name || 'Applicant');
      const r = await this.getReview(council, id);
      const inv = await this.ar.createInvoice(council, user, { debtorId: debtor, description: `Review of determination ${r.reviewNumber}`, lines: [{ description: `Review of determination, ${r.permitNumber}`, quantity: 1, unitPrice: fee, taxable: false }] });
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.permit_review SET fee_invoice_id=$2 WHERE id=$1`, [id, inv.id]));
    }
    await this.permits.logPermitEvent(council, user, permitId, 'Review of determination requested', grounds.slice(0, 300), opts.residentCustomerId ? 'Applicant (resident app)' : null);
    return this.getReview(council, id);
  }
  async decideReview(council: string, user: string | null, id: string, dto: any) {
    const r = await this.getReview(council, id);
    if (r.status !== 'lodged') throw new BadRequestException('This review has already been decided.');
    if (user && r.originalDecider && r.originalDecider === user) throw new ForbiddenException('A review is decided by an officer other than the one who made the original decision.');
    const outcome = ['upheld', 'varied', 'overturned'].includes(dto?.outcome) ? dto.outcome : null;
    if (!outcome) throw new BadRequestException('Choose upheld, varied or overturned.');
    if (outcome === 'varied' && r.about !== 'conditions') throw new BadRequestException('Only conditions can be varied. A refusal is upheld or overturned.');
    if (outcome === 'overturned' && r.about !== 'refusal') throw new BadRequestException('A review of conditions is upheld or varied.');
    const note = trim(dto?.note, 2000);
    if (!note) throw new BadRequestException('Give the reasons for the decision. The applicant is told.');
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.permit_review SET status=$2, decision_note=$3, decided_by=$4, decided_on=current_date, updated_at=now() WHERE id=$1`, [id, outcome, note, user]);
      if (outcome === 'overturned') await c.query(`UPDATE property.permit SET status='under_review', refused_reason=NULL, decision_date=NULL, updated_by=$2, updated_at=now() WHERE id=$1 AND status='refused'`, [r.permitId, user]);
    });
    const words: Record<string, string> = { upheld: 'The original decision stands.', varied: 'The conditions have been varied.', overturned: 'The refusal has been overturned and your application is being assessed again.' };
    await this.permits.logPermitEvent(council, user, r.permitId, `Review of determination ${outcome}`, note.slice(0, 300));
    const p = await this.permits.getPermit(council, r.permitId).catch(() => null);
    if (p) await this.permits.notifyApplicant(council, p, `review ${outcome}`, `${words[outcome]} ${note}`, { permitType: r.permitType, status: `review ${outcome}` }).catch(() => undefined);
    return this.getReview(council, id);
  }
  async withdrawReview(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const r = await this.getReview(council, id);
    if (opts.residentCustomerId && r.customerId !== opts.residentCustomerId) throw new ForbiddenException('That review is not yours.');
    if (r.status !== 'lodged') throw new BadRequestException('Only a review not yet decided is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.permit_review SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getReview(council, id);
  }

  // ---- bond refund claims ------------------------------------------------------
  private static claimCols = `b.id, b.claim_number AS "claimNumber", b.holding_id AS "holdingId", h.reference AS "holdingReference", h.kind, h.description AS "holdingDescription",
    h.amount + h.interest_amount - h.refunded_amount AS balance, h.status AS "holdingStatus", b.customer_id AS "customerId", COALESCE(cu.full_name, h.holder_name) AS holder,
    cu.phone, cu.mobile, b.works_completed_on AS "worksCompletedOn", b.note, b.status, b.decision_note AS "decisionNote", b.inspection_on AS "inspectionOn",
    b.lodged_in_app AS "lodgedInApp", b.created_at AS "lodgedAt", tr.refund_number AS "refundNumber", tr.status AS "refundStatus", tr.amount AS "refundAmount"`;
  private static claimFrom = `property.bond_claim b JOIN property.trust_holding h ON h.id=b.holding_id LEFT JOIN property.customer cu ON cu.id=b.customer_id LEFT JOIN property.trust_refund tr ON tr.id=b.refund_id`;
  private static claimShape(r: any) { return { ...r, balance: Number(r.balance), refundAmount: r.refundAmount == null ? null : Number(r.refundAmount), worksCompletedOn: asYmd(r.worksCompletedOn), inspectionOn: asYmd(r.inspectionOn) }; }
  async listClaims(council: string, status?: string) {
    const rows = await this.tenant.query<any>(council, `SELECT ${PermitReviewsService.claimCols} FROM ${PermitReviewsService.claimFrom}
      WHERE ($1::text IS NULL OR b.status=$1::text) ORDER BY (b.status IN ('lodged','inspecting')) DESC, b.created_at DESC LIMIT 2000`,
      [status && ['lodged', 'inspecting', 'refund_raised', 'declined', 'withdrawn'].includes(status) ? status : null]);
    return rows.map(PermitReviewsService.claimShape);
  }
  async getClaim(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${PermitReviewsService.claimCols} FROM ${PermitReviewsService.claimFrom} WHERE b.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('That bond claim is not there.');
    return PermitReviewsService.claimShape(r);
  }
  async lodgeClaim(council: string, user: string | null, holdingId: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const h = (await this.tenant.query<any>(council, `SELECT id, customer_id, status, kind FROM property.trust_holding WHERE id::text=$1`, [String(holdingId || '')]))[0];
    if (!h) throw new NotFoundException('That bond is not on the trust register.');
    if (opts.residentCustomerId && h.customer_id !== opts.residentCustomerId) throw new ForbiddenException('That bond is not one the council holds for you.');
    if (h.status !== 'held') throw new BadRequestException('That bond has already been refunded or closed.');
    if (!['bond', 'deposit', 'security'].includes(h.kind)) throw new BadRequestException('Only a bond, deposit or security is claimed back this way.');
    const done = asYmd(dto?.worksCompletedOn);
    if (done && done > ymd(new Date())) throw new BadRequestException('The date the works were finished is not in the future.');
    const id = await this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(`SELECT meta.next_sequence_value('BOND_CLAIM') AS v`)).rows[0].v;
      return (await c.query(`INSERT INTO property.bond_claim (claim_number, holding_id, customer_id, works_completed_on, note, lodged_in_app, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [n, h.id, h.customer_id, done, trim(dto?.note, 1000), !!opts.residentCustomerId, user]).catch((e: any) => {
        if (String(e?.code) === '23505') throw new BadRequestException('A claim for this bond is already being looked at.');
        throw e;
      })).rows[0].id;
    });
    return this.getClaim(council, id);
  }
  async inspectClaim(council: string, user: string | null, id: string, dto: any) {
    const b = await this.getClaim(council, id);
    if (b.status !== 'lodged') throw new BadRequestException('Only a new claim has an inspection booked.');
    const on = asYmd(dto?.inspectionOn);
    if (!on) throw new BadRequestException('Give the inspection date.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.bond_claim SET status='inspecting', inspection_on=$2, updated_at=now() WHERE id=$1`, [id, on]));
    return this.getClaim(council, id);
  }
  /** Raise the refund through the Trust Register: a creditor with confirmed bank details, then a second person approves it there. */
  async raiseRefund(council: string, user: string | null, id: string, dto: any) {
    const b = await this.getClaim(council, id);
    if (!['lodged', 'inspecting'].includes(b.status)) throw new BadRequestException(`This claim is ${b.status.replace('_', ' ')}.`);
    const amount = dto?.amount == null || dto?.amount === '' ? b.balance : Math.round(Number(dto.amount) * 100) / 100;
    if (!(amount > 0) || amount > b.balance + 0.001) throw new BadRequestException(`The refund is more than nothing and no more than the ${b.balance.toFixed(2)} held.`);
    const note = trim(dto?.note, 500);
    if (amount < b.balance - 0.001 && !note) throw new BadRequestException('Say why only part of the bond is refunded. The resident is told.');
    const r = await this.trust.requestRefund(council, user, b.holdingId, { creditorId: dto?.creditorId, amount, reason: `Bond claim ${b.claimNumber}${note ? `: ${note}` : ''}` });
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.bond_claim SET status='refund_raised', refund_id=$2, decision_note=$3, decided_by=$4, updated_at=now() WHERE id=$1`, [id, r.id, note, user]));
    return this.getClaim(council, id);
  }
  async declineClaim(council: string, user: string | null, id: string, dto: any) {
    const b = await this.getClaim(council, id);
    if (!['lodged', 'inspecting'].includes(b.status)) throw new BadRequestException(`This claim is ${b.status.replace('_', ' ')}.`);
    const note = trim(dto?.note, 1000);
    if (!note) throw new BadRequestException('Say why the claim is declined, for example what still has to be fixed. The resident is told.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.bond_claim SET status='declined', decision_note=$2, decided_by=$3, updated_at=now() WHERE id=$1`, [id, note, user]));
    return this.getClaim(council, id);
  }
  async withdrawClaim(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const b = await this.getClaim(council, id);
    if (opts.residentCustomerId && b.customerId !== opts.residentCustomerId) throw new ForbiddenException('That claim is not yours.');
    if (b.status !== 'lodged') throw new BadRequestException('Only a claim not yet being dealt with is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.bond_claim SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getClaim(council, id);
  }
  private async debtorFor(council: string, user: string | null, customerId: string, name: string) {
    let debtor = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [customerId]))[0]?.id;
    if (!debtor) {
      const cust = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]))[0];
      debtor = (await this.ar.saveDebtor(council, user, { name: cust?.full_name || name, email: cust?.email || null, phone: cust?.phone || null, customerId })).id;
    }
    return debtor as string;
  }

  async dashboard(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.permit_review WHERE status='lodged') AS "reviewsWaiting",
              (SELECT count(*)::int FROM property.bond_claim WHERE status IN ('lodged','inspecting')) AS "claimsWaiting",
              (SELECT count(*)::int FROM property.permit_type WHERE NOT is_active AND code IN ('AMUSEMENT_DEVICE','TEMP_STRUCTURE','CLOTHING_BIN','GROUND_ANCHOR','CTMP','OPEN_SPACE_ACCESS','VERGE_GARDEN','ENCROACHMENT','GREYWATER','WATERCRAFT_STORAGE','HORIZ_BANNER','ROAD_LEASE','LEGAL_TRANSACTION','TREE_COUNCIL_SOLAR','TREE_COUNCIL_VIEW','EVENT_BINS','OTHER_ACTIVITY')) AS "typesSwitchedOff"`))[0];
  }

  // ---- the resident's side -----------------------------------------------------
  async residentMine(council: string, customerId: string) {
    const reviews = await this.tenant.query<any>(council, `SELECT ${PermitReviewsService.revCols} FROM ${PermitReviewsService.revFrom} WHERE r.customer_id=$1 ORDER BY r.created_at DESC LIMIT 100`, [customerId]);
    const bonds = await this.tenant.query<any>(council,
      `SELECT h.id, h.reference, h.kind, h.description, h.received_date AS "receivedDate", h.amount + h.interest_amount - h.refunded_amount AS balance, h.status,
              p.formatted_address AS address,
              (SELECT b.id FROM property.bond_claim b WHERE b.holding_id=h.id ORDER BY b.created_at DESC LIMIT 1) AS "claimId"
         FROM property.trust_holding h LEFT JOIN property.property p ON p.id=h.property_id
        WHERE h.customer_id=$1 AND h.kind IN ('bond','deposit','security') ORDER BY (h.status='held') DESC, h.received_date DESC LIMIT 100`, [customerId]);
    const claims = await this.tenant.query<any>(council, `SELECT ${PermitReviewsService.claimCols} FROM ${PermitReviewsService.claimFrom} WHERE b.customer_id=$1 ORDER BY b.created_at DESC LIMIT 100`, [customerId]);
    return {
      reviews: reviews.map((r) => { const x = PermitReviewsService.revShape(r); return { id: x.id, reviewNumber: x.reviewNumber, permitId: x.permitId, permitNumber: x.permitNumber, permitType: x.permitType, about: x.about, status: x.status, decisionNote: x.decisionNote, decidedOn: x.decidedOn, invoiceNumber: x.invoiceNumber }; }),
      bonds: bonds.map((h) => ({ ...h, receivedDate: asYmd(h.receivedDate), balance: Number(h.balance) })),
      claims: claims.map((r) => { const x = PermitReviewsService.claimShape(r); return { id: x.id, claimNumber: x.claimNumber, holdingId: x.holdingId, holdingReference: x.holdingReference, status: x.status, decisionNote: x.decisionNote, inspectionOn: x.inspectionOn, refundAmount: x.refundAmount, refundStatus: x.refundStatus }; }),
    };
  }
  /** For the app's approval detail: can this one be reviewed, and by when. */
  async residentReviewable(council: string, customerId: string, permitId: string) {
    const rv = await this.reviewable(council, permitId);
    if (rv.permit.applicant_customer_id !== customerId) throw new ForbiddenException('That approval is not one of yours.');
    const fee = (await this.tenant.query<any>(council, `SELECT amount, confirmed_at FROM property.permit_review_rule WHERE code='review_fee'`))[0];
    const last = (await this.tenant.query<any>(council, `SELECT ${PermitReviewsService.revCols} FROM ${PermitReviewsService.revFrom} WHERE r.permit_id=$1 AND r.customer_id=$2 ORDER BY r.created_at DESC LIMIT 1`, [permitId, customerId]))[0];
    const review = last ? (({ id, reviewNumber, about, status, decisionNote, decidedOn, invoiceNumber }) => ({ id, reviewNumber, about, status, decisionNote, decidedOn, invoiceNumber }))(PermitReviewsService.revShape(last)) : null;
    return { about: rv.about, canReview: rv.canReview, reason: rv.about ? rv.reason : null, daysLeft: rv.daysLeft, fee: fee?.confirmed_at ? Number(fee.amount) : null, review };
  }
}

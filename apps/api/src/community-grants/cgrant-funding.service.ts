import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { GrantsService } from '../grants/grants.service';
import { ApService } from '../ap/ap.service';
import { ArService } from '../ar/ar.service';
import { BrandService } from '../brand/brand.service';
import { printTheme } from '../common/print-theme';
import { Actor, UUID, amount, can, dateOrNull, money, round2, text } from './cgrant.shared';

/* =============================================================================
 * COMMUNITY GRANTS: funding (build 42; GRT-04)
 *
 * An approved application becomes an AWARD OFFER for the approved amount. The
 * funding officer sets its conditions, the payment milestones and the acquittal
 * date, then issues the FUNDING AGREEMENT, made from the council's own template
 * (Document Templates, category "Community grant"). The organisation accepts it
 * in the app.
 *
 * The money goes through what already exists, rather than a second ledger:
 *   * issuing the agreement records the grant in the Grants register as a grant
 *     the council PROVIDES (grant_award, direction 'provided'), against the
 *     organisation's creditor record, which is made for it if it has none;
 *   * each milestone is paid by GrantsService.payProvided, which raises the
 *     Accounts Payable bill and records the expenditure on the grant;
 *   * money not spent, found at acquittal, is invoiced back through Receivables
 *     to the organisation's debtor record, crediting the program's expense
 *     account.
 * So the round's budget, the grants register and the general ledger agree, and
 * the reconciliation below shows that they do.
 * ===========================================================================*/

@Injectable()
export class CgrantFundingService {
  constructor(
    private readonly tenant: TenantService,
    private readonly grantsRegister: GrantsService,
    private readonly ap: ApService,
    private readonly ar: ArService,
    private readonly brand: BrandService,
  ) {}

  private needPay(a: Actor) { if (!can(a, 'community.grantpay')) throw new ForbiddenException('Paying grants and raising refunds needs the Pay community grants permission.'); }

  /** Called inside the decision: an offer for the approved amount, with the round's acquittal period. */
  async offer(c: PoolClient, council: string, actor: Actor, appId: string, amt: number) {
    void council;
    const a = (await c.query(`SELECT a.project_end, r.acquittal_months FROM property.cgrant_application a JOIN property.cgrant_round r ON r.id=a.round_id WHERE a.id=$1`, [appId])).rows[0];
    const ref = (await c.query(`SELECT meta.next_ref('seq_cgrant_award','CGA-',5) AS r`)).rows[0].r;
    await c.query(`INSERT INTO property.cgrant_award (reference, application_id, amount, acquittal_due, created_by)
                   VALUES ($1,$2,$3, COALESCE($4::date, current_date) + make_interval(months => $5::int), $6) ON CONFLICT (application_id) DO NOTHING`,
      [ref, appId, amt, a?.project_end || null, a?.acquittal_months || 12, actor.id]);
  }

  async awards(council: string, q: any = {}) {
    return this.tenant.query(council,
      `SELECT w.id, w.reference, w.amount, w.status, w.acquittal_due AS "acquittalDue", w.agreement_issued_at AS "agreementIssuedAt", w.agreement_accepted_at AS "agreementAcceptedAt",
              a.id AS "applicationId", a.reference AS "applicationReference", a.project_title AS "projectTitle", o.name AS organisation, r.name AS round, r.id AS "roundId",
              (SELECT COALESCE(sum(m.amount),0) FROM property.cgrant_milestone m WHERE m.award_id=w.id AND m.status='paid') AS paid,
              (SELECT count(*)::int FROM property.cgrant_report rp WHERE rp.award_id=w.id AND rp.status='submitted') AS "reportsToReview",
              (w.acquittal_due < current_date AND w.status IN ('accepted','active') AND NOT EXISTS (SELECT 1 FROM property.cgrant_report rp WHERE rp.award_id=w.id AND rp.kind='acquittal' AND rp.status <> 'returned')) AS "acquittalOverdue"
         FROM property.cgrant_award w JOIN property.cgrant_application a ON a.id=w.application_id JOIN property.community_organisation o ON o.id=a.organisation_id
         JOIN property.cgrant_round r ON r.id=a.round_id
        WHERE ($1::uuid IS NULL OR r.id=$1) ORDER BY w.created_at DESC`, [q.roundId && UUID.test(q.roundId) ? q.roundId : null]);
  }

  async award(council: string, id: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('That award was not found.');
    const w = (await this.tenant.query<any>(council,
      `SELECT w.*, a.reference AS app_ref, a.project_title, a.organisation_id, o.name AS org_name, o.abn, o.ap_creditor_id, o.ar_debtor_id, r.name AS round_name, r.id AS round_id,
              p.name AS program_name, p.expense_account_code, g.reference AS grant_reference
         FROM property.cgrant_award w JOIN property.cgrant_application a ON a.id=w.application_id JOIN property.community_organisation o ON o.id=a.organisation_id
         JOIN property.cgrant_round r ON r.id=a.round_id JOIN property.cgrant_program p ON p.id=r.program_id LEFT JOIN property.grant_award g ON g.id=w.grant_award_id WHERE w.id=$1`, [id]))[0];
    if (!w) throw new NotFoundException('That award was not found.');
    const milestones = await this.tenant.query(council, `SELECT m.id, m.seq, m.name, m.due_date AS "dueDate", m.amount, m.requires_report AS "requiresReport", m.status, m.bill_number AS "billNumber", m.paid_at AS "paidAt", u.display_name AS "paidBy"
                                                          FROM property.cgrant_milestone m LEFT JOIN platform.app_user u ON u.id=m.paid_by WHERE m.award_id=$1 ORDER BY m.seq`, [id]);
    const reports = await this.tenant.query(council, `SELECT rp.id, rp.kind, rp.status, rp.body, rp.amount_spent AS "amountSpent", rp.unspent_amount AS "unspentAmount", rp.refund_invoice_number AS "refundInvoiceNumber",
                                                         rp.review_note AS "reviewNote", rp.submitted_at AS "submittedAt", rp.reviewed_at AS "reviewedAt", u.display_name AS "reviewedBy"
                                                    FROM property.cgrant_report rp LEFT JOIN platform.app_user u ON u.id=rp.reviewed_by WHERE rp.award_id=$1 ORDER BY rp.submitted_at`, [id]);
    const paid = milestones.filter((m: any) => m.status === 'paid').reduce((t: number, m: any) => t + Number(m.amount), 0);
    return {
      id: w.id, reference: w.reference, amount: Number(w.amount), status: w.status, conditions: w.conditions, acquittalDue: w.acquittal_due,
      agreementBody: w.agreement_body, agreementIssuedAt: w.agreement_issued_at, agreementAcceptedAt: w.agreement_accepted_at,
      applicationId: w.application_id, applicationReference: w.app_ref, projectTitle: w.project_title, organisationId: w.organisation_id, organisation: w.org_name,
      round: w.round_name, roundId: w.round_id, program: w.program_name, grantAwardId: w.grant_award_id, grantReference: w.grant_reference,
      creditorLinked: !!w.ap_creditor_id, debtorLinked: !!w.ar_debtor_id, milestones, reports, paid: round2(paid), remaining: round2(Number(w.amount) - paid),
    };
  }

  /** Conditions, milestones and the acquittal date: set before the agreement is issued. The milestones add up to the award. */
  async setTerms(council: string, actor: Actor, id: string, dto: any) {
    const ms: any[] = Array.isArray(dto?.milestones) ? dto.milestones : [];
    await this.tenant.withUser(council, actor.id, async (c) => {
      const w = (await c.query(`SELECT * FROM property.cgrant_award WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!w) throw new NotFoundException('That award was not found.');
      if (w.agreement_issued_at) throw new BadRequestException('The agreement has been issued, so its terms are fixed. Cancel and reissue to change them.');
      if (ms.length) {
        let total = 0;
        const rows = ms.map((m, i) => {
          const name = text(m?.name, 200); if (!name) throw new BadRequestException('Each payment needs a name, such as "On signing".');
          const amt = amount(m?.amount, `The amount of ${name}`); total += amt;
          return { seq: i + 1, name, amt, due: dateOrNull(m?.dueDate, `The due date of ${name}`), report: m?.requiresReport === true };
        });
        if (Math.abs(round2(total) - Number(w.amount)) > 0.009) throw new BadRequestException(`The payments add up to ${money(total)}, not the ${money(w.amount)} awarded.`);
        await c.query(`DELETE FROM property.cgrant_milestone WHERE award_id=$1 AND status='scheduled'`, [id]);
        for (const r of rows) await c.query(`INSERT INTO property.cgrant_milestone (award_id, seq, name, due_date, amount, requires_report) VALUES ($1,$2,$3,$4,$5,$6)`, [id, r.seq, r.name, r.due, r.amt, r.report]);
      }
      await c.query(`UPDATE property.cgrant_award SET conditions=COALESCE($2, conditions), acquittal_due=COALESCE($3, acquittal_due) WHERE id=$1`,
        [id, text(dto?.conditions, 8000), dateOrNull(dto?.acquittalDue, 'The acquittal date')]);
    });
    return this.award(council, id);
  }

  /** Make sure the organisation is a creditor (to be paid) and, when needed, a debtor (to repay). */
  private async ensureCreditor(council: string, actor: Actor, orgId: string): Promise<string> {
    const o = (await this.tenant.query<any>(council, `SELECT * FROM property.community_organisation WHERE id=$1`, [orgId]))[0];
    if (o.ap_creditor_id) return o.ap_creditor_id;
    const r: any = await this.ap.saveCreditor(council, actor.id, { name: String(o.name), abn: o.abn || null, email: o.email || null, phone: o.phone || null,
      postalLine1: o.address_line1 || null, postalSuburb: o.suburb || null, postalState: o.state || null, postalPostcode: o.postcode || null, notes: 'Community grant recipient (made from the stakeholder register).' });
    await this.tenant.withUser(council, actor.id, (c) => c.query(`UPDATE property.community_organisation SET ap_creditor_id=$2 WHERE id=$1`, [orgId, r.id]));
    return r.id;
  }
  private async ensureDebtor(council: string, actor: Actor, orgId: string): Promise<string> {
    const o = (await this.tenant.query<any>(council, `SELECT * FROM property.community_organisation WHERE id=$1`, [orgId]))[0];
    if (o.ar_debtor_id) return o.ar_debtor_id;
    const r: any = await this.ar.saveDebtor(council, actor.id, { name: String(o.name), abn: o.abn || null, email: o.email || null, phone: o.phone || null, interestApplies: false,
      postalLine1: o.address_line1 || null, postalSuburb: o.suburb || null, postalState: o.state || null, postalPostcode: o.postcode || null, notes: 'Community grant recipient (made from the stakeholder register).' });
    await this.tenant.withUser(council, actor.id, (c) => c.query(`UPDATE property.community_organisation SET ar_debtor_id=$2 WHERE id=$1`, [orgId, r.id]));
    return r.id;
  }

  /** Issue the funding agreement: made from the template, and the grant recorded in the Grants register against the organisation's creditor record. */
  async issueAgreement(council: string, actor: Actor, id: string) {
    const w = await this.award(council, id);
    if (w.agreementIssuedAt) throw new BadRequestException('The agreement has already been issued.');
    if (!w.milestones.length) throw new BadRequestException('Set the payments first.');
    if (w.status !== 'offered') throw new BadRequestException('Only an offer has an agreement issued.');
    const meta = (await this.tenant.query<any>(council,
      `SELECT r.agreement_template_id, r.code AS round_code, a.organisation_id, a.project_start, a.project_end, p.expense_account_code
         FROM property.cgrant_award w JOIN property.cgrant_application a ON a.id=w.application_id JOIN property.cgrant_round r ON r.id=a.round_id JOIN property.cgrant_program p ON p.id=r.program_id WHERE w.id=$1`, [id]))[0];
    const tpl = (await this.tenant.query<any>(council,
      `SELECT body FROM property.document_template WHERE (id=$1 OR ($1::uuid IS NULL AND name='Community grant funding agreement')) AND is_active ORDER BY (id=$1) DESC NULLS LAST LIMIT 1`, [meta.agreement_template_id]))[0];
    if (!tpl) throw new BadRequestException('No funding agreement template is set. Add one under Document Templates, category Community grant.');
    const council_ = (await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'the council';
    const esc = (v: any) => String(v ?? '').replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[m]);
    const org = (await this.tenant.query<any>(council, `SELECT name, abn FROM property.community_organisation WHERE id=$1`, [meta.organisation_id]))[0];
    const vals: Record<string, string> = {
      award_reference: esc(w.reference), council_name: esc(council_), organisation: esc(org.name), organisation_abn: org.abn ? ` (ABN ${esc(org.abn)})` : '',
      project_title: esc(w.projectTitle), program: esc(w.program), round: esc(w.round), amount: money(w.amount), conditions: esc(w.conditions || 'None beyond those in this agreement.'),
      acquittal_due: esc(String(w.acquittalDue || '').slice(0, 10).split('-').reverse().join('/')), application_reference: esc(w.applicationReference),
      milestones: `<ul>${w.milestones.map((m: any) => `<li>${esc(m.name)}: ${money(m.amount)}${m.dueDate ? `, on or after ${String(m.dueDate).slice(0, 10).split('-').reverse().join('/')}` : ''}${m.requiresReport ? ', after a progress report is accepted' : ''}</li>`).join('')}</ul>`,
    };
    const body = String(tpl.body).replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_m, k) => (k in vals ? vals[k] : `{{${k}}}`));
    const creditorId = await this.ensureCreditor(council, actor, meta.organisation_id);
    let grantAwardId = w.grantAwardId;
    if (!grantAwardId) {
      const g: any = await this.grantsRegister.save(council, actor.id, {
        title: `${org.name}: ${w.projectTitle}`.slice(0, 200), program: `${w.program}, ${w.round}`.slice(0, 200), amount: w.amount, direction: 'provided',
        recipientCreditorId: creditorId, status: 'approved', agreementReference: w.reference, purpose: w.projectTitle, conditions: w.conditions || null,
        startDate: meta.project_start || null, endDate: meta.project_end || null, expenseAccountCode: meta.expense_account_code || '5600', acquittalDueDate: w.acquittalDue || null,
      });
      grantAwardId = g.id;
    }
    await this.tenant.withUser(council, actor.id, async (c) => {
      await c.query(`UPDATE property.cgrant_award SET agreement_body=$2, agreement_issued_at=now(), grant_award_id=$3 WHERE id=$1`, [id, body, grantAwardId]);
      await c.query(`INSERT INTO property.cgrant_event (application_id, kind, note, by_user) VALUES ($1,'agreement','Funding agreement issued',$2)`, [w.applicationId, actor.id]);
    });
    return this.award(council, id);
  }

  async agreementHtml(council: string, id: string) {
    const w = await this.award(council, id);
    if (!w.agreementBody) throw new NotFoundException('The agreement has not been issued yet.');
    const T = printTheme(await this.brand.tokens(council));
    return `<!doctype html><html><head><meta charset="utf-8"><title>Funding agreement ${w.reference}</title><style>body{font-family:Arial,sans-serif;max-width:820px;margin:24px auto;padding:0 24px;line-height:1.5;font-size:14px}h1{font-size:18px;color:${T.brand}}h2{font-size:15px;color:${T.brand}}</style></head><body>${w.agreementBody}${w.agreementAcceptedAt ? `<p><i>Accepted in the app on ${new Date(w.agreementAcceptedAt).toLocaleString('en-AU')}.</i></p>` : ''}</body></html>`;
  }

  /** The organisation accepts the agreement in the app. */
  async accept(council: string, customerId: string, id: string) {
    await this.tenant.withUser(council, null, async (c) => {
      const w = (await c.query(`SELECT w.*, a.organisation_id FROM property.cgrant_award w JOIN property.cgrant_application a ON a.id=w.application_id WHERE w.id=$1 FOR UPDATE OF w`, [id])).rows[0];
      if (!w) throw new NotFoundException('That award was not found.');
      if (!(await c.query(`SELECT 1 FROM property.cgrant_org_member WHERE organisation_id=$1 AND customer_id=$2 AND status='active'`, [w.organisation_id, customerId])).rowCount) throw new NotFoundException('That award was not found.');
      if (!w.agreement_issued_at) throw new BadRequestException('The council has not issued the agreement yet.');
      if (w.status !== 'offered') throw new BadRequestException('This agreement has already been accepted.');
      await c.query(`UPDATE property.cgrant_award SET status='accepted', agreement_accepted_at=now(), customer_id=$2 WHERE id=$1`, [id, customerId]);
      await c.query(`UPDATE property.cgrant_application SET status='awarded' WHERE id=$1`, [w.application_id]);
      await c.query(`INSERT INTO property.cgrant_event (application_id, kind, note, by_customer) VALUES ($1,'accepted','Funding agreement accepted in the app',true)`, [w.application_id]);
    });
    return { accepted: true };
  }

  /** Pay one milestone through Accounts Payable, in order, once the agreement is accepted and any report it waits for is accepted. */
  async pay(council: string, actor: Actor, milestoneId: string) {
    this.needPay(actor);
    const m = (await this.tenant.query<any>(council, `SELECT m.*, w.status AS award_status, w.grant_award_id, w.reference, w.id AS award_id, a.project_title, a.id AS app_id
                                                       FROM property.cgrant_milestone m JOIN property.cgrant_award w ON w.id=m.award_id JOIN property.cgrant_application a ON a.id=w.application_id WHERE m.id=$1`,
      [UUID.test(String(milestoneId)) ? milestoneId : null]))[0];
    if (!m) throw new NotFoundException('That payment was not found.');
    if (m.status !== 'scheduled') throw new BadRequestException('That payment has already been made or cancelled.');
    if (!['accepted', 'active'].includes(m.award_status)) throw new BadRequestException('A payment is made once the organisation has accepted the agreement.');
    const earlier = (await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.cgrant_milestone WHERE award_id=$1 AND seq < $2 AND status='scheduled'`, [m.award_id, m.seq]))[0].n;
    if (earlier) throw new BadRequestException('Pay the earlier payments first.');
    if (m.requires_report) {
      const lastPaid = (await this.tenant.query<any>(council, `SELECT max(paid_at) AS t FROM property.cgrant_milestone WHERE award_id=$1 AND status='paid'`, [m.award_id]))[0].t;
      const ok = (await this.tenant.query<any>(council, `SELECT 1 FROM property.cgrant_report WHERE award_id=$1 AND kind='progress' AND status='accepted' AND ($2::timestamptz IS NULL OR submitted_at > $2)`, [m.award_id, lastPaid])).length;
      if (!ok) throw new BadRequestException('This payment waits for a progress report to be accepted.');
    }
    const bill: any = await this.grantsRegister.payProvided(council, actor.id, m.grant_award_id, { amount: Number(m.amount), description: `${m.reference} ${m.name}: ${m.project_title}`.slice(0, 200) });
    const billId = (await this.tenant.query<any>(council, `SELECT ap_invoice_id FROM property.grant_transaction WHERE grant_id=$1 AND txn_type='expenditure' ORDER BY created_at DESC LIMIT 1`, [m.grant_award_id]))[0]?.ap_invoice_id || null;
    await this.tenant.withUser(council, actor.id, async (c) => {
      await c.query(`UPDATE property.cgrant_milestone SET status='paid', paid_at=now(), paid_by=$2, bill_number=$3, ap_invoice_id=$4 WHERE id=$1`, [milestoneId, actor.id, bill.billNumber, billId]);
      await c.query(`UPDATE property.cgrant_award SET status='active' WHERE id=$1 AND status='accepted'`, [m.award_id]);
      await c.query(`INSERT INTO property.cgrant_event (application_id, kind, note, by_user) VALUES ($1,'paid',$2,$3)`, [m.app_id, `${m.name}: ${money(m.amount)} on bill ${bill.billNumber}`, actor.id]);
    });
    return this.award(council, m.award_id);
  }

  /** A progress report or the acquittal, from the organisation in the app. */
  async submitReport(council: string, customerId: string, awardId: string, dto: any) {
    const kind = dto?.kind === 'acquittal' ? 'acquittal' : 'progress';
    const body = text(dto?.body, 20000);
    if (!body) throw new BadRequestException('Write what was done with the money.');
    return this.tenant.withUser(council, null, async (c) => {
      const w = (await c.query(`SELECT w.*, a.organisation_id FROM property.cgrant_award w JOIN property.cgrant_application a ON a.id=w.application_id WHERE w.id=$1`, [awardId])).rows[0];
      if (!w || !(await c.query(`SELECT 1 FROM property.cgrant_org_member WHERE organisation_id=$1 AND customer_id=$2 AND status='active'`, [w.organisation_id, customerId])).rowCount) throw new NotFoundException('That award was not found.');
      if (!['accepted', 'active'].includes(w.status)) throw new BadRequestException('Reports are sent for a funded project that is under way.');
      if ((await c.query(`SELECT 1 FROM property.cgrant_report WHERE award_id=$1 AND status='submitted'`, [awardId])).rowCount) throw new BadRequestException('A report is already with the council. Wait for it to be reviewed.');
      let spent: number | null = null;
      if (kind === 'acquittal') spent = amount(dto?.amountSpent, 'The amount spent on the project', true);
      const r = (await c.query(`INSERT INTO property.cgrant_report (award_id, kind, customer_id, body, amount_spent) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [awardId, kind, customerId, body, spent])).rows[0];
      await c.query(`INSERT INTO property.cgrant_event (application_id, kind, note, by_customer) VALUES ($1,'report',$2,true)`, [w.application_id, kind === 'acquittal' ? 'Acquittal sent in the app' : 'Progress report sent in the app']);
      return { id: r.id, kind };
    });
  }

  /** Review a report. An accepted acquittal with money left over raises the refund invoice to the organisation. */
  async review(council: string, actor: Actor, reportId: string, dto: any) {
    const decision = dto?.decision === 'accept' ? 'accepted' : dto?.decision === 'return' ? 'returned' : '';
    if (!decision) throw new BadRequestException('Accept the report or return it.');
    if (decision === 'returned' && !text(dto?.note)) throw new BadRequestException('Say what is missing, so the organisation can send it again.');
    const r = (await this.tenant.query<any>(council, `SELECT rp.*, w.amount AS award_amount, w.id AS award_id, w.application_id, w.reference, a.organisation_id, p.expense_account_code
                                                       FROM property.cgrant_report rp JOIN property.cgrant_award w ON w.id=rp.award_id JOIN property.cgrant_application a ON a.id=w.application_id
                                                       JOIN property.cgrant_round rd ON rd.id=a.round_id JOIN property.cgrant_program p ON p.id=rd.program_id WHERE rp.id=$1`, [UUID.test(String(reportId)) ? reportId : null]))[0];
    if (!r) throw new NotFoundException('That report was not found.');
    if (r.status !== 'submitted') throw new BadRequestException('That report has already been reviewed.');
    const paid = Number((await this.tenant.query<any>(council, `SELECT COALESCE(sum(amount),0) AS v FROM property.cgrant_milestone WHERE award_id=$1 AND status='paid'`, [r.award_id]))[0].v);
    const unspent = r.kind === 'acquittal' && decision === 'accepted' ? Math.max(0, round2(paid - Number(r.amount_spent || 0))) : null;
    const refund = unspent && unspent > 0 && dto?.raiseRefund !== false;
    if (refund) this.needPay(actor);
    const debtorId = refund ? await this.ensureDebtor(council, actor, r.organisation_id) : null;
    await this.tenant.withUser(council, actor.id, async (c) => {
      let inv: any = null;
      if (refund) {
        inv = await this.ar.createInvoiceTx(c, actor.id, { debtorId, description: `Unspent community grant ${r.reference}`.slice(0, 200),
          lines: [{ description: `Return of unspent grant funds, ${r.reference}`, quantity: 1, unitPrice: unspent, taxable: false, revenueAccountCode: r.expense_account_code || '5600' }] });
      }
      await c.query(`UPDATE property.cgrant_report SET status=$2, review_note=$3, reviewed_by=$4, reviewed_at=now(), unspent_amount=$5, refund_invoice_id=$6, refund_invoice_number=$7 WHERE id=$1`,
        [reportId, decision, text(dto?.note, 2000), actor.id, unspent, inv?.id || null, inv?.invoiceNumber || null]);
      if (r.kind === 'acquittal' && decision === 'accepted') {
        await c.query(`UPDATE property.cgrant_award SET status='acquitted' WHERE id=$1`, [r.award_id]);
        await c.query(`UPDATE property.cgrant_milestone SET status='cancelled' WHERE award_id=$1 AND status='scheduled'`, [r.award_id]);
        await c.query(`UPDATE property.cgrant_application SET status='completed' WHERE id=$1`, [r.application_id]);
      }
      await c.query(`INSERT INTO property.cgrant_event (application_id, kind, note, by_user) VALUES ($1,'review',$2,$3)`,
        [r.application_id, `${r.kind === 'acquittal' ? 'Acquittal' : 'Progress report'} ${decision}${unspent ? `. Unspent ${money(unspent)}${inv ? `, refund invoice ${inv.invoiceNumber}` : ''}` : ''}${dto?.note ? `: ${text(dto.note, 300)}` : ''}`, actor.id]);
    });
    return this.award(council, r.award_id);
  }

  async cancel(council: string, actor: Actor, id: string, reason: string) {
    if (!text(reason)) throw new BadRequestException('Say why the award is cancelled.');
    await this.tenant.withUser(council, actor.id, async (c) => {
      const w = (await c.query(`SELECT * FROM property.cgrant_award WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!w) throw new NotFoundException('That award was not found.');
      if ((await c.query(`SELECT 1 FROM property.cgrant_milestone WHERE award_id=$1 AND status='paid'`, [id])).rowCount) throw new BadRequestException('Money has been paid on this award, so it is acquitted rather than cancelled.');
      await c.query(`UPDATE property.cgrant_award SET status='cancelled' WHERE id=$1`, [id]);
      await c.query(`UPDATE property.cgrant_milestone SET status='cancelled' WHERE award_id=$1`, [id]);
      if (w.grant_award_id) await c.query(`UPDATE property.grant_award SET status='cancelled' WHERE id=$1`, [w.grant_award_id]);
      await c.query(`INSERT INTO property.cgrant_event (application_id, kind, note, by_user) VALUES ($1,'cancelled',$2,$3)`, [w.application_id, `Award cancelled: ${text(reason, 300)}`, actor.id]);
    });
    return this.award(council, id);
  }

  /**
   * The round's money: budget, committed, paid, refunds raised and available,
   * overall and by category, and whether the round agrees with the Grants
   * register and the bills it raised.
   */
  async budget(council: string, roundId: string) {
    const r = (await this.tenant.query<any>(council, `SELECT id, name, total_budget FROM property.cgrant_round WHERE id=$1`, [UUID.test(String(roundId)) ? roundId : null]))[0];
    if (!r) throw new NotFoundException('That round was not found.');
    const t = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(w.amount) FILTER (WHERE w.status <> 'cancelled'),0) AS committed,
              COALESCE((SELECT sum(m.amount) FROM property.cgrant_milestone m JOIN property.cgrant_award w2 ON w2.id=m.award_id JOIN property.cgrant_application a2 ON a2.id=w2.application_id WHERE a2.round_id=$1 AND m.status='paid'),0) AS paid,
              COALESCE((SELECT sum(rp.unspent_amount) FROM property.cgrant_report rp JOIN property.cgrant_award w3 ON w3.id=rp.award_id JOIN property.cgrant_application a3 ON a3.id=w3.application_id WHERE a3.round_id=$1 AND rp.refund_invoice_id IS NOT NULL),0) AS refunds,
              COALESCE((SELECT sum(gt.amount) FROM property.grant_transaction gt JOIN property.cgrant_award w4 ON w4.grant_award_id=gt.grant_id JOIN property.cgrant_application a4 ON a4.id=w4.application_id WHERE a4.round_id=$1 AND gt.txn_type='expenditure'),0) AS register_paid,
              COALESCE((SELECT sum(i.total) FROM property.ap_invoice i JOIN property.cgrant_milestone m ON m.ap_invoice_id=i.id JOIN property.cgrant_award w5 ON w5.id=m.award_id JOIN property.cgrant_application a5 ON a5.id=w5.application_id WHERE a5.round_id=$1),0) AS bills
         FROM property.cgrant_award w JOIN property.cgrant_application a ON a.id=w.application_id WHERE a.round_id=$1`, [roundId]))[0];
    const byCategory = await this.tenant.query<any>(council,
      `SELECT c.id, c.name, c.budget, COALESCE(sum(w.amount) FILTER (WHERE w.status <> 'cancelled'),0) AS committed
         FROM property.cgrant_round_category c LEFT JOIN property.cgrant_application a ON a.category_id=c.id LEFT JOIN property.cgrant_award w ON w.application_id=a.id
        WHERE c.round_id=$1 GROUP BY c.id, c.name, c.budget, c.sort_order ORDER BY c.sort_order`, [roundId]);
    const n = (x: any) => round2(Number(x));
    return {
      round: r.name, totalBudget: n(r.total_budget), committed: n(t.committed), available: n(Number(r.total_budget) - Number(t.committed)), paid: n(t.paid), refundsRaised: n(t.refunds),
      netCost: n(Number(t.paid) - Number(t.refunds)), registerPaid: n(t.register_paid), bills: n(t.bills),
      reconciles: Math.abs(Number(t.paid) - Number(t.register_paid)) < 0.01 && Math.abs(Number(t.paid) - Number(t.bills)) < 0.01,
      byCategory: byCategory.map((c: any) => ({ id: c.id, name: c.name, budget: n(c.budget), committed: n(c.committed), available: n(Number(c.budget) - Number(c.committed)) })),
    };
  }

  /** The journal lines for reconciliation to the council's finance system: every payment and refund, with its document and account. */
  async journal(council: string, roundId?: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT * FROM (
         SELECT m.paid_at::date AS date, 'Payment' AS kind, m.bill_number AS document, w.reference AS award, o.name AS organisation, p.expense_account_code AS account, m.amount AS debit, 0::numeric AS credit, r.name AS round
           FROM property.cgrant_milestone m JOIN property.cgrant_award w ON w.id=m.award_id JOIN property.cgrant_application a ON a.id=w.application_id
           JOIN property.community_organisation o ON o.id=a.organisation_id JOIN property.cgrant_round r ON r.id=a.round_id JOIN property.cgrant_program p ON p.id=r.program_id
          WHERE m.status='paid' AND ($1::uuid IS NULL OR r.id=$1)
         UNION ALL
         SELECT rp.reviewed_at::date, 'Refund', rp.refund_invoice_number, w.reference, o.name, p.expense_account_code, 0, rp.unspent_amount, r.name
           FROM property.cgrant_report rp JOIN property.cgrant_award w ON w.id=rp.award_id JOIN property.cgrant_application a ON a.id=w.application_id
           JOIN property.community_organisation o ON o.id=a.organisation_id JOIN property.cgrant_round r ON r.id=a.round_id JOIN property.cgrant_program p ON p.id=r.program_id
          WHERE rp.refund_invoice_id IS NOT NULL AND ($1::uuid IS NULL OR r.id=$1)) x ORDER BY date, document`, [roundId && UUID.test(roundId) ? roundId : null]);
    const cell = (v: any) => { const s = v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    return ['Date,Kind,Document,Award,Organisation,Round,Account,Debit,Credit', ...rows.map((r) => [r.date, r.kind, r.document, r.award, r.organisation, r.round, r.account, Number(r.debit).toFixed(2), Number(r.credit).toFixed(2)].map(cell).join(','))].join('\r\n') + '\r\n';
  }
}

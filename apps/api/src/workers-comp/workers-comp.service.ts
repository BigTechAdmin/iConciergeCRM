import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * WORKERS COMPENSATION (build 19b).
 *
 * The fifth Norfolk Island build-out: the council-run scheme. Employers are
 * registered and rated by industry; each policy year an employer pays a deposit
 * premium on its estimated wages, then declares the actual wages once the year
 * ends and the premium is adjusted (more to pay, or a credit). Injured workers'
 * claims are lodged against the employer's policy for the year of the injury,
 * accepted or declined by an officer, and payments are recorded on them.
 *
 * THE RULES THIS HOLDS TO
 *   - A policy year runs 1 July to 30 June and is written 2026-27.
 *   - The premium is the wages times the industry's rate for that year, but
 *     never less than the minimum premium. Every rate and figure is the
 *     council's to set and confirm; nothing unconfirmed is used.
 *   - Wages are declared once, after the year ends. The adjustment is the final
 *     premium less the deposit: more to pay is invoiced, an overpayment is
 *     credited to the employer's account.
 *   - A claim needs a policy covering the date of injury. A claim lodged later
 *     than the council's number of days says why. A declined claim says why,
 *     and payments are made only on an accepted claim.
 *   - A resident sees their own employer registrations and policies, and their
 *     own claims as a worker. An employer sees who has claimed and the status,
 *     never the injury or the payments, which are the worker's.
 * ===========================================================================*/

const trim = (v: any, max = 200): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asYmd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? ymd(v) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const addDays = (iso: string, n: number) => { const [y, m, d] = iso.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
const daysBetween = (a: string, b: string) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000);
/** The policy year a date falls in: 1 July to 30 June, written 2026-27. */
export const yearOf = (iso: string) => { const y = +iso.slice(0, 4), m = +iso.slice(5, 7); const s = m >= 7 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
export const yearStart = (py: string) => `${py.slice(0, 4)}-07-01`;
export const yearEnd = (py: string) => `${+py.slice(0, 4) + 1}-06-30`;
const validYear = (py: any) => typeof py === 'string' && /^\d{4}-\d{2}$/.test(py) && (+py.slice(0, 4) + 1) % 100 === +py.slice(5, 7);
const money = (v: any, what: string) => { const n = Number(v); if (v === '' || v == null || !Number.isFinite(n) || n < 0) throw new BadRequestException(`Give the ${what} (0 or more).`); return r2(n); };
export const PAYMENT_KINDS: Record<string, string> = { weekly: 'Weekly payment', medical: 'Medical and treatment', lump_sum: 'Lump sum', other: 'Other cost' };

@Injectable()
export class WorkersCompService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService) {}

  // ---- industries, rates and settings -----------------------------------------
  async industries(council: string) {
    return this.tenant.query<any>(council, `SELECT code, label FROM property.wc_industry WHERE is_active ORDER BY label`);
  }
  async rates(council: string, policyYear: string) {
    if (!validYear(policyYear)) throw new BadRequestException('A policy year is written like 2026-27.');
    const rows = await this.tenant.query<any>(council,
      `SELECT i.code AS "industryCode", i.label, r.rate_pct AS "ratePct", r.confirmed_at AS "confirmedAt"
         FROM property.wc_industry i LEFT JOIN property.wc_rate r ON r.industry_code=i.code AND r.policy_year=$1 WHERE i.is_active ORDER BY i.label`, [policyYear]);
    return rows.map((r) => ({ ...r, policyYear, ratePct: r.ratePct == null ? null : Number(r.ratePct), confirmed: !!r.confirmedAt }));
  }
  async saveRate(council: string, user: string | null, policyYear: string, industryCode: string, dto: any) {
    if (!validYear(policyYear)) throw new BadRequestException('A policy year is written like 2026-27.');
    const pct = dto?.ratePct === '' || dto?.ratePct == null ? null : Number(dto.ratePct);
    if (pct != null && (!Number.isFinite(pct) || pct < 0 || pct > 50)) throw new BadRequestException('A rate is a percentage of wages, 0 to 50.');
    const ind = (await this.tenant.query<any>(council, `SELECT 1 FROM property.wc_industry WHERE code=$1`, [industryCode]))[0];
    if (!ind) throw new NotFoundException('That is not one of the industries.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.wc_rate (policy_year, industry_code, rate_pct) VALUES ($1,$2,$3)
       ON CONFLICT (policy_year, industry_code) DO UPDATE SET rate_pct=EXCLUDED.rate_pct,
         confirmed_at = CASE WHEN property.wc_rate.rate_pct IS DISTINCT FROM EXCLUDED.rate_pct THEN NULL ELSE property.wc_rate.confirmed_at END,
         confirmed_by = CASE WHEN property.wc_rate.rate_pct IS DISTINCT FROM EXCLUDED.rate_pct THEN NULL ELSE property.wc_rate.confirmed_by END, updated_at=now()`, [policyYear, industryCode, pct]));
    return this.rates(council, policyYear);
  }
  async confirmRate(council: string, user: string | null, policyYear: string, industryCode: string) {
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.wc_rate SET confirmed_at=now(), confirmed_by=$3, updated_at=now() WHERE policy_year=$1 AND industry_code=$2 AND rate_pct IS NOT NULL RETURNING id`, [policyYear, industryCode, user]));
    if (!r.rowCount) throw new BadRequestException('Set the rate before confirming it.');
    return this.rates(council, policyYear);
  }
  async settings(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT code, label, amount, confirmed_at AS "confirmedAt" FROM property.wc_setting ORDER BY code`);
    return rows.map((r) => ({ ...r, amount: r.amount == null ? null : Number(r.amount), confirmed: !!r.confirmedAt }));
  }
  async saveSetting(council: string, user: string | null, code: string, dto: any) {
    const amount = dto?.amount === '' || dto?.amount == null ? null : Number(dto.amount);
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) throw new BadRequestException('The amount is 0 or more.');
    if (code.endsWith('_days') && amount != null && (!Number.isInteger(amount) || amount < 1)) throw new BadRequestException('A number of days is a whole number, 1 or more.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.wc_setting SET amount=$2,
              confirmed_at = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_at END,
              confirmed_by = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_by END, updated_at=now()
        WHERE code=$1 RETURNING code`, [code, amount]));
    if (!r.rowCount) throw new NotFoundException('That is not one of these settings.');
    return this.settings(council);
  }
  async confirmSetting(council: string, user: string | null, code: string) {
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.wc_setting SET confirmed_at=now(), confirmed_by=$2, updated_at=now() WHERE code=$1 AND amount IS NOT NULL RETURNING code`, [code, user]));
    if (!r.rowCount) throw new BadRequestException('Set it before confirming it.');
    return this.settings(council);
  }
  private async setting(council: string, code: string, what: string) {
    const s = (await this.tenant.query<any>(council, `SELECT amount, confirmed_at FROM property.wc_setting WHERE code=$1`, [code]))[0];
    if (!s || !s.confirmed_at) throw new BadRequestException(`The council has not confirmed the ${what} yet.`);
    return Number(s.amount);
  }
  private async rateFor(council: string, policyYear: string, industryCode: string) {
    const r = (await this.tenant.query<any>(council, `SELECT r.rate_pct, r.confirmed_at, i.label FROM property.wc_industry i LEFT JOIN property.wc_rate r ON r.industry_code=i.code AND r.policy_year=$1 WHERE i.code=$2`, [policyYear, industryCode]))[0];
    if (!r || r.rate_pct == null || !r.confirmed_at) throw new BadRequestException(`The council has not confirmed the ${policyYear} rate for ${r?.label?.toLowerCase() || 'this industry'} yet.`);
    return Number(r.rate_pct);
  }
  private async debtorFor(council: string, user: string | null, customerId: string | null, name: string) {
    if (!customerId) return null;
    let debtor = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [customerId]))[0]?.id;
    if (!debtor) {
      const cust = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]))[0];
      debtor = (await this.ar.saveDebtor(council, user, { name: cust?.full_name || name, email: cust?.email || null, phone: cust?.phone || null, customerId })).id;
    }
    return debtor as string;
  }
  private async invoice(council: string, user: string | null, customerId: string | null, name: string, label: string, amount: number) {
    const debtor = await this.debtorFor(council, user, customerId, name);
    if (!debtor || amount <= 0.005) return null;
    const inv = await this.ar.createInvoice(council, user, { debtorId: debtor, description: label, lines: [{ description: label, quantity: 1, unitPrice: r2(amount), taxable: false }] });
    return { id: inv.id as string, number: (inv.invoiceNumber || null) as string | null };
  }

  // ---- employers --------------------------------------------------------------
  private static empCols = `e.id, e.employer_number AS "employerNumber", e.customer_id AS "customerId", e.employer_name AS "employerName", e.abn, e.industry_code AS "industryCode",
    i.label AS industry, e.address, e.status, e.registered_on AS "registeredOn", e.ceased_on AS "ceasedOn", e.status_note AS "statusNote"`;
  async listEmployers(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ${WorkersCompService.empCols},
              (SELECT count(*)::int FROM property.wc_claim c WHERE c.employer_id=e.id AND c.status IN ('lodged','accepted')) AS "openClaims"
         FROM property.wc_employer e JOIN property.wc_industry i ON i.code=e.industry_code ORDER BY e.employer_name LIMIT 2000`);
    return rows.map((r) => ({ ...r, registeredOn: asYmd(r.registeredOn), ceasedOn: asYmd(r.ceasedOn) }));
  }
  async getEmployer(council: string, id: string) {
    const e = (await this.tenant.query<any>(council, `SELECT ${WorkersCompService.empCols} FROM property.wc_employer e JOIN property.wc_industry i ON i.code=e.industry_code WHERE e.id=$1`, [id]))[0];
    if (!e) throw new NotFoundException('That employer is not registered in the scheme.');
    const policies = await this.policiesFor(council, id);
    const claims = await this.tenant.query<any>(council, `SELECT id, claim_number AS "claimNumber", worker_name AS "workerName", injury_date AS "injuryDate", status FROM property.wc_claim WHERE employer_id=$1 ORDER BY injury_date DESC`, [id]);
    return { ...e, registeredOn: asYmd(e.registeredOn), ceasedOn: asYmd(e.ceasedOn), policies, claims: claims.map((c: any) => ({ ...c, injuryDate: asYmd(c.injuryDate) })) };
  }
  async registerEmployer(council: string, user: string | null, dto: any) {
    const industry = trim(dto?.industryCode, 40);
    if (!industry || !(await this.tenant.query<any>(council, `SELECT 1 FROM property.wc_industry WHERE code=$1 AND is_active`, [industry]))[0]) throw new BadRequestException('Choose the industry the employer is rated in.');
    let name = trim(dto?.employerName, 160);
    if (dto?.customerId && !name) name = (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [dto.customerId]))[0]?.full_name || null;
    if (!name) throw new BadRequestException('Name the employer.');
    const abn = trim(dto?.abn, 20)?.replace(/\s+/g, '') || null;
    if (abn && !/^\d{11}$/.test(abn)) throw new BadRequestException('An ABN is 11 digits.');
    if (abn && (await this.tenant.query<any>(council, `SELECT 1 FROM property.wc_employer WHERE abn=$1 AND status='registered'`, [abn]))[0]) throw new BadRequestException('An employer with that ABN is already registered in the scheme.');
    const id = await this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('WC_EMPLOYER') AS v`)).rows[0].v;
      return (await c.query(`INSERT INTO property.wc_employer (employer_number, customer_id, employer_name, abn, industry_code, address, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [num, dto?.customerId || null, name, abn, industry, trim(dto?.address, 200), user])).rows[0].id;
    });
    return this.getEmployer(council, id);
  }
  async setEmployerStatus(council: string, user: string | null, id: string, dto: any) {
    const status = ['ceased', 'cancelled', 'registered'].includes(dto?.status) ? dto.status : null;
    if (!status) throw new BadRequestException('Choose ceased, cancelled or registered.');
    const note = trim(dto?.note, 500);
    if (status !== 'registered' && !note) throw new BadRequestException('Give the reason.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.wc_employer SET status=$2, status_note=$3, ceased_on = CASE WHEN $2='registered' THEN NULL ELSE current_date END, updated_at=now() WHERE id=$1 RETURNING id`, [id, status, status === 'registered' ? null : note]));
    if (!r.rowCount) throw new NotFoundException('That employer is not registered in the scheme.');
    return this.getEmployer(council, id);
  }

  // ---- policy years -----------------------------------------------------------
  private async policiesFor(council: string, employerId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT id, policy_year AS "policyYear", rate_pct AS "ratePct", estimated_wages AS "estimatedWages", estimated_workers AS "estimatedWorkers", deposit_premium AS "depositPremium",
              declared_wages AS "declaredWages", declared_workers AS "declaredWorkers", declared_on AS "declaredOn", declared_in_app AS "declaredInApp", final_premium AS "finalPremium",
              adjustment, adjustment_ref AS "adjustmentRef", status FROM property.wc_policy WHERE employer_id=$1 ORDER BY policy_year DESC`, [employerId]);
    const declareDays = (await this.tenant.query<any>(council, `SELECT amount FROM property.wc_setting WHERE code='declare_days' AND confirmed_at IS NOT NULL`))[0]?.amount;
    const today = ymd(new Date());
    const num = (v: any) => (v == null ? null : Number(v));
    return rows.map((p: any) => {
      const end = yearEnd(p.policyYear); const by = declareDays != null ? addDays(end, Number(declareDays)) : null;
      return { ...p, ratePct: Number(p.ratePct), estimatedWages: Number(p.estimatedWages), depositPremium: Number(p.depositPremium), declaredWages: num(p.declaredWages), finalPremium: num(p.finalPremium), adjustment: num(p.adjustment),
        declaredOn: asYmd(p.declaredOn), yearEnds: end, declareBy: by, canDeclare: p.status === 'open' && today > end, declarationOverdue: p.status === 'open' && !!by && today > by };
    });
  }
  async openPolicy(council: string, user: string | null, employerId: string, dto: any) {
    const e = await this.getEmployer(council, employerId);
    if (e.status !== 'registered') throw new BadRequestException(`A ${e.status} employer does not open a policy year.`);
    const py = dto?.policyYear || yearOf(ymd(new Date()));
    if (!validYear(py)) throw new BadRequestException('A policy year is written like 2026-27.');
    if (e.policies.some((p: any) => p.policyYear === py)) throw new BadRequestException(`${e.employerName} already has a policy for ${py}.`);
    const wages = money(dto?.estimatedWages, 'estimated wages for the year');
    const workers = dto?.estimatedWorkers == null || dto?.estimatedWorkers === '' ? null : Math.max(0, Math.round(Number(dto.estimatedWorkers)));
    const rate = await this.rateFor(council, py, e.industryCode);
    const min = await this.setting(council, 'min_premium', 'minimum premium');
    const deposit = r2(Math.max(min, (wages * rate) / 100));
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.wc_policy (employer_id, policy_year, industry_code, rate_pct, estimated_wages, estimated_workers, deposit_premium, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [employerId, py, e.industryCode, rate, wages, workers, deposit, user])).rows[0].id);
    const inv = await this.invoice(council, user, e.customerId, e.employerName, `Workers compensation deposit premium ${py}, ${e.employerNumber}`, deposit);
    if (inv) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.wc_policy SET deposit_invoice_id=$2 WHERE id=$1`, [id, inv.id]));
    return (await this.policiesFor(council, employerId)).find((p: any) => p.id === id);
  }
  /** Declare the actual wages once the year has ended, and adjust the premium. */
  async declareWages(council: string, user: string | null, policyId: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const p = (await this.tenant.query<any>(council, `SELECT p.*, e.customer_id AS emp_customer, e.employer_name, e.employer_number FROM property.wc_policy p JOIN property.wc_employer e ON e.id=p.employer_id WHERE p.id=$1`, [policyId]))[0];
    if (!p) throw new NotFoundException('That policy is not in the scheme.');
    if (opts.residentCustomerId && p.emp_customer !== opts.residentCustomerId) throw new ForbiddenException('That policy is not one of yours.');
    if (p.status !== 'open') throw new BadRequestException(`The wages for ${p.policy_year} have already been declared.`);
    const end = yearEnd(p.policy_year);
    if (ymd(new Date()) <= end) throw new BadRequestException(`The wages for ${p.policy_year} are declared once the year ends on ${end}.`);
    const wages = money(dto?.declaredWages, 'actual wages paid in the year');
    const workers = dto?.declaredWorkers == null || dto?.declaredWorkers === '' ? null : Math.max(0, Math.round(Number(dto.declaredWorkers)));
    const min = await this.setting(council, 'min_premium', 'minimum premium');
    const final = r2(Math.max(min, (wages * Number(p.rate_pct)) / 100));
    const adj = r2(final - Number(p.deposit_premium));
    let ref: string | null = null;
    if (adj > 0.005) {
      const inv = await this.invoice(council, user, p.emp_customer, p.employer_name, `Workers compensation premium adjustment ${p.policy_year}, ${p.employer_number}`, adj);
      ref = inv ? `Invoice ${inv.number || inv.id}` : null;
    } else if (adj < -0.005) {
      const debtor = await this.debtorFor(council, user, p.emp_customer, p.employer_name);
      if (debtor) {
        const cn = await this.ar.createCreditNote(council, user, { debtorId: debtor, amount: -adj, invoiceId: p.deposit_invoice_id || undefined, taxable: false, reason: `Workers compensation premium adjustment ${p.policy_year}, ${p.employer_number}` });
        ref = `Credit ${cn.creditNumber}`;
      }
    }
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.wc_policy SET declared_wages=$2, declared_workers=$3, declared_on=current_date, declared_in_app=$4, final_premium=$5, adjustment=$6, adjustment_ref=$7, status='adjusted', updated_at=now() WHERE id=$1`,
      [policyId, wages, workers, !!opts.residentCustomerId, final, adj, ref]));
    return (await this.policiesFor(council, p.employer_id)).find((x: any) => x.id === policyId);
  }
  /** Open policies whose year has ended and whose wages are not declared. */
  async due(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT p.employer_id FROM property.wc_policy p WHERE p.status='open' GROUP BY p.employer_id`);
    const out: any[] = [];
    for (const { employer_id } of rows) {
      const e = await this.getEmployer(council, employer_id);
      for (const p of e.policies) if (p.canDeclare) out.push({ employerId: e.id, employerName: e.employerName, employerNumber: e.employerNumber, policyId: p.id, policyYear: p.policyYear, declareBy: p.declareBy, overdue: p.declarationOverdue });
    }
    return out.sort((a, b) => String(a.declareBy || '').localeCompare(String(b.declareBy || '')));
  }

  // ---- claims -----------------------------------------------------------------
  async listClaims(council: string, status?: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT c.id, c.claim_number AS "claimNumber", c.worker_name AS "workerName", c.injury_date AS "injuryDate", c.status, c.lodged_in_app AS "lodgedInApp", e.employer_name AS "employerName",
              (SELECT coalesce(sum(amount),0) FROM property.wc_payment p WHERE p.claim_id=c.id) AS paid
         FROM property.wc_claim c JOIN property.wc_employer e ON e.id=c.employer_id
        WHERE ($1::text IS NULL OR c.status=$1::text) ORDER BY (c.status='lodged') DESC, c.injury_date DESC LIMIT 2000`,
      [status && ['lodged', 'accepted', 'declined', 'closed'].includes(status) ? status : null]);
    return rows.map((r) => ({ ...r, injuryDate: asYmd(r.injuryDate), paid: Number(r.paid) }));
  }
  async getClaim(council: string, id: string) {
    const c = (await this.tenant.query<any>(council,
      `SELECT c.id, c.claim_number AS "claimNumber", c.employer_id AS "employerId", e.employer_name AS "employerName", e.customer_id AS "employerCustomerId", p.policy_year AS "policyYear",
              c.worker_customer_id AS "workerCustomerId", c.worker_name AS "workerName", c.injury_date AS "injuryDate", c.injury, c.late_reason AS "lateReason", c.status,
              c.decision_note AS "decisionNote", c.decided_on AS "decidedOn", c.closed_on AS "closedOn", c.lodged_in_app AS "lodgedInApp", c.created_at AS "lodgedAt"
         FROM property.wc_claim c JOIN property.wc_employer e ON e.id=c.employer_id JOIN property.wc_policy p ON p.id=c.policy_id WHERE c.id=$1`, [id]))[0];
    if (!c) throw new NotFoundException('That claim is not in the scheme.');
    const payments = await this.tenant.query<any>(council, `SELECT id, kind, period_from AS "periodFrom", period_to AS "periodTo", amount, paid_on AS "paidOn", payee, reference FROM property.wc_payment WHERE claim_id=$1 ORDER BY paid_on, created_at`, [id]);
    const ps = payments.map((p: any) => ({ ...p, kindLabel: PAYMENT_KINDS[p.kind], amount: Number(p.amount), periodFrom: asYmd(p.periodFrom), periodTo: asYmd(p.periodTo), paidOn: asYmd(p.paidOn) }));
    return { ...c, injuryDate: asYmd(c.injuryDate), decidedOn: asYmd(c.decidedOn), closedOn: asYmd(c.closedOn), payments: ps, paid: r2(ps.reduce((a: number, p: any) => a + p.amount, 0)) };
  }
  async lodgeClaim(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    // Staff choose the employer; a worker gives the employer's ABN or scheme number (on their payslip or the
    // workplace notice), so the app never lists employers, some of whom are people trading in their own name.
    const ref = trim(dto?.employerRef, 40)?.replace(/\s+/g, '').toUpperCase() || null;
    const e = opts.residentCustomerId
      ? (ref ? (await this.tenant.query<any>(council, `SELECT id, employer_name FROM property.wc_employer WHERE abn=$1 OR upper(employer_number)=$1 ORDER BY (status='registered') DESC LIMIT 1`, [ref]))[0] : null)
      : (await this.tenant.query<any>(council, `SELECT id, employer_name FROM property.wc_employer WHERE id::text=$1`, [String(dto?.employerId || '')]))[0];
    if (!e) throw new BadRequestException(opts.residentCustomerId ? 'No employer in the scheme has that ABN or employer number. Check your payslip, or ask your employer.' : 'Choose the employer the worker was working for.');
    const on = asYmd(dto?.injuryDate);
    const today = ymd(new Date());
    if (!on || on > today) throw new BadRequestException('Give the date of the injury (not in the future).');
    const injury = trim(dto?.injury, 2000);
    if (!injury) throw new BadRequestException('Say what happened and the injury.');
    const py = yearOf(on);
    const pol = (await this.tenant.query<any>(council, `SELECT id FROM property.wc_policy WHERE employer_id=$1 AND policy_year=$2`, [e.id, py]))[0];
    if (!pol) throw new BadRequestException(opts.residentCustomerId ? `That employer has no policy recorded for ${py}, the year of the injury. Please speak to the council.` : `${e.employer_name} has no policy for ${py}, the year of the injury.`);
    const claimDays = await this.setting(council, 'claim_days', 'number of days to lodge a claim');
    const late = daysBetween(on, today) > claimDays;
    const lateReason = trim(dto?.lateReason, 1000);
    if (late && !lateReason) throw new BadRequestException(`The injury was more than ${claimDays} days ago, so say why the claim is being lodged now.`);
    const workerId = opts.residentCustomerId || dto?.workerCustomerId || null;
    let worker = opts.residentCustomerId ? null : trim(dto?.workerName, 160);
    if (workerId && !worker) worker = (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [workerId]))[0]?.full_name || null;
    if (!worker) throw new BadRequestException('Name the injured worker.');
    const id = await this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('WC_CLAIM') AS v`)).rows[0].v;
      return (await c.query(`INSERT INTO property.wc_claim (claim_number, employer_id, policy_id, worker_customer_id, worker_name, injury_date, injury, late_reason, lodged_in_app, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [num, e.id, pol.id, workerId, worker, on, injury, late ? lateReason : null, !!opts.residentCustomerId, user])).rows[0].id;
    });
    return this.getClaim(council, id);
  }
  async decideClaim(council: string, user: string | null, id: string, dto: any) {
    const c = await this.getClaim(council, id);
    if (c.status !== 'lodged') throw new BadRequestException('This claim has already been decided.');
    const decision = dto?.decision === 'accept' ? 'accepted' : dto?.decision === 'decline' ? 'declined' : null;
    if (!decision) throw new BadRequestException('Accept or decline the claim.');
    const note = trim(dto?.note, 1000);
    if (decision === 'declined' && !note) throw new BadRequestException('Say why the claim is declined. The worker is told.');
    await this.tenant.withUser(council, user, (q) => q.query(`UPDATE property.wc_claim SET status=$2, decision_note=$3, decided_on=current_date, updated_at=now() WHERE id=$1`, [id, decision, note]));
    return this.getClaim(council, id);
  }
  async addPayment(council: string, user: string | null, id: string, dto: any) {
    const c = await this.getClaim(council, id);
    if (c.status !== 'accepted') throw new BadRequestException('Payments are made only on an accepted claim.');
    const kind = PAYMENT_KINDS[dto?.kind] ? dto.kind : null;
    if (!kind) throw new BadRequestException('Choose the kind of payment.');
    const amount = Number(dto?.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Give the amount paid.');
    const from = asYmd(dto?.periodFrom), to = asYmd(dto?.periodTo);
    if (kind === 'weekly' && (!from || !to || to < from)) throw new BadRequestException('A weekly payment gives the period it covers.');
    if (from && from < c.injuryDate) throw new BadRequestException('A payment does not cover time before the injury.');
    const payee = trim(dto?.payee, 160) || c.workerName;
    await this.tenant.withUser(council, user, (q) => q.query(`INSERT INTO property.wc_payment (claim_id, kind, period_from, period_to, amount, paid_on, payee, reference, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, kind, from, to, r2(amount), asYmd(dto?.paidOn) || ymd(new Date()), payee, trim(dto?.reference, 80), user]));
    return this.getClaim(council, id);
  }
  async closeClaim(council: string, user: string | null, id: string, dto: any) {
    const note = trim(dto?.note, 1000);
    if (!note) throw new BadRequestException('Say why the claim is closed.');
    const r = await this.tenant.withUser(council, user, (q) => q.query(`UPDATE property.wc_claim SET status='closed', closed_on=current_date, decision_note = coalesce(decision_note || E'\\n', '') || $2, updated_at=now() WHERE id=$1 AND status='accepted' RETURNING id`, [id, note]));
    if (!r.rowCount) throw new BadRequestException('Only an accepted claim is closed.');
    return this.getClaim(council, id);
  }

  async dashboard(council: string) {
    const d = (await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.wc_employer WHERE status='registered') AS employers,
              (SELECT count(*)::int FROM property.wc_claim WHERE status='lodged') AS "claimsWaiting",
              (SELECT count(*)::int FROM property.wc_claim WHERE status='accepted') AS "claimsOpen",
              (SELECT coalesce(sum(amount),0) FROM property.wc_payment WHERE paid_on >= date_trunc('year', current_date)) AS "paidThisYear",
              (SELECT count(*)::int FROM property.wc_setting WHERE confirmed_at IS NULL) AS "unconfirmedSettings"`))[0];
    return { ...d, paidThisYear: Number(d.paidThisYear), declarationsDue: (await this.due(council)).length };
  }

  // ---- the resident's side ----------------------------------------------------
  async residentMine(council: string, customerId: string) {
    const emps = await this.tenant.query<any>(council, `SELECT id FROM property.wc_employer WHERE customer_id=$1 ORDER BY employer_name`, [customerId]);
    const employers: any[] = [];
    for (const { id } of emps) {
      const e = await this.getEmployer(council, id);
      employers.push({ id: e.id, employerNumber: e.employerNumber, employerName: e.employerName, industry: e.industry, status: e.status,
        policies: e.policies.map((p: any) => ({ id: p.id, policyYear: p.policyYear, estimatedWages: p.estimatedWages, depositPremium: p.depositPremium, declaredWages: p.declaredWages, finalPremium: p.finalPremium, adjustment: p.adjustment, status: p.status, yearEnds: p.yearEnds, declareBy: p.declareBy, canDeclare: p.canDeclare, declarationOverdue: p.declarationOverdue })),
        // An employer sees who has claimed and where the claim stands, never the injury or the payments.
        claims: e.claims.map((c: any) => ({ claimNumber: c.claimNumber, workerName: c.workerName, injuryDate: c.injuryDate, status: c.status })) });
    }
    const mine = await this.tenant.query<any>(council, `SELECT id FROM property.wc_claim WHERE worker_customer_id=$1 ORDER BY injury_date DESC`, [customerId]);
    const claims: any[] = [];
    for (const { id } of mine) {
      const c = await this.getClaim(council, id);
      claims.push({ id: c.id, claimNumber: c.claimNumber, employerName: c.employerName, injuryDate: c.injuryDate, injury: c.injury, status: c.status, decisionNote: c.decisionNote, decidedOn: c.decidedOn, closedOn: c.closedOn, paid: c.paid,
        payments: c.payments.map((p: any) => ({ kindLabel: p.kindLabel, periodFrom: p.periodFrom, periodTo: p.periodTo, amount: p.amount, paidOn: p.paidOn })) });
    }
    return { employers, claims };
  }
}

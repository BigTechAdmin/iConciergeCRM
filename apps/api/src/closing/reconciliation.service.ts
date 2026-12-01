import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';
import { ApService } from '../ap/ap.service';
import { AssetsService } from '../assets/assets.service';
import { RatesService } from '../rates/rates.service';
import { PaymentsService } from '../payments/payments.service';
import { ReservesService } from '../reserves/reserves.service';
import { hasPermission } from '../auth/auth.decorators';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * RECONCILIATIONS, MODULE BY MODULE, ON A SCHEDULE, SIGNED OFF
 *
 * Requirements list v0.1, Release 1, M05: WP03.02 (frequency per module and the
 * position as it stands), WP03.08 (native reconciliations, payroll and trust
 * among them), WP03.09 (a trial balance for every module). Migration 0347.
 *
 * ONE SOURCE OF TRUTH PER MODULE. Rates, debtors, creditors, receipts, assets
 * and reserves already reconcile themselves against their control accounts;
 * this service asks each the same question its own screen asks, so the
 * register and the module can never disagree. Payroll and trust had no
 * reconciliation at all; theirs are here.
 *
 * SIGNED OFF BY A SECOND PERSON. A reconciliation is prepared with the figures
 * as they stood and any difference explained, and signed off by somebody else
 * holding finance.reconcile. The database refuses the same person doing both.
 * ========================================================================== */

export type Position = {
  module: string; label: string; ledger: number; moduleBalance: number; difference: number;
  reconciled: boolean; basis: string; figures: Record<string, any>;
};

const FREQ_DAYS: Record<string, number> = { daily: 1, weekly: 7, fortnightly: 14, monthly: 31, quarterly: 92 };

@Injectable()
export class ReconciliationService {
  constructor(
    private readonly tenant: TenantService,
    private readonly ar: ArService,
    private readonly ap: ApService,
    private readonly assets: AssetsService,
    private readonly rates: RatesService,
    private readonly payments: PaymentsService,
    private readonly reserves: ReservesService,
  ) {}

  private async gl(council: string, code: string, sign: 'debit' | 'credit', extra = '') {
    const [r] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(${sign === 'debit' ? 'e.debit - e.credit' : 'e.credit - e.debit'}),0) AS v
         FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id
         JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft'
        WHERE a.code=$1 ${extra}`, [code]);
    return r2(r?.v);
  }

  /** The live position of one module. */
  async position(council: string, module: string): Promise<Position> {
    const [s] = await this.tenant.query<any>(council, `SELECT label, tolerance FROM property.recon_schedule WHERE module=$1`, [module]);
    if (!s) throw new NotFoundException('That module has no reconciliation.');
    const tol = Number(s.tolerance || 0);
    const make = (ledger: number, mod: number, basis: string, figures: any): Position => {
      const diff = r2(ledger - mod);
      return { module, label: s.label, ledger: r2(ledger), moduleBalance: r2(mod), difference: diff, reconciled: Math.abs(diff) <= tol + 0.005, basis, figures };
    };
    switch (module) {
      case 'rates': {
        const x: any = await this.rates.glReconciliation(council);
        return make(x.glDebtors, x.assessmentBalances, `${x.controlAccount} against the balances of active assessments`, x);
      }
      case 'ar': {
        const x: any = await this.ar.reconcile(council);
        return make(x.controlBalance, x.debtorBalances, 'Sundry Debtors Control (1210) against the debtor balances', x);
      }
      case 'ap': {
        const x: any = await this.ap.reconcile(council);
        return make(x.controlBalance, x.creditorBalances, 'Creditors Control (2100) against the creditor balances', x);
      }
      case 'payments': {
        const x: any = await this.payments.reconcile(council);
        return make(x.glBankMovement, x.registerNet, 'Bank movement from receipts and refunds against the receipt register', x);
      }
      case 'assets': {
        const x: any = await this.assets.reconcile(council);
        return make(x.glCarrying, x.registerCarrying, 'Fixed assets and work in progress, less depreciation, against the asset register', x);
      }
      case 'reserves': {
        const x: any = await this.reserves.reconciliation(council);
        return make(r2(x.external.glControl + x.internal.glControl), r2(x.external.registerClosing + x.internal.registerClosing),
          'Reserve accounts (3200, 3300) against the reserves register', x);
      }
      case 'payroll': return this.payrollPosition(council, make);
      case 'trust': return this.trustPosition(council, make);
      default: throw new NotFoundException('That module has no reconciliation.');
    }
  }

  /* Payroll: what the pay runs say against what the ledger says.
     Net Wages Payable (2520) holds what approved runs owe staff until each is
     paid, so its balance must equal the net of approved, unpaid runs. The wages
     expense the pay runs posted must equal their gross. */
  private async payrollPosition(council: string, make: (l: number, m: number, b: string, f: any) => Position) {
    const nwp = await this.gl(council, '2520', 'credit');
    const [unpaid] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(ps.net),0) AS net, count(DISTINCT r.id)::int AS runs
         FROM property.pay_run r JOIN property.payslip ps ON ps.pay_run_id=r.id WHERE r.status='approved'`);
    const [gross] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(ps.gross),0) AS gross, COALESCE(sum(ps.super_amount),0) AS super
         FROM property.pay_run r JOIN property.payslip ps ON ps.pay_run_id=r.id WHERE r.status IN ('approved','paid') AND r.journal_id IS NOT NULL`);
    const [posted] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.debit - e.credit) FILTER (WHERE a.code='5300'),0) AS gross,
              COALESCE(sum(e.debit - e.credit) FILTER (WHERE a.code='5310'),0) AS super
         FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id
        WHERE e.journal_id IN (SELECT journal_id FROM property.pay_run WHERE journal_id IS NOT NULL)`);
    const payg = await this.gl(council, '2210', 'credit');
    const figures = {
      netWagesPayable: nwp, unpaidRunsNet: r2(unpaid.net), unpaidRuns: unpaid.runs,
      grossPerPayRuns: r2(gross.gross), grossPostedToLedger: r2(posted.gross),
      superPerPayRuns: r2(gross.super), superPostedToLedger: r2(posted.super),
      paygWithholdingPayable: payg,
    };
    /* The headline is the liability; the expense comparison is reported beside
       it and counts as a difference too, so a run posted short is caught. */
    const expenseGap = r2((figures.grossPostedToLedger - figures.grossPerPayRuns) + (figures.superPostedToLedger - figures.superPerPayRuns));
    return make(r2(nwp + expenseGap), r2(unpaid.net), 'Net Wages Payable (2520) against approved, unpaid pay runs; wages and super posted against the pay runs', { ...figures, expenseDifference: expenseGap });
  }

  /* Trust: money the trust register says is held, against Bonds and Deposits
     Held (2500). A holding recorded but never banked, or a bond refunded in
     the ledger but not on the register, is the difference. */
  private async trustPosition(council: string, make: (l: number, m: number, b: string, f: any) => Position) {
    const held = await this.gl(council, '2500', 'credit');
    const [reg] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(amount + interest_amount - refunded_amount) FILTER (WHERE status='held'), 0) AS v, count(*) FILTER (WHERE status='held')::int AS n
         FROM property.trust_holding`);
    return make(held, r2(reg.v), 'Bonds and Deposits Held (2500) against money held on the trust register', { glBondsHeld: held, registerHeld: r2(reg.v), holdings: reg.n });
  }

  /** WP03.02: every module, its schedule, its position now, and when it was last signed off. */
  async dashboard(council: string) {
    const sched = await this.tenant.query<any>(council, `SELECT * FROM property.recon_schedule WHERE is_active ORDER BY sort_order, module`);
    const out: any[] = [];
    for (const s of sched) {
      let pos: Position | null = null; let error: string | null = null;
      try { pos = await this.position(council, s.module); } catch (e: any) { error = e?.message || String(e); }
      const [last] = await this.tenant.query<any>(council,
        `SELECT r.as_at AS "asAt", r.status, r.difference, r.signed_off_at AS "signedOffAt",
                (SELECT display_name FROM platform.app_user u WHERE u.id=r.prepared_by) AS "preparedBy",
                (SELECT display_name FROM platform.app_user u WHERE u.id=r.signed_off_by) AS "signedOffBy"
           FROM property.recon_signoff r WHERE r.module=$1 AND r.status='signed_off' ORDER BY r.as_at DESC, r.signed_off_at DESC LIMIT 1`, [s.module]);
      const [waiting] = await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.recon_signoff WHERE module=$1 AND status='prepared'`, [s.module]);
      const days = FREQ_DAYS[s.frequency] || 31;
      const due = last ? new Date(new Date(last.asAt).getTime() + days * 86400000) : null;
      const overdue = !last || (due != null && due.getTime() < Date.now() - 86400000);
      out.push({ module: s.module, label: s.label, frequency: s.frequency, tolerance: Number(s.tolerance), position: pos, error,
        lastSignedOff: last || null, nextDue: due ? due.toISOString().slice(0, 10) : null, overdue, awaitingSignOff: waiting.n });
    }
    return { modules: out, asAt: new Date().toISOString() };
  }

  async saveSchedule(council: string, user: string | null, module: string, dto: any) {
    const freq = dto.frequency === undefined ? undefined : String(dto.frequency);
    if (freq !== undefined && !FREQ_DAYS[freq]) throw new BadRequestException('A reconciliation is daily, weekly, fortnightly, monthly or quarterly.');
    const tol = dto.tolerance === undefined ? undefined : Number(dto.tolerance);
    if (tol !== undefined && (!Number.isFinite(tol) || tol < 0 || tol > 1000)) throw new BadRequestException('The tolerance is an amount between nothing and $1,000.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.recon_schedule SET frequency=COALESCE($2, frequency), tolerance=COALESCE($3, tolerance),
                is_active=COALESCE($4, is_active), updated_at=now() WHERE module=$1 RETURNING module`,
        [module, freq ?? null, tol ?? null, typeof dto.isActive === 'boolean' ? dto.isActive : null]);
      if (!r.rowCount) throw new NotFoundException('That module has no reconciliation.');
      return { module };
    });
  }

  /** Record a reconciliation with the figures as they stand now. */
  async prepare(council: string, user: string | null, module: string, dto: any) {
    if (!user) throw new ForbiddenException('A reconciliation is prepared by a signed-in officer.');
    const pos = await this.position(council, module);
    const explanation = String(dto.explanation || '').trim();
    if (pos.difference !== 0 && explanation.length < 5) {
      throw new BadRequestException(`The ledger and the module differ by ${pos.difference.toFixed(2)}. Explain the difference before recording the reconciliation.`);
    }
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.recon_signoff (module, as_at, ledger_balance, module_balance, difference, figures, explanation, prepared_by)
         VALUES ($1, COALESCE($2::date, current_date), $3, $4, $5, $6::jsonb, $7, $8) RETURNING id`,
        [module, dto.asAt || null, pos.ledger, pos.moduleBalance, pos.difference, JSON.stringify(pos.figures), explanation || null, user]);
      return { id: r.rows[0].id, ...pos };
    });
  }

  async signOff(council: string, user: string | null, perms: string[], id: string) {
    if (!hasPermission(perms, 'finance.reconcile')) throw new ForbiddenException('Signing off a reconciliation needs finance.reconcile.');
    return this.tenant.withUser(council, user, async (c) => {
      const [r] = (await c.query(`SELECT prepared_by, status FROM property.recon_signoff WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!r) throw new NotFoundException('That reconciliation is not in the register.');
      if (r.status === 'signed_off') throw new BadRequestException('That reconciliation is already signed off.');
      if (r.prepared_by === user) throw new ForbiddenException('The officer who prepared a reconciliation cannot also sign it off.');
      await c.query(`UPDATE property.recon_signoff SET status='signed_off', signed_off_by=$2, signed_off_at=now() WHERE id=$1`, [id, user]);
      return { id, status: 'signed_off' };
    });
  }

  async register(council: string, module?: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.module, s.label, r.as_at AS "asAt", r.ledger_balance AS "ledgerBalance", r.module_balance AS "moduleBalance",
              r.difference, r.explanation, r.status, r.prepared_at AS "preparedAt", r.signed_off_at AS "signedOffAt",
              (SELECT display_name FROM platform.app_user u WHERE u.id=r.prepared_by) AS "preparedBy",
              (SELECT display_name FROM platform.app_user u WHERE u.id=r.signed_off_by) AS "signedOffBy"
         FROM property.recon_signoff r JOIN property.recon_schedule s ON s.module=r.module
        WHERE ($1::text IS NULL OR r.module=$1) ORDER BY r.as_at DESC, r.prepared_at DESC LIMIT 1000`, [module || null]);
  }

  /* ---- WP03.09 A trial balance for every module ------------------------------
     A module's own trial balance: the balances it holds, by whoever holds them,
     totalled, beside the ledger account they should equal. */
  async moduleTrialBalance(council: string, module: string) {
    const T = (title: string, columns: Array<{ key: string; label: string; money?: boolean }>, rows: any[], ledger: number | null, ledgerLabel: string | null, total: number) =>
      ({ module, title, columns, rows, total: r2(total), ledger, ledgerLabel, difference: ledger == null ? null : r2(ledger - total) });
    switch (module) {
      case 'payroll': {
        const rows = await this.tenant.query<any>(council,
          `SELECT e.employee_number AS ref, e.first_name || ' ' || e.last_name AS name,
                  COALESCE(sum(ps.gross),0)::numeric(14,2) AS gross, COALESCE(sum(ps.deductions),0)::numeric(14,2) AS deductions,
                  COALESCE(sum(ps.super_amount),0)::numeric(14,2) AS super, COALESCE(sum(ps.net),0)::numeric(14,2) AS net,
                  COALESCE(sum(ps.net) FILTER (WHERE r.status='approved'),0)::numeric(14,2) AS unpaid
             FROM property.payslip ps JOIN property.pay_run r ON r.id=ps.pay_run_id JOIN property.employee e ON e.id=ps.employee_id
            WHERE r.status IN ('approved','paid')
              AND r.period_end >= (SELECT start_date FROM property.financial_year WHERE is_current LIMIT 1)
            GROUP BY e.id, e.employee_number, e.first_name, e.last_name ORDER BY e.employee_number`);
        const unpaid = rows.reduce((t: number, x: any) => t + Number(x.unpaid), 0);
        return T('Payroll trial balance, this financial year, by employee',
          [{ key: 'ref', label: 'Employee' }, { key: 'name', label: 'Name' }, { key: 'gross', label: 'Gross', money: true }, { key: 'deductions', label: 'Deductions', money: true },
           { key: 'super', label: 'Super', money: true }, { key: 'net', label: 'Net', money: true }, { key: 'unpaid', label: 'Approved, unpaid', money: true }],
          rows, await this.gl(council, '2520', 'credit'), 'Net Wages Payable (2520)', unpaid);
      }
      case 'trust': {
        const rows = await this.tenant.query<any>(council,
          `SELECT COALESCE(c.customer_number, '') AS ref, COALESCE(c.full_name, t.holder_name) AS name, count(*)::int AS holdings,
                  sum(t.amount + t.interest_amount - t.refunded_amount)::numeric(14,2) AS held
             FROM property.trust_holding t LEFT JOIN property.customer c ON c.id=t.customer_id
            WHERE t.status='held' GROUP BY 1, 2 ORDER BY 2`);
        const total = rows.reduce((t: number, x: any) => t + Number(x.held), 0);
        return T('Trust trial balance, money held, by whose it is',
          [{ key: 'ref', label: 'Customer' }, { key: 'name', label: 'Name' }, { key: 'holdings', label: 'Holdings' }, { key: 'held', label: 'Held', money: true }],
          rows, await this.gl(council, '2500', 'credit'), 'Bonds and Deposits Held (2500)', total);
      }
      case 'infringements': {
        const rows = await this.tenant.query<any>(council,
          `SELECT COALESCE(o.code::text, '') AS ref, COALESCE(o.short_title, 'Offence') AS name, count(*)::int AS notices,
                  COALESCE(sum(i.amount),0)::numeric(14,2) AS issued,
                  COALESCE(sum(i.amount) FILTER (WHERE i.paid_at IS NOT NULL),0)::numeric(14,2) AS paid,
                  COALESCE(sum(i.amount) FILTER (WHERE i.withdrawn_at IS NOT NULL OR i.cautioned_at IS NOT NULL),0)::numeric(14,2) AS cancelled,
                  COALESCE(sum(i.amount) FILTER (WHERE i.paid_at IS NULL AND i.withdrawn_at IS NULL AND i.cautioned_at IS NULL),0)::numeric(14,2) AS outstanding
             FROM property.infringement i LEFT JOIN property.offence o ON o.id=i.offence_id
            GROUP BY 1, 2 ORDER BY 1`);
        const total = rows.reduce((t: number, x: any) => t + Number(x.outstanding), 0);
        /* Infringements have no control account: a fine is income when paid,
           and an unpaid notice is enforced by the state, not carried as a
           debtor. The trial balance is the module's own, with no ledger column. */
        return T('Infringements trial balance, by offence',
          [{ key: 'ref', label: 'Offence' }, { key: 'name', label: 'Description' }, { key: 'notices', label: 'Notices' }, { key: 'issued', label: 'Issued', money: true },
           { key: 'paid', label: 'Paid', money: true }, { key: 'cancelled', label: 'Withdrawn or cautioned', money: true }, { key: 'outstanding', label: 'Outstanding', money: true }],
          rows, null, null, total);
      }
      case 'ar': {
        const rows = await this.tenant.query<any>(council, `SELECT debtor_number AS ref, name, balance::numeric(14,2) AS balance FROM property.ar_debtor WHERE abs(balance) > 0.004 ORDER BY debtor_number`);
        const total = rows.reduce((t: number, x: any) => t + Number(x.balance), 0);
        return T('Debtors trial balance', [{ key: 'ref', label: 'Debtor' }, { key: 'name', label: 'Name' }, { key: 'balance', label: 'Balance', money: true }], rows, await this.gl(council, '1210', 'debit'), 'Sundry Debtors Control (1210)', total);
      }
      case 'ap': {
        const rows = await this.tenant.query<any>(council, `SELECT creditor_number AS ref, name, balance::numeric(14,2) AS balance FROM property.ap_creditor WHERE abs(balance) > 0.004 ORDER BY creditor_number`);
        const total = rows.reduce((t: number, x: any) => t + Number(x.balance), 0);
        return T('Creditors trial balance', [{ key: 'ref', label: 'Creditor' }, { key: 'name', label: 'Name' }, { key: 'balance', label: 'Balance', money: true }], rows, await this.gl(council, '2100', 'credit'), 'Creditors Control (2100)', total);
      }
      case 'rates': {
        const rows = await this.tenant.query<any>(council,
          `SELECT COALESCE(rating_category, 'Uncategorised') AS ref, count(*)::int AS name, sum(balance)::numeric(14,2) AS balance
             FROM property.rate_assessment WHERE status='active' GROUP BY 1 ORDER BY 1`);
        const total = rows.reduce((t: number, x: any) => t + Number(x.balance), 0);
        const x: any = await this.rates.glReconciliation(council);
        return T('Rates trial balance, by rating category', [{ key: 'ref', label: 'Category' }, { key: 'name', label: 'Assessments' }, { key: 'balance', label: 'Balance', money: true }], rows, r2(x.glDebtors), x.controlAccount, total);
      }
      case 'assets': {
        const rows = await this.tenant.query<any>(council,
          `SELECT COALESCE(cl.name, 'Unclassified') AS ref, count(*)::int AS name, sum(a.acquisition_cost)::numeric(14,2) AS cost,
                  sum(a.accumulated_depreciation)::numeric(14,2) AS depreciation, sum(a.acquisition_cost - a.accumulated_depreciation)::numeric(14,2) AS carrying
             FROM property.asset a LEFT JOIN property.asset_class cl ON cl.id=a.class_id WHERE a.status<>'disposed' GROUP BY 1 ORDER BY 1`);
        const total = rows.reduce((t: number, x: any) => t + Number(x.carrying), 0);
        const x: any = await this.assets.reconcile(council);
        return T('Assets trial balance, by class', [{ key: 'ref', label: 'Class' }, { key: 'name', label: 'Assets' }, { key: 'cost', label: 'Cost', money: true }, { key: 'depreciation', label: 'Depreciation', money: true }, { key: 'carrying', label: 'Carrying', money: true }], rows, r2(x.glCarrying), 'Fixed assets less depreciation', total);
      }
      default: throw new NotFoundException('There is no trial balance for that module. The modules are payroll, trust, infringements, ar, ap, rates and assets.');
    }
  }

  async moduleTrialBalanceCsv(council: string, module: string) {
    const tb = await this.moduleTrialBalance(council, module);
    const cell = (v: any) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [tb.columns.map((c) => c.label), ...tb.rows.map((r: any) => tb.columns.map((c) => r[c.key]))];
    lines.push([]); lines.push(['Total', tb.total]);
    if (tb.ledger != null) { lines.push([tb.ledgerLabel, tb.ledger]); lines.push(['Difference', tb.difference]); }
    return { name: `trial-balance-${module}.csv`, body: '﻿' + lines.map((l) => l.map(cell).join(',')).join('\r\n') };
  }
}

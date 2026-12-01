import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { ReconciliationService } from './reconciliation.service';

/* =============================================================================
 * CLOSING A PERIOD, MODULE BY MODULE (WP03.05, WP03.06, WP03.14; migration 0346)
 *
 * A period is closed in one step, from one checklist, and each module then does
 * what the council has said it should:
 *
 *   close_with_period    closes, and nothing posts into it afterwards (AP,
 *                        purchasing, GST, payroll, rates, journals);
 *   open_until_rollover  stays open for backdated entries until the period is
 *                        rolled over (debtors, trust, assets, plant);
 *   auto_close           closes by itself once the period has ended, whether
 *                        or not anybody closes the period (infringements,
 *                        inventory).
 *
 * Modules marked check_balance are reconciled first. A difference is a
 * WARNING written on the close, never a block: a council must be able to close
 * the month with an explained difference, and what it cannot do is close it
 * without being told.
 *
 * Finance can post into a closed general ledger, assets or plant module with
 * finance.postclosed; that is checked where the posting happens
 * (FinanceService.assertModuleOpen), so no ledger can go round it.
 * ========================================================================== */

const RECON_FOR: Record<string, string> = { ap: 'ap', ar: 'ar', rates: 'rates', payroll: 'payroll', trust: 'trust', assets: 'assets' };
const BEHAVIOURS = ['close_with_period', 'open_until_rollover', 'auto_close'];

@Injectable()
export class PeriodControlService implements OnModuleInit {
  constructor(
    private readonly tenant: TenantService,
    private readonly recon: ReconciliationService,
    private readonly maintenance: MaintenanceService,
  ) {}

  onModuleInit() {
    this.maintenance.onCouncilTick('gl.autoCloseModules', async (council) => { await this.autoClose(council, null); });
  }

  rules(council: string) {
    return this.tenant.query(council,
      `SELECT module, label, behaviour, check_balance AS "checkBalance", finance_after_close AS "financeAfterClose"
         FROM property.gl_module_period_rule ORDER BY sort_order, module`);
  }

  async saveRule(council: string, user: string | null, module: string, dto: any) {
    if (dto.behaviour !== undefined && !BEHAVIOURS.includes(dto.behaviour)) {
      throw new BadRequestException('A module closes with the period, stays open until rollover, or closes by itself.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.gl_module_period_rule SET behaviour=COALESCE($2, behaviour), check_balance=COALESCE($3, check_balance),
                finance_after_close=COALESCE($4, finance_after_close), updated_at=now() WHERE module=$1 RETURNING module`,
        [module, dto.behaviour ?? null, typeof dto.checkBalance === 'boolean' ? dto.checkBalance : null,
         typeof dto.financeAfterClose === 'boolean' ? dto.financeAfterClose : null]);
      if (!r.rowCount) throw new NotFoundException('That is not a module the period close knows.');
      return { module };
    });
  }

  private async period(council: string, id: string) {
    const [p] = await this.tenant.query<any>(council,
      `SELECT p.id, p.name, p.period_no AS "periodNo", p.start_date AS "startDate", p.end_date AS "endDate", p.status,
              p.rolled_over_at AS "rolledOverAt", f.code AS "yearCode"
         FROM property.gl_period p JOIN property.financial_year f ON f.id=p.financial_year_id WHERE p.id=$1`, [id]);
    if (!p) throw new NotFoundException('That period does not exist.');
    return p;
  }

  /** Each module's status in a period, as a posting would see it. */
  async status(council: string, periodId: string) {
    const p = await this.period(council, periodId);
    const rows = await this.tenant.query<any>(council,
      `SELECT m.module, m.label, m.behaviour, m.check_balance AS "checkBalance", m.finance_after_close AS "financeAfterClose",
              COALESCE(pm.status, $2) AS status, pm.closed_at AS "closedAt", pm.warning,
              (SELECT display_name FROM platform.app_user u WHERE u.id=pm.closed_by) AS "closedBy"
         FROM property.gl_module_period_rule m
         LEFT JOIN property.gl_period_module pm ON pm.period_id=$1 AND pm.module=m.module
        ORDER BY m.sort_order, m.module`, [periodId, p.status]);
    return { period: p, modules: rows };
  }

  /** WP03.14: the one end-of-period checklist. */
  async checklist(council: string, periodId: string) {
    const p = await this.period(council, periodId);
    const items: Array<{ key: string; label: string; state: 'ok' | 'warning'; detail: string }> = [];
    const [drafts] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE status='draft' AND COALESCE(approval_status,'')<>'pending')::int AS drafts,
              count(*) FILTER (WHERE approval_status='pending')::int AS pending
         FROM property.gl_journal WHERE journal_date BETWEEN $1 AND $2`, [p.startDate, p.endDate]);
    items.push({ key: 'drafts', label: 'Draft journals dated in the period', state: drafts.drafts ? 'warning' : 'ok',
      detail: drafts.drafts ? `${drafts.drafts} draft journal${drafts.drafts === 1 ? '' : 's'} will not be in the period's figures.` : 'None.' });
    items.push({ key: 'approvals', label: 'Journals waiting for approval', state: drafts.pending ? 'warning' : 'ok',
      detail: drafts.pending ? `${drafts.pending} journal${drafts.pending === 1 ? '' : 's'} waiting for an approver.` : 'None.' });
    const [standing] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.gl_standing_journal WHERE is_active AND next_run_date IS NOT NULL AND next_run_date <= $1`, [p.endDate]);
    items.push({ key: 'standing', label: 'Standing journals due in the period and not yet run', state: standing.n ? 'warning' : 'ok',
      detail: standing.n ? `${standing.n} standing journal${standing.n === 1 ? '' : 's'} due on or before ${String(p.endDate).slice(0, 10)}.` : 'None.' });
    const [tb] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.debit),0) AS d, COALESCE(sum(e.credit),0) AS c FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft' WHERE j.journal_date <= $1`, [p.endDate]);
    const tbOk = Math.abs(Number(tb.d) - Number(tb.c)) < 0.005;
    items.push({ key: 'trial_balance', label: 'Trial balance to the end of the period', state: tbOk ? 'ok' : 'warning',
      detail: tbOk ? 'Balanced.' : `Out of balance by ${(Number(tb.d) - Number(tb.c)).toFixed(2)}.` });

    const rules = await this.tenant.query<any>(council, `SELECT * FROM property.gl_module_period_rule ORDER BY sort_order`);
    const moduleWarnings: Record<string, string> = {};
    for (const r of rules) {
      if (!r.check_balance || !RECON_FOR[r.module]) continue;
      try {
        const pos = await this.recon.position(council, RECON_FOR[r.module]);
        const w = pos.reconciled ? null : `${r.label}: the ledger and the module differ by ${pos.difference.toFixed(2)}.`;
        if (w) moduleWarnings[r.module] = w;
        items.push({ key: `recon_${r.module}`, label: `${r.label} reconciled to the ledger`, state: w ? 'warning' : 'ok', detail: w || 'Reconciled.' });
      } catch (e: any) {
        moduleWarnings[r.module] = `${r.label}: the reconciliation could not be run (${e?.message || e}).`;
        items.push({ key: `recon_${r.module}`, label: `${r.label} reconciled to the ledger`, state: 'warning', detail: moduleWarnings[r.module] });
      }
    }
    return { period: p, items, warnings: items.filter((i) => i.state === 'warning').length, moduleWarnings };
  }

  private async record(c: any, periodId: string, action: string, items: any[], warnings: number, user: string | null) {
    await c.query(`INSERT INTO property.gl_period_close_run (period_id, action, checklist, warnings, run_by) VALUES ($1,$2,$3::jsonb,$4,$5)`,
      [periodId, action, JSON.stringify(items), warnings, user && /^[0-9a-f-]{36}$/i.test(user) ? user : null]);
  }

  /** Close the period: run the checklist, and close each module as its rule says. */
  async close(council: string, user: string | null, periodId: string) {
    const ck = await this.checklist(council, periodId);
    if (ck.period.status === 'closed') throw new BadRequestException('That period is already closed. Roll it over to close what is still open, or reopen it.');
    const rules = await this.tenant.query<any>(council, `SELECT module, behaviour FROM property.gl_module_period_rule`);
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.gl_period SET status='closed', updated_at=now() WHERE id=$1`, [periodId]);
      for (const r of rules) {
        const closeNow = r.behaviour !== 'open_until_rollover';
        await c.query(
          `INSERT INTO property.gl_period_module (period_id, module, status, closed_at, closed_by, warning)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (period_id, module) DO UPDATE SET
             status = CASE WHEN property.gl_period_module.status='closed' THEN 'closed' ELSE EXCLUDED.status END,
             closed_at = COALESCE(property.gl_period_module.closed_at, EXCLUDED.closed_at),
             closed_by = COALESCE(property.gl_period_module.closed_by, EXCLUDED.closed_by),
             warning = EXCLUDED.warning`,
          [periodId, r.module, closeNow ? 'closed' : 'open', closeNow ? new Date() : null, closeNow && user && /^[0-9a-f-]{36}$/i.test(user) ? user : null, ck.moduleWarnings[r.module] || null]);
      }
      await this.record(c, periodId, 'close', ck.items, ck.warnings, user);
    });
    return { ...(await this.status(council, periodId)), checklist: ck.items, warnings: ck.warnings };
  }

  /** Roll the period over: whatever stayed open for backdated entries closes now. */
  async rollover(council: string, user: string | null, periodId: string) {
    const p = await this.period(council, periodId);
    if (p.status !== 'closed') throw new BadRequestException('Close the period before rolling it over.');
    const ck = await this.checklist(council, periodId);
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.gl_period_module SET status='closed', closed_at=now(), closed_by=$2 WHERE period_id=$1 AND status='open'`,
        [periodId, user && /^[0-9a-f-]{36}$/i.test(user) ? user : null]);
      await c.query(`UPDATE property.gl_period SET rolled_over_at=now(), rolled_over_by=$2 WHERE id=$1`, [periodId, user && /^[0-9a-f-]{36}$/i.test(user) ? user : null]);
      await this.record(c, periodId, 'rollover', ck.items, ck.warnings, user);
    });
    return this.status(council, periodId);
  }

  /** Reopen one module, or the whole period. Every reopening is in the close log. */
  async reopen(council: string, user: string | null, periodId: string, module?: string | null) {
    await this.period(council, periodId);
    await this.tenant.withUser(council, user, async (c) => {
      if (module) {
        const r = await c.query(`UPDATE property.gl_period_module SET status='open', closed_at=NULL, closed_by=NULL WHERE period_id=$1 AND module=$2`, [periodId, module]);
        if (!r.rowCount) {
          const ok = (await c.query(`SELECT 1 FROM property.gl_module_period_rule WHERE module=$1`, [module])).rowCount;
          if (!ok) throw new NotFoundException('That is not a module the period close knows.');
          await c.query(`INSERT INTO property.gl_period_module (period_id, module, status) VALUES ($1,$2,'open')`, [periodId, module]);
        }
      } else {
        await c.query(`UPDATE property.gl_period_module SET status='open', closed_at=NULL, closed_by=NULL WHERE period_id=$1`, [periodId]);
        await c.query(`UPDATE property.gl_period SET status='open', rolled_over_at=NULL, rolled_over_by=NULL, updated_at=now() WHERE id=$1`, [periodId]);
      }
      await this.record(c, periodId, 'reopen', [{ key: 'reopen', label: module ? `Reopened ${module}` : 'Reopened the period', state: 'ok', detail: '' }], 0, user);
    });
    return this.status(council, periodId);
  }

  /** The modules that close by themselves, closed for every period that has ended. */
  async autoClose(council: string, user: string | null) {
    const rows = await this.tenant.query<any>(council,
      `SELECT p.id AS period_id, m.module
         FROM property.gl_period p CROSS JOIN property.gl_module_period_rule m
         LEFT JOIN property.gl_period_module pm ON pm.period_id=p.id AND pm.module=m.module
        WHERE m.behaviour='auto_close' AND p.end_date < current_date AND pm.period_id IS NULL`);
    if (!rows.length) return { closed: 0 };
    await this.tenant.withUser(council, user, async (c) => {
      for (const r of rows) {
        await c.query(`INSERT INTO property.gl_period_module (period_id, module, status, closed_at) VALUES ($1,$2,'closed',now()) ON CONFLICT DO NOTHING`, [r.period_id, r.module]);
      }
      const periods = [...new Set(rows.map((r: any) => r.period_id))];
      for (const pid of periods) {
        const mods = rows.filter((r: any) => r.period_id === pid).map((r: any) => r.module);
        await this.record(c, pid as string, 'auto_close', [{ key: 'auto_close', label: `Closed by themselves: ${mods.join(', ')}`, state: 'ok', detail: 'The period has ended.' }], 0, user);
      }
    });
    return { closed: rows.length };
  }

  async log(council: string, periodId: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.action, r.warnings, r.checklist, r.run_at AS "runAt", (SELECT display_name FROM platform.app_user u WHERE u.id=r.run_by) AS "runBy"
         FROM property.gl_period_close_run r WHERE r.period_id=$1 ORDER BY r.run_at DESC LIMIT 100`, [periodId]);
  }
}

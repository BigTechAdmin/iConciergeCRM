import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RegisterCount } from '../common/register-cap';
import { FinanceService } from '../finance/finance.service';


import { round2 } from '../common/money';
/** How many allocation runs the register returns, named once so the list read and
 *  the count endpoint beside it cannot drift apart. */
const RUNS_CAP = 200;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What is standing in the way of deleting a cost driver. */
interface DriverUsage { groups: number; quantities: number }
/** How many posted allocation runs name a group. */
interface GroupUsage { runs: number }

/*
 * The refusal sentences live here, once each, because they are said TWICE: the
 * list carries them so a screen can refuse in front of the officer, and the
 * delete says them again if something reaches the route another way. Written in
 * two places they would drift, and the screen would end up promising a delete
 * the server goes on to refuse.
 */

/** Why this allocation group cannot be deleted, or null when it can be. */
const groupBlockedBy = (runs: number): string | null => runs
  ? `This group produced ${plural(runs, 'posted allocation run', 'posted allocation runs')}, and deleting it would leave those figures in the ledger with nothing behind them. Untick "Active (included when you run allocations)" to stop it being used from now on.`
  : null;

/** Why this cost driver cannot be deleted, or null when it can be. */
const driverBlockedBy = (u: DriverUsage): string | null => {
  const parts: string[] = [];
  if (u.groups) parts.push(`used by ${plural(u.groups, 'allocation group', 'allocation groups')}`);
  if (u.quantities) parts.push(`carries ${plural(u.quantities, 'recorded quantity', 'recorded quantities')}`);
  return parts.length
    ? `This driver is ${parts.join(' and ')}. Untick "Active (offered when you build an allocation group)" to retire it instead of deleting it.`
    : null;
};

/**
 * Cost Allocation (Full Cost Attribution) — distribute overhead / support-service
 * costs pooled in indirect accounts out to the operating accounts that consume
 * them, by fixed PERCENTAGES or by a measured COST DRIVER (headcount, PCs, m²…).
 * Running an allocation posts a balanced GL journal that drains each pool to its
 * destinations, so every function bears its fair share of overhead.
 */
@Injectable()
export class CostAllocationService {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService) {}

  private async currentYear(council: string) {
    return (await this.tenant.query<any>(council, `SELECT id, code FROM property.financial_year WHERE is_current LIMIT 1`))[0];
  }

  // ---- Cost drivers ---------------------------------------------------------
  /**
   * The two usage counts come back with every driver so the screen can refuse a
   * delete in front of the officer, with the reason, rather than offering a
   * button and letting the server reject it after the click.
   */
  async listDrivers(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT d.id, d.code, d.name, d.unit_label AS "unitLabel", d.description, d.is_active AS "isActive",
              (SELECT count(*)::int FROM property.allocation_group g WHERE g.cost_driver_id = d.id) AS "usedByGroups",
              (SELECT count(*)::int FROM property.cost_driver_value v WHERE v.cost_driver_id = d.id) AS "recordedQuantities"
         FROM property.cost_driver d ORDER BY d.name`);
    for (const d of rows) d.deleteBlockedBy = driverBlockedBy({ groups: d.usedByGroups, quantities: d.recordedQuantities });
    return rows;
  }
  saveDriver(council: string, userId: string | null, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      if (!dto.name) throw new BadRequestException('A driver needs a name');
      if (dto.id) { await c.query(`UPDATE property.cost_driver SET name=$2, unit_label=$3, description=$4, is_active=$5 WHERE id=$1`,
        [dto.id, dto.name, dto.unitLabel || 'each', dto.description || null, dto.isActive !== false]); return { id: dto.id }; }
      const code = String(dto.code || dto.name).trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 30);
      const r = await c.query(`INSERT INTO property.cost_driver (code, name, unit_label, description, is_active) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id`, [code, dto.name, dto.unitLabel || 'each', dto.description || null, dto.isActive !== false]);
      return { id: r.rows[0].id };
    });
  }
  /**
   * A driver that has been used is RETIRED with the Active tick, not deleted.
   * There are two ways into `cost_driver` and each destroys something quietly if
   * the delete is allowed to run, so both are counted and both are named:
   *
   *   allocation_group.cost_driver_id was ON DELETE SET NULL, leaving a group
   *   whose basis is still 'driver' with nothing to split by. It does not fail
   *   loudly; it computes no weights, contributes no lines, and drops out of the
   *   next run silently, with the pool left sitting in the account.
   *
   *   cost_driver_value was ON DELETE CASCADE, so every recorded quantity for
   *   every account and every financial year went with the driver. Those are the
   *   measured basis a past allocation was justified by.
   *
   * 0247 makes both of those RESTRICT so the database refuses as well, but the
   * refusal has to be readable here, where the officer is standing.
   */
  deleteDriver(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const u = (await c.query<DriverUsage>(
        `SELECT (SELECT count(*)::int FROM property.allocation_group WHERE cost_driver_id=$1) AS groups,
                (SELECT count(*)::int FROM property.cost_driver_value WHERE cost_driver_id=$1) AS quantities`, [id])).rows[0];
      const blocked = driverBlockedBy(u);
      if (blocked) throw new BadRequestException(blocked);
      await c.query(`DELETE FROM property.cost_driver WHERE id=$1`, [id]);
      return { deleted: id };
    });
  }
  /** Driver quantities per account for a year (the share basis). */
  async driverValues(council: string, driverId: string, yearId?: string) {
    const fyId = yearId || (await this.currentYear(council))?.id;
    return this.tenant.query(council,
      `SELECT a.id AS "accountId", a.code, a.name, COALESCE(v.quantity,0) AS quantity
         FROM property.gl_account a
         LEFT JOIN property.cost_driver_value v ON v.account_id=a.id AND v.cost_driver_id=$1 AND v.financial_year_id=$2
        WHERE a.account_type='expense' AND a.is_active
        ORDER BY a.sort_order, a.code`, [driverId, fyId]);
  }
  saveDriverValues(council: string, userId: string | null, dto: { costDriverId: string; financialYearId?: string; items: Array<{ accountId: string; quantity: number }> }) {
    return this.tenant.withUser(council, userId, async (c) => {
      const fyId = dto.financialYearId || (await this.currentYear(council))?.id;
      let saved = 0;
      for (const it of dto.items || []) {
        await c.query(`INSERT INTO property.cost_driver_value (cost_driver_id, account_id, financial_year_id, quantity) VALUES ($1,$2,$3,$4)
          ON CONFLICT (cost_driver_id, account_id, financial_year_id) DO UPDATE SET quantity=EXCLUDED.quantity`,
          [dto.costDriverId, it.accountId, fyId, round2(Number(it.quantity) || 0)]); saved++;
      }
      return { saved };
    });
  }

  // ---- Allocation groups ----------------------------------------------------
  async listGroups(council: string, yearId?: string) {
    const fyId = yearId || (await this.currentYear(council))?.id;
    const groups = await this.tenant.query<any>(council,
      `SELECT g.id, g.code, g.name, g.description, g.basis, g.cost_driver_id AS "costDriverId", d.name AS "driverName",
              g.recovery_account_id AS "recoveryAccountId", ra.code AS "recoveryCode", g.allocation_percent AS "allocationPercent",
              g.sequence, g.is_active AS "isActive",
              -- How many posted runs name this group. Carried on the list so the
              -- screen can show WHY a group cannot be deleted before it is asked.
              (SELECT count(DISTINCT l.run_id)::int FROM property.allocation_run_line l WHERE l.group_id = g.id) AS "runCount"
         FROM property.allocation_group g
         LEFT JOIN property.cost_driver d ON d.id=g.cost_driver_id
         LEFT JOIN property.gl_account ra ON ra.id=g.recovery_account_id
        ORDER BY g.sequence, g.name`);
    for (const g of groups) {
      g.sources = await this.tenant.query(council,
        `SELECT a.id AS "accountId", a.code, a.name FROM property.allocation_group_source s JOIN property.gl_account a ON a.id=s.account_id WHERE s.group_id=$1 ORDER BY a.code`, [g.id]);
      g.targets = await this.tenant.query(council,
        `SELECT t.account_id AS "accountId", a.code, a.name, t.percent FROM property.allocation_group_target t JOIN property.gl_account a ON a.id=t.account_id WHERE t.group_id=$1 ORDER BY a.code`, [g.id]);
      g.poolBalance = await this.poolBalance(council, (g.sources as any[]).map((s) => s.accountId), fyId);
      g.deleteBlockedBy = groupBlockedBy(Number(g.runCount) || 0);
    }
    return groups;
  }

  private async poolBalance(council: string, accountIds: string[], fyId: string): Promise<number> {
    if (!accountIds.length) return 0;
    const r = (await this.tenant.query<any>(council,
      `SELECT COALESCE(SUM(e.debit - e.credit),0) AS bal
         FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id
        WHERE e.account_id = ANY($1::uuid[]) AND j.financial_year_id=$2 AND j.status<>'draft'`, [accountIds, fyId]))[0];
    return round2(Number(r.bal));
  }

  saveGroup(council: string, userId: string | null, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      if (!dto.name) throw new BadRequestException('An allocation group needs a name');
      const basis = dto.basis === 'driver' ? 'driver' : 'percentage';
      if (!dto.sources?.length) throw new BadRequestException('Choose at least one source (overhead) account to allocate from.');
      if (basis === 'driver' && !dto.costDriverId) throw new BadRequestException('Choose the cost driver to split by.');
      if (basis === 'percentage' && !(dto.targets?.length)) throw new BadRequestException('Add the destination accounts and their percentages.');
      const resolveAcc = async (idOrCode: string) => (await c.query(`SELECT id FROM property.gl_account WHERE ${/^[0-9a-f-]{36}$/i.test(idOrCode) ? 'id=$1' : 'code=$1'}`, [idOrCode])).rows[0]?.id;

      let groupId = dto.id;
      if (groupId) {
        await c.query(`UPDATE property.allocation_group SET name=$2, description=$3, basis=$4, cost_driver_id=$5, recovery_account_id=$6, allocation_percent=$7, sequence=$8, is_active=$9 WHERE id=$1`,
          [groupId, dto.name, dto.description || null, basis, basis === 'driver' ? dto.costDriverId : null, dto.recoveryAccountId || null, Math.min(100, Number(dto.allocationPercent) || 100), Number(dto.sequence) || 100, dto.isActive !== false]);
      } else {
        const code = String(dto.code || dto.name).trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 30);
        const r = await c.query(`INSERT INTO property.allocation_group (code, name, description, basis, cost_driver_id, recovery_account_id, allocation_percent, sequence, is_active)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
          [code, dto.name, dto.description || null, basis, basis === 'driver' ? dto.costDriverId : null, dto.recoveryAccountId || null, Math.min(100, Number(dto.allocationPercent) || 100), Number(dto.sequence) || 100, dto.isActive !== false]);
        groupId = r.rows[0].id;
      }
      // sources
      await c.query(`DELETE FROM property.allocation_group_source WHERE group_id=$1`, [groupId]);
      for (const s of dto.sources) { const aid = await resolveAcc(s.accountId || s); if (aid) await c.query(`INSERT INTO property.allocation_group_source (group_id, account_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [groupId, aid]); }
      // targets (percentage basis)
      await c.query(`DELETE FROM property.allocation_group_target WHERE group_id=$1`, [groupId]);
      if (basis === 'percentage') for (const t of dto.targets) { const aid = await resolveAcc(t.accountId); if (aid) await c.query(`INSERT INTO property.allocation_group_target (group_id, account_id, percent) VALUES ($1,$2,$3) ON CONFLICT (group_id, account_id) DO UPDATE SET percent=EXCLUDED.percent`, [groupId, aid, Number(t.percent) || 0]); }
      return { id: groupId };
    });
  }
  /**
   * A group that has produced a posted run is never deleted.
   *
   * `allocation_run_line.group_id` was ON DELETE SET NULL, so deleting the group
   * left every line of every run it produced pointing at nothing. What survives
   * is `group_code`, a bare string, and the journal it posted is already in the
   * ledger and cannot be taken back. The council is then holding a figure it
   * apportioned across its funds and jobs with no record of the source pool, the
   * basis or the split that produced it, which is the one question an auditor
   * asks. 0247 makes that foreign key RESTRICT so the database refuses too.
   *
   * The answer for a group that should stop being used is the Active tick in the
   * group editor, which `preview` and `run` already honour. Delete is left for a
   * group keyed in error, and only while nothing has been run from it: its
   * sources and targets are its own definition, not a record of anything, so
   * they are still ON DELETE CASCADE and go with it.
   */
  deleteGroup(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const u = (await c.query<GroupUsage>(
        `SELECT count(DISTINCT run_id)::int AS runs FROM property.allocation_run_line WHERE group_id=$1`, [id])).rows[0];
      const blocked = groupBlockedBy(u.runs);
      if (blocked) throw new BadRequestException(blocked);
      await c.query(`DELETE FROM property.allocation_group WHERE id=$1`, [id]);
      return { deleted: id };
    });
  }

  // ---- Compute + preview ----------------------------------------------------
  private async computeGroup(council: string, g: any, fyId: string) {
    const sourceIds = (g.sources as any[]).map((s) => s.accountId);
    const poolRaw = await this.poolBalance(council, sourceIds, fyId);
    const pool = round2(poolRaw * (Number(g.allocationPercent) || 100) / 100);
    let weights: Array<{ accountId: string; code: string; name: string; weight: number }> = [];
    if (g.basis === 'driver') {
      const vals = await this.tenant.query<any>(council,
        `SELECT a.id AS "accountId", a.code, a.name, v.quantity FROM property.cost_driver_value v JOIN property.gl_account a ON a.id=v.account_id
          WHERE v.cost_driver_id=$1 AND v.financial_year_id=$2 AND v.quantity>0 ORDER BY a.code`, [g.costDriverId, fyId]);
      weights = vals.map((v) => ({ accountId: v.accountId, code: v.code, name: v.name, weight: Number(v.quantity) }));
    } else {
      weights = (g.targets as any[]).map((t) => ({ accountId: t.accountId, code: t.code, name: t.name, weight: Number(t.percent) }));
    }
    const totalWeight = weights.reduce((s, w) => s + w.weight, 0);
    let lines = weights.map((w) => ({ ...w, share: totalWeight ? w.weight / totalWeight : 0, amount: totalWeight ? round2(pool * (w.weight / totalWeight)) : 0 }));
    // fix rounding: force the destination amounts to sum exactly to the pool
    const diff = round2(pool - lines.reduce((s, l) => s + l.amount, 0));
    if (diff !== 0 && lines.length) { const idx = lines.reduce((mi, l, i, arr) => l.amount > arr[mi].amount ? i : mi, 0); lines[idx] = { ...lines[idx], amount: round2(lines[idx].amount + diff) }; }
    return { groupId: g.id, code: g.code, name: g.name, basis: g.basis, driverName: g.driverName, poolBalance: poolRaw, allocationPercent: Number(g.allocationPercent) || 100, pool, sources: g.sources, recoveryCode: g.recoveryCode, recoveryAccountId: g.recoveryAccountId, lines };
  }

  async preview(council: string, yearId?: string, groupId?: string) {
    const fyId = yearId || (await this.currentYear(council))?.id;
    const groups = (await this.listGroups(council, fyId)).filter((g: any) => g.isActive && (!groupId || g.id === groupId));
    const out: any[] = [];
    for (const g of groups) out.push(await this.computeGroup(council, g, fyId));
    return { financialYearId: fyId, groups: out, totalToAllocate: round2(out.reduce((s, g) => s + g.pool, 0)) };
  }

  // ---- Post an allocation run -----------------------------------------------
  async run(council: string, userId: string | null, dto: { financialYearId?: string; periodLabel?: string; description?: string; groupId?: string }) {
    return this.tenant.withUser(council, userId, async (c) => {
      const fy = dto.financialYearId
        ? (await c.query(`SELECT id, code FROM property.financial_year WHERE id=$1`, [dto.financialYearId])).rows[0]
        : (await c.query(`SELECT id, code FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      if (!fy) throw new BadRequestException('Financial year not found');
      const preview = await this.preview(council, fy.id, dto.groupId);
      const groups = preview.groups.filter((g: any) => g.pool > 0 && g.lines.length);
      if (!groups.length) throw new BadRequestException('Nothing to allocate — the pools are empty or no destinations are set.');

      // build one balanced journal: Dr destinations, Cr source(s) / recovery
      const jLines: any[] = [];
      for (const g of groups) {
        for (const l of g.lines) if (l.amount) jLines.push({ accountId: l.accountId, debit: l.amount, credit: 0, narration: `${g.code} allocation` });
        // credit side
        if (g.recoveryAccountId) jLines.push({ accountId: g.recoveryAccountId, debit: 0, credit: g.pool, narration: `${g.code} recovery` });
        else {
          // credit each source its own share of the pool (balance × allocation%),
          // then force the credits to sum EXACTLY to the pool — matching the debit
          // side's single total-based rounding — so the journal always balances
          // (independent per-source rounding could otherwise be a cent off).
          const creds: Array<{ accountId: string; amount: number }> = [];
          for (const s of g.sources) {
            const bal = await this.poolBalance(council, [s.accountId], fy.id);
            creds.push({ accountId: s.accountId, amount: round2(bal * (g.allocationPercent / 100)) });
          }
          const diff = round2(g.pool - creds.reduce((sm, x) => sm + x.amount, 0));
          if (diff !== 0 && creds.length) { const idx = creds.reduce((mi, x, i, arr) => x.amount > arr[mi].amount ? i : mi, 0); creds[idx].amount = round2(creds[idx].amount + diff); }
          for (const cr of creds) if (cr.amount) jLines.push({ accountId: cr.accountId, debit: 0, credit: cr.amount, narration: `${g.code} overhead allocated out` });
        }
      }
      const journal = await this.finance.postSubledgerJournal(c, userId, {
        narration: `Cost allocation ${fy.code}${dto.periodLabel ? ' — ' + dto.periodLabel : ''}`, source: 'allocation', lines: jLines,
      });

      const runNum = (await c.query(`SELECT meta.next_sequence_value('ALLOCATION_RUN_NUMBER') AS v`)).rows[0].v;
      const total = round2(groups.reduce((s: number, g: any) => s + g.pool, 0));
      const runRow = await c.query(
        `INSERT INTO property.allocation_run (run_number, financial_year_id, period_label, gl_journal_id, total_allocated, description, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [runNum, fy.id, dto.periodLabel || null, journal?.id || null, total, dto.description || null, userId]);
      for (const g of groups) for (const l of g.lines) if (l.amount)
        await c.query(`INSERT INTO property.allocation_run_line (run_id, group_id, group_code, pool_amount, account_id, weight, amount) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [runRow.rows[0].id, g.groupId, g.code, g.pool, l.accountId, l.weight, l.amount]);
      return { id: runRow.rows[0].id, runNumber: runNum, journalNumber: journal?.journalNumber, totalAllocated: total, groups: groups.length };
    });
  }

  /**
   * How many allocation runs the council has posted, against the 200 the register
   * shows.
   *
   * A council posts one of these a month, or one a quarter, and they are the
   * audited record of how overhead was spread across the organisation - every one
   * of them has a general ledger journal behind it. Two hundred is sixteen years of
   * monthly runs, which sounds like plenty until it is a council in year
   * seventeen looking for the run that explains an allocation somebody is querying
   * in an old set of accounts. Ordered newest first, so what falls off the end is
   * exactly the historical run somebody has gone looking for.
   *
   * A bare count on its own endpoint. No money aggregate rides on it: the register
   * prints each run's own total and nothing sums them, and inventing a
   * "total ever allocated" figure here would be a number with no meaning across
   * financial years.
   */
  async runsCount(council: string): Promise<RegisterCount> {
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.allocation_run`);
    return { total: Number(r?.n || 0), cap: RUNS_CAP };
  }

  listRuns(council: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.run_number AS "runNumber", fy.code AS "yearCode", r.period_label AS "periodLabel", r.run_date AS "runDate",
              r.total_allocated AS "totalAllocated", j.journal_number AS "journalNumber", u.display_name AS "createdBy"
         FROM property.allocation_run r
         LEFT JOIN property.financial_year fy ON fy.id=r.financial_year_id
         LEFT JOIN property.gl_journal j ON j.id=r.gl_journal_id
         LEFT JOIN platform.app_user u ON u.id=r.created_by
        ORDER BY r.run_date DESC, r.created_at DESC LIMIT ${RUNS_CAP}`);
  }
  async runDetail(council: string, id: string) {
    const run = (await this.tenant.query<any>(council,
      `SELECT r.id, r.run_number AS "runNumber", fy.code AS "yearCode", r.period_label AS "periodLabel", r.run_date AS "runDate",
              r.total_allocated AS "totalAllocated", j.journal_number AS "journalNumber"
         FROM property.allocation_run r LEFT JOIN property.financial_year fy ON fy.id=r.financial_year_id
         LEFT JOIN property.gl_journal j ON j.id=r.gl_journal_id WHERE r.id=$1`, [id]))[0];
    if (!run) throw new NotFoundException('Allocation run not found');
    run.lines = await this.tenant.query(council,
      `SELECT l.group_code AS "groupCode", l.pool_amount AS "poolAmount", a.code, a.name, l.weight, l.amount
         FROM property.allocation_run_line l LEFT JOIN property.gl_account a ON a.id=l.account_id WHERE l.run_id=$1 ORDER BY l.group_code, a.code`, [id]);
    return run;
  }

  /** Prove that fully-allocated (100%) pools net to nil after the latest run. */
  async summary(council: string, yearId?: string) {
    const fyId = yearId || (await this.currentYear(council))?.id;
    const groups = await this.listGroups(council, fyId);
    const pools = groups.map((g: any) => ({ code: g.code, name: g.name, poolBalance: g.poolBalance, allocationPercent: g.allocationPercent }));
    const runs = Number((await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.allocation_run r JOIN property.financial_year fy ON fy.id=r.financial_year_id WHERE fy.id=$1`, [fyId]))[0].n);
    return { pools, runs, outstandingPool: round2(pools.reduce((s, p) => s + Math.max(0, p.poolBalance), 0)) };
  }
}

import { BadRequestException, Injectable, OnApplicationBootstrap, Optional } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { MaintenanceService } from '../jobs/maintenance.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * CAPITAL JOB COSTS TO WORK IN PROGRESS (build 46, demo requirement A1).
 *
 * A job of a capital job type that names its asset (a work in progress asset,
 * status "under construction") collects labour, plant, stores and supplier
 * invoices through the ordinary postings, each carrying the job. Here those
 * posted costs move to the asset: one journal per asset that debits Work in
 * Progress and credits each expense account the cost first landed on (in the
 * same cost centre), and the asset's cost grows by the same amount. The job's
 * own cost reports are unchanged, because the reclassifying lines carry no job.
 *
 * Each ledger line moves once (property.job_wip_transfer), so running it again,
 * by hand or on the daily tick, picks up only what is new. Capitalising the
 * asset is the existing step (Assets, Work in Progress, Capitalise), with its
 * own approval where the council holds capitalisation.
 * ===========================================================================*/
const WIP = '1450';
@Injectable()
export class CapitalWipService implements OnApplicationBootstrap {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService, @Optional() private readonly maintenance?: MaintenanceService) {}

  private readonly last = new Map<string, number>();
  onApplicationBootstrap() {
    this.maintenance?.onCouncilTick('assets.capital-to-wip', async (council) => {
      if (Date.now() - (this.last.get(council) || 0) < 6 * 3600_000) return;
      this.last.set(council, Date.now());
      const [s] = await this.tenant.query<any>(council, `SELECT capital_to_wip FROM property.job_settings WHERE id=1`).catch(() => [] as any[]);
      if (s?.capital_to_wip) await this.transfer(council, null, {}).catch(() => undefined);
    });
  }

  private pendingSql(assetFilter: string) {
    return `WITH RECURSIVE cap AS (
               SELECT j.id AS root, j.id, j.asset_id FROM property.job j JOIN property.job_type t ON t.id=j.job_type_id
                 JOIN property.asset a ON a.id=j.asset_id
                WHERE t.is_capital AND a.status='under_construction' ${assetFilter}
               UNION ALL
               SELECT cap.root, c.id, cap.asset_id FROM property.job c JOIN cap ON c.parent_id=cap.id)
             SELECT e.id AS entry_id, cap.asset_id, e.job_id, (e.debit - e.credit) AS amount, ac.code AS account_code, cc.code AS cc_code, j.source, j.journal_date
               FROM cap JOIN property.gl_entry e ON e.job_id=cap.id
               JOIN property.gl_journal j ON j.id=e.journal_id AND j.status <> 'draft'
               JOIN property.gl_account ac ON ac.id=e.account_id AND ac.account_type='expense'
               LEFT JOIN property.gl_cost_centre cc ON cc.id=e.cost_centre_id
              WHERE NOT EXISTS (SELECT 1 FROM property.job_wip_transfer x WHERE x.gl_entry_id=e.id)`;
  }

  /** What would move: per asset, by kind of cost. */
  async preview(council: string, assetId?: string) {
    const rows = await this.tenant.query<any>(council, this.pendingSql(assetId ? `AND a.id=$1` : ''), assetId ? [assetId] : []);
    const by = new Map<string, any>();
    for (const r of rows) {
      const a = by.get(r.asset_id) || { assetId: r.asset_id, labour: 0, plant: 0, stores: 0, invoices: 0, other: 0, total: 0, lines: 0 };
      const k = this.kind(r.source);
      a[k] = r2(a[k] + Number(r.amount)); a.total = r2(a.total + Number(r.amount)); a.lines++;
      by.set(r.asset_id, a);
    }
    const out = [...by.values()];
    for (const a of out) {
      const [x] = await this.tenant.query<any>(council, `SELECT asset_number AS "assetNumber", name, acquisition_cost AS "costSoFar" FROM property.asset WHERE id=$1`, [a.assetId]);
      Object.assign(a, x || {});
    }
    return out;
  }

  private kind(source: string | null): 'labour' | 'plant' | 'stores' | 'invoices' | 'other' {
    const s = String(source || '').toLowerCase();
    if (/payroll|labour|timesheet/.test(s)) return 'labour';
    if (/plant/.test(s)) return 'plant';
    if (/inventory|stores|stock/.test(s)) return 'stores';
    if (/\bap\b|creditor|bill|invoice|purchas/.test(s)) return 'invoices';
    return 'other';
  }

  /** Move the posted costs to the assets: one journal per asset. */
  async transfer(council: string, user: string | null, dto: { assetId?: string; date?: string }) {
    if (dto?.date && !/^\d{4}-\d{2}-\d{2}$/.test(dto.date)) throw new BadRequestException('Give the date as YYYY-MM-DD.');
    return this.tenant.withUser(council, user, async (c) => {
      const rows = (await c.query(this.pendingSql(dto?.assetId ? `AND a.id=$1` : ''), dto?.assetId ? [dto.assetId] : [])).rows;
      const byAsset = new Map<string, any[]>();
      for (const r of rows) { if (Math.abs(Number(r.amount)) < 0.005) continue; (byAsset.get(r.asset_id) || byAsset.set(r.asset_id, []).get(r.asset_id)!).push(r); }
      const done: any[] = [];
      for (const [assetId, list] of byAsset) {
        const total = r2(list.reduce((t, r) => t + Number(r.amount), 0));
        if (Math.abs(total) < 0.005) continue;
        const credits = new Map<string, { accountCode: string; costCentreCode: string | null; amount: number }>();
        for (const r of list) { const k = `${r.account_code}|${r.cc_code || ''}`; const x = credits.get(k) || { accountCode: r.account_code, costCentreCode: r.cc_code || null, amount: 0 }; x.amount = r2(x.amount + Number(r.amount)); credits.set(k, x); }
        const a = (await c.query(`SELECT asset_number FROM property.asset WHERE id=$1`, [assetId])).rows[0];
        const date = dto?.date || new Date().toISOString().slice(0, 10);
        const lines: any[] = [{ accountCode: WIP, debit: total > 0 ? total : 0, credit: total < 0 ? -total : 0, narration: `Capital job costs to WIP ${a?.asset_number || ''}`.trim() }];
        for (const x of credits.values()) lines.push({ accountCode: x.accountCode, costCentreCode: x.costCentreCode || undefined, debit: x.amount < 0 ? -x.amount : 0, credit: x.amount > 0 ? x.amount : 0, narration: 'Reclassified to work in progress' });
        const jr = await this.finance.postSubledgerJournal(c, user, { date, narration: `Capital job costs to work in progress, asset ${a?.asset_number || assetId}`, source: 'assets', lines });
        await c.query(`UPDATE property.asset SET acquisition_cost = acquisition_cost + $2, fair_value = COALESCE(fair_value,0) + $2 WHERE id=$1`, [assetId, total]);
        await c.query(`INSERT INTO property.asset_transaction (asset_id, txn_type, txn_date, amount, narration, gl_journal_id) VALUES ($1,'wip_cost',$2,$3,$4,$5)`, [assetId, date, total, `Capital job costs (${list.length} ledger lines)`, jr.id]);
        for (const r of list) await c.query(`INSERT INTO property.job_wip_transfer (gl_entry_id, job_id, asset_id, amount, cost_type, gl_journal_id) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
          [r.entry_id, r.job_id, assetId, r2(r.amount), this.kind(r.source), jr.id]);
        done.push({ assetId, assetNumber: a?.asset_number || null, amount: total, lines: list.length, journalId: jr.id });
      }
      return { assets: done.length, moved: r2(done.reduce((t, d) => t + d.amount, 0)), done };
    });
  }

  async setting(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT capital_to_wip AS "capitalToWip" FROM property.job_settings WHERE id=1`).catch(() => [] as any[]);
    return { capitalToWip: !!s?.capitalToWip };
  }
  async saveSetting(council: string, user: string | null, on: boolean) {
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.job_settings SET capital_to_wip=$1 WHERE id=1`, [on]));
    return this.setting(council);
  }
}

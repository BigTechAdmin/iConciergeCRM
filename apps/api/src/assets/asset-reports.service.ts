import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { splitCsv } from '../finance/statement-parsers';
import { AssetsService } from './assets.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * THE ASSET REGISTER'S REPORTS AND IMPORT (M14 WP10.02, WP10.04, WP10.06,
 * WP10.07, WP10.11, WP10.12; migration 0393)
 *
 * Movements are read from each transaction's carrying change, so the opening
 * and closing balances for any period come from the same rows as the
 * movements between them and always agree.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const addMonths = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + n, 1)).toISOString().slice(0, 10); };
const KINDS: Record<string, string> = { acquisition: 'additions', wip_cost: 'additions', opening: 'additions', revaluation: 'revaluations', depreciation: 'depreciation', impairment: 'impairment', disposal: 'disposals' };

@Injectable()
export class AssetReportsService {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService, private readonly assets: AssetsService) {}

  /** WP10.11: by asset type, the carrying amount at the start, additions,
   *  revaluations, depreciation, impairment and disposals in the period, and
   *  the carrying amount at the end; with each asset when `detail` is asked. */
  async movement(council: string, q: any) {
    if (!D.test(q.from || '') || !D.test(q.to || '') || q.to < q.from) throw new BadRequestException('Give the period, from and to.');
    const rows = await this.tenant.query<any>(council,
      `SELECT a.id, a.asset_number AS "assetNumber", a.name, COALESCE(cl.code,'NONE') AS "classCode", COALESCE(cl.name,'No class') AS class,
              COALESCE(sum(t.carrying_change) FILTER (WHERE t.txn_date < $1),0) AS opening,
              COALESCE(sum(t.carrying_change) FILTER (WHERE t.txn_date BETWEEN $1 AND $2 AND t.txn_type IN ('acquisition','wip_cost') ),0) AS additions,
              COALESCE(sum(t.carrying_change) FILTER (WHERE t.txn_date BETWEEN $1 AND $2 AND t.txn_type='opening'),0) AS "openingLoaded",
              COALESCE(sum(t.carrying_change) FILTER (WHERE t.txn_date BETWEEN $1 AND $2 AND t.txn_type='revaluation'),0) AS revaluations,
              COALESCE(sum(t.carrying_change) FILTER (WHERE t.txn_date BETWEEN $1 AND $2 AND t.txn_type='depreciation'),0) AS depreciation,
              COALESCE(sum(t.carrying_change) FILTER (WHERE t.txn_date BETWEEN $1 AND $2 AND t.txn_type='impairment'),0) AS impairment,
              COALESCE(sum(t.carrying_change) FILTER (WHERE t.txn_date BETWEEN $1 AND $2 AND t.txn_type='disposal'),0) AS disposals,
              COALESCE(sum(t.carrying_change) FILTER (WHERE t.txn_date <= $2),0) AS closing
         FROM property.asset a LEFT JOIN property.asset_class cl ON cl.id=a.class_id LEFT JOIN property.asset_transaction t ON t.asset_id=a.id
        WHERE ($3::uuid IS NULL OR a.class_id=$3::uuid)
        GROUP BY a.id, cl.code, cl.name ORDER BY cl.code NULLS LAST, a.asset_number`, [q.from, q.to, q.classId || null]);
    const cols = ['opening', 'additions', 'openingLoaded', 'revaluations', 'depreciation', 'impairment', 'disposals', 'closing'];
    const assets = rows.map((r) => { const o: any = { id: r.id, assetNumber: r.assetNumber, name: r.name, classCode: r.classCode, class: r.class }; for (const k of cols) o[k] = r2(r[k]); return o; })
      .filter((r) => cols.some((k) => Math.abs(r[k]) >= 0.005));
    const byClass = new Map<string, any>();
    for (const a of assets) {
      const c = byClass.get(a.classCode) || { classCode: a.classCode, class: a.class, assets: 0, ...Object.fromEntries(cols.map((k) => [k, 0])) };
      c.assets++; for (const k of cols) c[k] = r2(c[k] + a[k]);
      byClass.set(a.classCode, c);
    }
    const classes = [...byClass.values()];
    const totals: any = Object.fromEntries(cols.map((k) => [k, r2(classes.reduce((t, c) => t + c[k], 0))]));
    for (const c of [...classes, totals]) c.agrees = Math.abs(c.opening + c.additions + c.openingLoaded + c.revaluations + c.depreciation + c.impairment + c.disposals - c.closing) < 0.02;
    return { from: q.from, to: q.to, classes, totals, ...(q.detail === 'true' || q.detail === true ? { assets } : {}) };
  }

  /** WP10.12: depreciation expense by asset type for a period. */
  async depreciationByType(council: string, q: any) {
    if (!D.test(q.from || '') || !D.test(q.to || '') || q.to < q.from) throw new BadRequestException('Give the period, from and to.');
    const rows = await this.tenant.query<any>(council,
      `SELECT COALESCE(cl.code,'NONE') AS "classCode", COALESCE(cl.name,'No class') AS class, count(DISTINCT t.asset_id)::int AS assets, COALESCE(sum(t.amount),0) AS depreciation
         FROM property.asset_transaction t JOIN property.asset a ON a.id=t.asset_id LEFT JOIN property.asset_class cl ON cl.id=a.class_id
        WHERE t.txn_type='depreciation' AND t.txn_date BETWEEN $1 AND $2 GROUP BY cl.code, cl.name ORDER BY cl.code NULLS LAST`, [q.from, q.to]);
    const out = rows.map((r) => ({ ...r, depreciation: r2(r.depreciation) }));
    return { from: q.from, to: q.to, rows: out, total: r2(out.reduce((t, r) => t + r.depreciation, 0)) };
  }

  /** WP10.06: the next twelve months' depreciation, month by month and by
   *  asset type, projected from today's carrying amounts on each asset's own
   *  method. Components depreciate on their own lives. */
  async forecast(council: string, q: any) {
    const start = D.test(q.from || '') ? addMonths(q.from, 0) : addMonths(new Date().toISOString().slice(0, 10), 1);
    const months = Array.from({ length: 12 }, (_, i) => addMonths(start, i));
    const assets = await this.tenant.query<any>(council,
      `SELECT a.id, COALESCE(cl.code,'NONE') AS "classCode", COALESCE(cl.name,'No class') AS class, a.acquisition_cost AS cost, a.residual_value AS residual, a.useful_life_years AS life,
              a.accumulated_depreciation AS accum, a.depreciation_method AS method, COALESCE(a.dv_rate, cl.dv_rate) AS dv_rate, a.assessed_remaining_life AS remaining_life,
              (SELECT json_agg(json_build_object('cost', cp.cost, 'residual', cp.residual_value, 'life', cp.useful_life_years, 'accum', cp.accumulated_depreciation)) FROM property.asset_component cp WHERE cp.asset_id=a.id) AS comps
         FROM property.asset a LEFT JOIN property.asset_class cl ON cl.id=a.class_id
        WHERE a.status='active' AND COALESCE(cl.is_depreciable, true)`);
    const grid = new Map<string, any>();
    for (const a of assets) {
      const parts = a.comps?.length ? a.comps.map((cp: any) => ({ cost: cp.cost, residual: cp.residual, life: cp.life, accum: cp.accum, method: 'straight_line' })) : [{ ...a }];
      const row = grid.get(a.classCode) || { classCode: a.classCode, class: a.class, months: months.map(() => 0), total: 0 };
      for (const p of parts) {
        let accum = Number(p.accum);
        months.forEach((m, i) => {
          const dep = this.assets.depreciationFor({ ...p, accum }, m, addMonths(m, 1));
          accum += dep; row.months[i] = r2(row.months[i] + dep);
        });
      }
      row.total = r2(row.months.reduce((t: number, v: number) => t + v, 0));
      grid.set(a.classCode, row);
    }
    const rows = [...grid.values()].filter((r) => r.total > 0).sort((x, y) => x.classCode.localeCompare(y.classCode));
    return { months: months.map((m) => m.slice(0, 7)), rows, monthTotals: months.map((_, i) => r2(rows.reduce((t, r) => t + r.months[i], 0))), total: r2(rows.reduce((t, r) => t + r.total, 0)) };
  }

  /** WP10.07: the register summarised by asset type, and every asset of a
   *  type with its method, rate and remaining life. */
  async registerByClass(council: string, q: any) {
    const classes = await this.tenant.query<any>(council,
      `SELECT cl.id, cl.code, cl.name, count(a.id)::int AS assets, COALESCE(sum(a.acquisition_cost),0) AS cost, COALESCE(sum(a.accumulated_depreciation),0) AS accum,
              COALESCE(sum(a.acquisition_cost - a.accumulated_depreciation),0) AS carrying
         FROM property.asset_class cl LEFT JOIN property.asset a ON a.class_id=cl.id AND a.status <> 'disposed' GROUP BY cl.id ORDER BY cl.sort_order, cl.code`);
    const out: any = { classes: classes.map((c) => ({ ...c, cost: r2(c.cost), accum: r2(c.accum), carrying: r2(c.carrying) })) };
    if (q.classId) {
      out.assets = await this.tenant.query(council,
        `SELECT a.id, a.asset_number AS "assetNumber", a.name, a.depreciation_method AS method,
                CASE WHEN a.depreciation_method='diminishing_value' THEN COALESCE(a.dv_rate, cl.dv_rate, CASE WHEN a.useful_life_years > 0 THEN round(2.0/a.useful_life_years,4) END)
                     WHEN a.useful_life_years > 0 THEN round(1.0/a.useful_life_years,4) END AS rate,
                CASE WHEN a.depreciation_method='condition' THEN a.assessed_remaining_life
                     WHEN a.useful_life_years > 0 THEN GREATEST(0, round((a.useful_life_years - (COALESCE(a.depreciated_to, current_date) - COALESCE(a.last_revaluation_date, a.acquisition_date))/365.0)::numeric, 2)) END AS "remainingLifeYears",
                round(a.acquisition_cost::numeric,2) AS cost, round(a.accumulated_depreciation::numeric,2) AS accum, round((a.acquisition_cost - a.accumulated_depreciation)::numeric,2) AS carrying
           FROM property.asset a JOIN property.asset_class cl ON cl.id=a.class_id WHERE a.class_id=$1 AND a.status <> 'disposed' ORDER BY a.asset_number`, [q.classId]);
    }
    return out;
  }

  /* ---- WP10.02 and WP10.04: importing from the infrastructure register --------------- */
  /** A file from the council's infrastructure register (Asset Vision), one row
   *  per action: add, revalue, depreciate or dispose, by asset number. Each
   *  row is posted on its own; the result says what each did or why not. */
  async importFile(council: string, user: string | null, dto: any) {
    const lines = String(dto.csv || '').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) throw new BadRequestException('The file needs a header row and at least one line.');
    const head = splitCsv(lines[0]).map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
    if (!head.includes('action') || !head.includes('asset_number')) throw new BadRequestException('The file needs the columns Action and Asset number.');
    const results: any[] = [];
    let applied = 0;
    for (let i = 1; i < lines.length; i++) {
      const c = splitCsv(lines[i]); const r: any = {}; head.forEach((h, k) => { r[h] = (c[k] ?? '').trim(); });
      const line = i + 1, action = (r.action || '').toLowerCase(), date = D.test(r.date || '') ? r.date : new Date().toISOString().slice(0, 10);
      try {
        const [a] = await this.tenant.query<any>(council, `SELECT id, status FROM property.asset WHERE asset_number=$1`, [r.asset_number]);
        if (action === 'add') {
          if (a) throw new BadRequestException(`Asset ${r.asset_number} is already on the register.`);
          const [cl] = await this.tenant.query<any>(council, `SELECT id FROM property.asset_class WHERE code=$1`, [r.class_code || r.class]);
          if (!cl) throw new BadRequestException(`There is no asset class ${r.class_code || r.class}.`);
          const contributed = /^(y|yes|true|1)$/i.test(r.contributed || '');
          const res: any = await this.assets.saveAsset(council, user, { name: r.name || r.asset_number, classId: cl.id, acquisitionDate: date, acquisitionCost: Number(r.amount || r.cost), fairValue: Number(r.fair_value || r.amount || r.cost),
            acquisitionType: contributed ? 'contributed' : 'import', usefulLifeYears: r.useful_life ? Number(r.useful_life) : undefined, creditAccountCode: '1450' });
          await this.tenant.query(council, `UPDATE property.asset SET asset_number=$2 WHERE id=$1`, [res.id, r.asset_number]);
          results.push({ line, action, assetNumber: r.asset_number, ok: true, detail: contributed ? 'Added as a contributed asset' : 'Added from works in progress' });
        } else if (action === 'revalue') {
          if (!a) throw new BadRequestException(`There is no asset ${r.asset_number}.`);
          const res: any = await this.assets.revalue(council, user, a.id, { fairValue: Number(r.fair_value || r.amount), date, remainingLifeYears: r.remaining_life || undefined });
          results.push({ line, action, assetNumber: r.asset_number, ok: true, gainOrLoss: res.increment, detail: res.increment >= 0 ? `Increment ${res.increment}` : `Decrement ${-res.increment}`, remainingLifeYears: res.remainingLifeYears });
        } else if (action === 'depreciate') {
          if (!a) throw new BadRequestException(`There is no asset ${r.asset_number}.`);
          const amt = r2(r.amount);
          if (!(amt > 0)) throw new BadRequestException('Depreciation needs an amount.');
          await this.postDepreciation(council, user, a.id, amt, date);
          results.push({ line, action, assetNumber: r.asset_number, ok: true, detail: `Depreciation ${amt}` });
        } else if (action === 'dispose') {
          if (!a) throw new BadRequestException(`There is no asset ${r.asset_number}.`);
          const res: any = await this.assets.dispose(council, user, a.id, { proceeds: Number(r.proceeds || r.amount || 0), date });
          results.push({ line, action, assetNumber: r.asset_number, ok: true, gainOrLoss: res.gain, detail: res.gain >= 0 ? `Gain ${res.gain}` : `Loss ${-res.gain}` });
        } else throw new BadRequestException(`"${r.action}" is not an action; use add, revalue, depreciate or dispose.`);
        applied++;
      } catch (e: any) { results.push({ line, action, assetNumber: r.asset_number, ok: false, detail: e?.response?.message || e?.message || String(e) }); }
    }
    await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.asset_import (source, rows_read, rows_applied, results, imported_by) VALUES ($1,$2,$3,$4,$5)`,
      [dto.source || 'Asset Vision file', lines.length - 1, applied, JSON.stringify(results), user]));
    return { read: lines.length - 1, applied, results };
  }
  /** Depreciation worked out by the infrastructure register, posted as given. */
  private async postDepreciation(council: string, user: string | null, id: string, amount: number, date: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT a.asset_number, a.acquisition_cost - a.accumulated_depreciation - COALESCE(a.residual_value,0) AS room, COALESCE(dea.code,'5500') AS dep, COALESCE(ada.code,'1490') AS acc, COALESCE(cc.code, clc.code) AS fn
                                  FROM property.asset a LEFT JOIN property.asset_class cl ON cl.id=a.class_id LEFT JOIN property.gl_account dea ON dea.id=cl.dep_expense_account_id
                                  LEFT JOIN property.gl_account ada ON ada.id=cl.accum_dep_account_id LEFT JOIN property.gl_cost_centre cc ON cc.id=a.cost_centre_id LEFT JOIN property.gl_cost_centre clc ON clc.id=cl.cost_centre_id
                                 WHERE a.id=$1 AND a.status='active'`, [id])).rows[0];
      if (!a) throw new BadRequestException('Only an active asset is depreciated.');
      if (amount > Number(a.room) + 0.01) throw new BadRequestException(`That would depreciate ${a.asset_number} below its residual value.`);
      const jr = await this.finance.postSubledgerJournal(c, user, { date, narration: `Depreciation ${a.asset_number} (imported)`, source: 'assets', lines: [
        { accountCode: a.dep, debit: amount, credit: 0, narration: 'Depreciation', costCentreCode: a.fn || undefined },
        { accountCode: a.acc, debit: 0, credit: amount, narration: 'Depreciation' }] });
      await c.query(`UPDATE property.asset SET accumulated_depreciation=accumulated_depreciation+$2, depreciated_to=GREATEST(COALESCE(depreciated_to,$3::date),$3::date) WHERE id=$1`, [id, amount, date]);
      await c.query(`INSERT INTO property.asset_transaction (asset_id, txn_type, txn_date, amount, narration, gl_journal_id) VALUES ($1,'depreciation',$2,$3,'Depreciation (imported)',$4)`, [id, date, amount, jr.id]);
    });
  }
  imports(council: string) {
    return this.tenant.query(council, `SELECT i.id, i.source, i.rows_read AS "rowsRead", i.rows_applied AS "rowsApplied", i.results, u.display_name AS "importedBy", i.imported_at AS "importedAt" FROM property.asset_import i LEFT JOIN platform.app_user u ON u.id=i.imported_by ORDER BY i.imported_at DESC LIMIT 50`);
  }
}

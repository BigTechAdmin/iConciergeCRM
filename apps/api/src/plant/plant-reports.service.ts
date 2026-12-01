import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * PLANT AND FLEET REPORTS (M14 WP10.08, WP10.09, WP10.10; migration 0393)
 *
 * Expenditure is what the general ledger holds against each machine's
 * maintenance job (and the jobs under it), by expense account, which is
 * "expenditure by type". Fuel is the fuel issued to the machine; depreciation
 * is what the asset register posted against the machine's asset; income is
 * the plant hire charged out (posted usage). A department is the machine's
 * cost centre.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const FUEL = /fuel|diesel|petrol|unleaded|oil/i;

/** WP10.08: every column the fleet register can show. A council picks the
 *  ones it wants, in its own order, and saves the layout. */
export const REGISTER_COLUMNS: Array<{ key: string; label: string; kind?: 'money' | 'number' }> = [
  { key: 'plantNumber', label: 'Plant' }, { key: 'description', label: 'Description' }, { key: 'registration', label: 'Registration' },
  { key: 'group', label: 'Group' }, { key: 'department', label: 'Department' }, { key: 'costCentre', label: 'Cost centre' },
  { key: 'driver', label: 'Driver' }, { key: 'responsibleOfficer', label: 'Responsible officer' }, { key: 'basis', label: 'Charged by' },
  { key: 'meterStart', label: 'Meter start', kind: 'number' }, { key: 'meterEnd', label: 'Meter end', kind: 'number' }, { key: 'meterUsed', label: 'Used', kind: 'number' },
  { key: 'litres', label: 'Litres', kind: 'number' }, { key: 'litresPer', label: 'Litres per unit', kind: 'number' }, { key: 'fuelCost', label: 'Fuel issued', kind: 'money' },
  { key: 'unitsCharged', label: 'Units charged', kind: 'number' }, { key: 'depreciation', label: 'Depreciation', kind: 'money' },
  { key: 'expenditure', label: 'Expenditure', kind: 'money' }, { key: 'income', label: 'Income', kind: 'money' }, { key: 'net', label: 'Net', kind: 'money' },
  { key: 'costPerUnit', label: 'Cost per unit used', kind: 'money' },
];
const DEFAULT_REGISTER = ['plantNumber', 'description', 'registration', 'department', 'driver', 'meterStart', 'meterEnd', 'meterUsed', 'litres', 'litresPer', 'expenditure', 'income'];

@Injectable()
export class PlantReportsService {
  constructor(private readonly tenant: TenantService) {}

  private span(q: any) {
    if (!D.test(q.from || '') || !D.test(q.to || '') || q.to < q.from) throw new BadRequestException('Give the period, from and to.');
    return { from: q.from as string, to: q.to as string, cc: (q.costCentre || null) as string | null, plantId: (q.plantId || null) as string | null };
  }

  private async base(council: string, p: any) {
    return this.tenant.query<any>(council,
      `WITH RECURSIVE tree AS (
         SELECT pl.id AS plant_id, j.id AS job_id, 0 AS depth FROM property.plant pl JOIN property.job j ON j.id=pl.maintenance_job_id
         UNION ALL SELECT t.plant_id, ch.id, t.depth+1 FROM property.job ch JOIN tree t ON ch.parent_id=t.job_id WHERE t.depth < 10)
       SELECT pl.id, pl.plant_number AS "plantNumber", pl.name AS description, pl.registration, pl.assigned_driver AS driver, pl.responsible_officer AS "responsibleOfficer",
              cc.code AS "costCentre", cc.name AS department, g.name AS "group", pl.charging_basis AS basis, pl.status,
              (SELECT min(reading) FROM property.plant_meter_reading m WHERE m.plant_id=pl.id AND m.reading_date BETWEEN $1 AND $2) AS "meterStart",
              (SELECT max(reading) FROM property.plant_meter_reading m WHERE m.plant_id=pl.id AND m.reading_date BETWEEN $1 AND $2) AS "meterEnd",
              (SELECT COALESCE(sum(litres),0) FROM property.plant_fuel f WHERE f.plant_id=pl.id AND f.issue_date BETWEEN $1 AND $2) AS litres,
              (SELECT COALESCE(sum(cost_amount),0) FROM property.plant_fuel f WHERE f.plant_id=pl.id AND f.issue_date BETWEEN $1 AND $2) AS "fuelIssued",
              (SELECT COALESCE(sum(amount),0) FROM property.plant_usage u WHERE u.plant_id=pl.id AND u.state='posted' AND u.usage_date BETWEEN $1 AND $2) AS income,
              (SELECT COALESCE(sum(units),0) FROM property.plant_usage u WHERE u.plant_id=pl.id AND u.state='posted' AND u.usage_date BETWEEN $1 AND $2) AS units,
              (SELECT COALESCE(sum(t.amount),0) FROM property.asset_transaction t WHERE t.asset_id=pl.asset_id AND t.txn_type='depreciation' AND t.txn_date BETWEEN $1 AND $2) AS depreciation,
              (SELECT json_agg(x) FROM (SELECT ga.code, ga.name, sum(e.debit - e.credit) AS amount FROM property.gl_entry e JOIN property.gl_journal gj ON gj.id=e.journal_id JOIN property.gl_account ga ON ga.id=e.account_id
                  WHERE e.job_id IN (SELECT job_id FROM tree WHERE tree.plant_id=pl.id) AND gj.status <> 'draft' AND gj.journal_date BETWEEN $1 AND $2 AND ga.account_type='expense'
                  GROUP BY ga.code, ga.name HAVING sum(e.debit - e.credit) <> 0 ORDER BY ga.code) x) AS expenditure
         FROM property.plant pl LEFT JOIN property.gl_cost_centre cc ON cc.id=pl.cost_centre_id LEFT JOIN property.plant_group g ON g.id=pl.group_id
        WHERE pl.status <> 'disposed' AND ($3::text IS NULL OR cc.code=$3) AND ($4::uuid IS NULL OR pl.id=$4::uuid)
        ORDER BY pl.plant_number LIMIT 2000`, [p.from, p.to, p.cc, p.plantId]);
  }

  /** WP10.08: the fleet register for a period: plant number, description,
   *  registration, department, odometer or hour meter readings, fuel, spend
   *  and hire income, filtered by department. */
  async register(council: string, q: any, userId: string | null = null) {
    const p = this.span(q);
    let columns: string[] = DEFAULT_REGISTER, sortBy: string | null = q.sortBy || null, layout: any = null;
    if (q.layoutId) {
      layout = (await this.tenant.query<any>(council, `SELECT id, name, columns, sort_by FROM property.report_layout WHERE id=$1 AND report_key='fleet_register' AND (owner_id=$2 OR is_shared)`, [q.layoutId, userId]))[0];
      if (!layout) throw new NotFoundException('That layout does not exist, or is not shared with you.');
      columns = layout.columns; sortBy = sortBy || layout.sort_by;
    } else if (q.columns) columns = String(q.columns).split(',').map((x) => x.trim()).filter(Boolean);
    const known = new Set(REGISTER_COLUMNS.map((c) => c.key));
    const bad = columns.filter((c) => !known.has(c));
    if (bad.length) throw new BadRequestException(`The fleet register has no column ${bad.join(', ')}.`);
    if (!columns.length) throw new BadRequestException('Choose at least one column.');
    let rows = (await this.base(council, p)).map((r) => {
      const spend = r2((r.expenditure || []).reduce((t: number, x: any) => t + Number(x.amount), 0));
      const dist = r.meterStart != null && r.meterEnd != null ? r2(Number(r.meterEnd) - Number(r.meterStart)) : null;
      return { id: r.id, plantNumber: r.plantNumber, description: r.description, registration: r.registration, group: r.group, department: r.department, costCentre: r.costCentre, driver: r.driver,
        responsibleOfficer: r.responsibleOfficer, basis: r.basis,
        meterStart: r.meterStart == null ? null : Number(r.meterStart), meterEnd: r.meterEnd == null ? null : Number(r.meterEnd), meterUsed: dist,
        litres: r2(r.litres), litresPer: dist && dist > 0 ? Math.round((Number(r.litres) / dist) * 1000) / 1000 : null, fuelCost: r2(r.fuelIssued), unitsCharged: r2(r.units),
        depreciation: r2(r.depreciation), expenditure: spend, income: r2(r.income), net: r2(Number(r.income) - spend), costPerUnit: dist && dist > 0 ? r2(spend / dist) : null };
    });
    if (q.group) rows = rows.filter((r) => (r.group || '') === q.group);
    if (sortBy) {
      if (!known.has(sortBy)) throw new BadRequestException(`The fleet register cannot be sorted by ${sortBy}.`);
      const desc = q.sortDir === 'desc';
      rows.sort((a: any, b: any) => { const x = a[sortBy!], y = b[sortBy!]; const c = typeof x === 'number' || typeof y === 'number' ? (Number(x ?? -Infinity) - Number(y ?? -Infinity)) : String(x ?? '').localeCompare(String(y ?? '')); return desc ? -c : c; });
    }
    return { ...p, layout: layout ? { id: layout.id, name: layout.name } : null, columns: columns.map((k) => REGISTER_COLUMNS.find((c) => c.key === k)), catalogue: REGISTER_COLUMNS, sortBy,
      rows, totals: { litres: r2(rows.reduce((t, r) => t + r.litres, 0)), expenditure: r2(rows.reduce((t, r) => t + r.expenditure, 0)), income: r2(rows.reduce((t, r) => t + r.income, 0)), depreciation: r2(rows.reduce((t, r) => t + r.depreciation, 0)), net: r2(rows.reduce((t, r) => t + r.net, 0)) } };
  }

  /* ---- WP10.08: the layouts a council saves for the fleet register ------------ */
  async layouts(council: string, userId: string | null) {
    return (await this.tenant.query<any>(council,
      `SELECT l.id, l.name, l.columns, l.sort_by AS "sortBy", l.is_shared AS "isShared", (l.owner_id=$1) AS mine, u.display_name AS owner
         FROM property.report_layout l LEFT JOIN platform.app_user u ON u.id=l.owner_id
        WHERE l.report_key='fleet_register' AND (l.owner_id=$1 OR l.is_shared) ORDER BY l.name`, [userId]));
  }
  async saveLayout(council: string, userId: string | null, dto: any) {
    const name = String(dto.name || '').trim();
    if (!name) throw new BadRequestException('Name the layout.');
    const cols: string[] = Array.isArray(dto.columns) ? dto.columns.map(String) : [];
    const known = new Set(REGISTER_COLUMNS.map((c) => c.key));
    if (!cols.length) throw new BadRequestException('Choose at least one column.');
    const bad = cols.filter((c) => !known.has(c));
    if (bad.length) throw new BadRequestException(`The fleet register has no column ${bad.join(', ')}.`);
    if (dto.sortBy && !known.has(dto.sortBy)) throw new BadRequestException(`The fleet register cannot be sorted by ${dto.sortBy}.`);
    return this.tenant.withUser(council, userId, async (c) => {
      if (dto.id) {
        const r = await c.query(`UPDATE property.report_layout SET name=$3, columns=$4::jsonb, sort_by=$5, is_shared=$6, updated_at=now() WHERE id=$1 AND owner_id=$2 AND report_key='fleet_register' RETURNING id`,
          [dto.id, userId, name, JSON.stringify(cols), dto.sortBy || null, !!dto.isShared]);
        if (!r.rows[0]) throw new NotFoundException('That layout does not exist, or is not yours to change.');
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.report_layout (report_key, name, columns, sort_by, owner_id, is_shared) VALUES ('fleet_register',$1,$2::jsonb,$3,$4,$5) RETURNING id`,
        [name, JSON.stringify(cols), dto.sortBy || null, userId, !!dto.isShared]);
      return { id: r.rows[0].id };
    });
  }
  async deleteLayout(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(`DELETE FROM property.report_layout WHERE id=$1 AND owner_id=$2 RETURNING id`, [id, userId]);
      if (!r.rows[0]) throw new NotFoundException('That layout does not exist, or is not yours to delete.');
      return { deleted: true };
    });
  }

  /** WP10.09: cost categories per machine: fuel, depreciation, repairs and
   *  maintenance, and other running costs. */
  async costCategories(council: string, q: any) {
    const p = this.span(q);
    const rows = (await this.base(council, p)).map((r) => {
      const exp = r.expenditure || [];
      const fuelGl = r2(exp.filter((x: any) => FUEL.test(x.name)).reduce((t: number, x: any) => t + Number(x.amount), 0));
      const repairs = r2(exp.filter((x: any) => /repair|maint|service|part|tyre/i.test(x.name)).reduce((t: number, x: any) => t + Number(x.amount), 0));
      const other = r2(exp.reduce((t: number, x: any) => t + Number(x.amount), 0) - fuelGl - repairs);
      const fuel = fuelGl || r2(r.fuelIssued);
      return { id: r.id, plantNumber: r.plantNumber, description: r.description, department: r.department, fuel, depreciation: r2(r.depreciation), repairsAndMaintenance: repairs, other, total: r2(fuel + Number(r.depreciation) + repairs + other) };
    });
    const t = (k: string) => r2(rows.reduce((s, r: any) => s + r[k], 0));
    return { ...p, rows, totals: { fuel: t('fuel'), depreciation: t('depreciation'), repairsAndMaintenance: t('repairsAndMaintenance'), other: t('other'), total: t('total') } };
  }

  /** WP10.10: expenditure and income by plant number and department, with the
   *  description, registration, assigned driver and expenditure by type. */
  async expenditureIncome(council: string, q: any) {
    const p = this.span(q);
    const rows = (await this.base(council, p)).map((r) => {
      const byType = (r.expenditure || []).map((x: any) => ({ code: x.code, type: x.name, amount: r2(x.amount) }));
      if (Number(r.depreciation) > 0) byType.push({ code: 'DEP', type: 'Depreciation', amount: r2(r.depreciation) });
      const spend = r2(byType.reduce((t: number, x: any) => t + x.amount, 0));
      return { id: r.id, plantNumber: r.plantNumber, description: r.description, registration: r.registration, driver: r.driver, department: r.department, costCentre: r.costCentre,
        expenditureByType: byType, expenditure: spend, income: r2(r.income), net: r2(Number(r.income) - spend) };
    });
    const depts = new Map<string, any>();
    for (const r of rows) { const d = depts.get(r.department || 'No department') || { department: r.department || 'No department', plant: 0, expenditure: 0, income: 0 }; d.plant++; d.expenditure = r2(d.expenditure + r.expenditure); d.income = r2(d.income + r.income); depts.set(d.department, d); }
    return { ...p, rows, byDepartment: [...depts.values()].map((d) => ({ ...d, net: r2(d.income - d.expenditure) })) };
  }
}

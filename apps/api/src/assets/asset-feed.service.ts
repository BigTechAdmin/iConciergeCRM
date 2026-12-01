import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { parseDelimited, toIsoDate, toNumber } from '../migration/csv';
import { AssetsService } from './assets.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * LIFECYCLE DATA AND FORECASTS FROM ASSET VISION (WP10.15, WP10.16; 0429)
 *
 * LGERP holds the financial record of infrastructure that Asset Vision
 * manages. Asset Vision's lifecycle file becomes condition assessments on the
 * matching assets, and its ten year forecast becomes the forecast for the
 * classes it covers. The combined forecast uses Asset Vision for a class it
 * has a current forecast for and LGERP's own renewal forecast for every other
 * class, so nothing is counted twice, and it can feed the long term financial
 * plan.
 *
 * The layouts below are a proposal to confirm against the council's Asset
 * Vision export. Columns are found by NAME, so the order does not matter.
 * ========================================================================== */
const WORK = ['renewal', 'maintenance', 'upgrade', 'new', 'operations'];

function columns(headers: string[]) {
  const hs = headers.map((h) => String(h || '').trim().toLowerCase().replace(/[^a-z0-9]/g, ''));
  return (...names: string[]) => {
    for (const n of names) { const at = hs.indexOf(n.replace(/[^a-z0-9]/g, '')); if (at >= 0) return at; }
    return -1;
  };
}
/** "2027", "2026/27", "2026-27", "FY2027" all mean the year ending 30 June 2027. */
export function fyEndYear(v: any): number | null {
  const s = String(v ?? '').trim().toUpperCase().replace(/^FY\s*/, '');
  let m = s.match(/^(\d{4})\s*[/-]\s*(\d{2}|\d{4})$/);
  if (m) {
    const a = Number(m[1]);
    const ok = m[2].length === 4 ? Number(m[2]) === a + 1 : (a + 1) % 100 === Number(m[2]);
    return ok ? a + 1 : null;
  }
  m = s.match(/^(\d{4})$/);
  return m ? Number(m[1]) : null;
}

@Injectable()
export class AssetFeedService {
  constructor(private readonly tenant: TenantService, private readonly assets: AssetsService) {}

  listImports(council: string) {
    return this.tenant.query(council,
      `SELECT f.id, f.import_number AS "importNumber", f.kind, f.source_system AS "sourceSystem", f.file_name AS "fileName",
              f.as_at::text AS "asAt", f.row_count AS "rowCount", f.applied_count AS "appliedCount", f.unmatched_count AS "unmatchedCount",
              f.is_current AS "isCurrent", f.created_at AS "createdAt", u.display_name AS "loadedBy"
         FROM property.asset_feed_import f LEFT JOIN platform.app_user u ON u.id = f.created_by
        ORDER BY f.created_at DESC LIMIT 200`);
  }

  async getImport(council: string, id: string) {
    const [f] = await this.tenant.query<any>(council,
      `SELECT id, import_number AS "importNumber", kind, file_name AS "fileName", as_at::text AS "asAt", row_count AS "rowCount",
              applied_count AS "appliedCount", unmatched_count AS "unmatchedCount", is_current AS "isCurrent" FROM property.asset_feed_import WHERE id=$1`, [id]);
    if (!f) throw new NotFoundException('That Asset Vision file is not there.');
    const rows = await this.tenant.query<any>(council,
      `SELECT r.row_no AS "rowNo", r.raw_line AS "rawLine", r.state, r.refusal, a.asset_number AS "assetNumber", a.name AS "assetName", cl.name AS "className"
         FROM property.asset_feed_row r LEFT JOIN property.asset a ON a.id=r.asset_id LEFT JOIN property.asset_class cl ON cl.id=r.class_id
        WHERE r.import_id=$1 ORDER BY r.row_no`, [id]);
    return { ...f, rows };
  }

  /** Record the Asset Vision identifier on an asset, so its rows match. */
  async setExternalRef(council: string, user: string | null, assetId: string, dto: any) {
    const ref = String(dto?.externalRef ?? '').trim() || null;
    return this.tenant.withUser(council, user, async (c) => {
      if (ref) {
        const [dup] = (await c.query(`SELECT asset_number FROM property.asset WHERE lower(external_ref)=lower($1) AND id<>$2`, [ref, assetId])).rows;
        if (dup) throw new BadRequestException(`${ref} is already recorded against asset ${dup.asset_number}. An Asset Vision identifier belongs to one asset.`);
      }
      const r = await c.query(`UPDATE property.asset SET external_ref=$2 WHERE id=$1`, [assetId, ref]);
      if (!r.rowCount) throw new NotFoundException('Asset not found');
      return { id: assetId, externalRef: ref };
    });
  }

  /** The lifecycle file: one row per asset, each becoming a condition
   *  assessment with method asset_vision. */
  async loadLifecycle(council: string, user: string | null, dto: any) {
    const parsed = parseDelimited(String(dto?.text || ''));
    if (!parsed.rows.length) throw new BadRequestException('There are no rows in that file.');
    const col = columns(parsed.headers);
    const cId = col('assetid', 'assetvisionid', 'avid', 'externalid', 'assetnumber', 'asset');
    const cCond = col('condition', 'conditionscore', 'conditionrating');
    const cLife = col('remaininglife', 'remainingusefullife', 'rul', 'remaininglifeyears');
    const cRepl = col('replacementcost', 'crc', 'currentreplacementcost');
    const cSat = col('costtosatisfactory', 'costtosatisfactorystandard', 'backlog');
    const cDate = col('assessmentdate', 'conditiondate', 'inspectiondate', 'date');
    const missing = [cId < 0 ? 'the asset identifier' : null, cCond < 0 ? 'the condition' : null].filter(Boolean);
    if (missing.length) throw new BadRequestException(`That file has no column for ${missing.join(' or ')}. The header read: ${parsed.headers.join(', ')}.`);
    const asAt = /^\d{4}-\d{2}-\d{2}$/.test(String(dto?.asAt || '')) ? dto.asAt : new Date().toISOString().slice(0, 10);
    return this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('ASSET_FEED_NUMBER') AS v`)).rows[0].v;
      const imp = (await c.query(
        `INSERT INTO property.asset_feed_import (import_number, kind, source_system, file_name, as_at, created_by) VALUES ($1,'lifecycle',$2,$3,$4,$5) RETURNING id`,
        [num, String(dto?.sourceSystem || 'Asset Vision'), dto?.fileName || null, asAt, user])).rows[0].id;
      let applied = 0, unmatched = 0, n = 0;
      const touched = new Set<string>();
      for (const row of parsed.rows) {
        n++;
        const ref = String(row[cId] ?? '').trim();
        const [a] = ref ? (await c.query(
          `SELECT id FROM property.asset WHERE lower(external_ref)=lower($1) UNION SELECT id FROM property.asset WHERE lower(asset_number)=lower($1) LIMIT 1`, [ref])).rows : [];
        const cond = toNumber(String(row[cCond] ?? ''));
        const life = cLife >= 0 && String(row[cLife] ?? '').trim() !== '' ? toNumber(String(row[cLife])) : null;
        const repl = cRepl >= 0 && String(row[cRepl] ?? '').trim() !== '' ? toNumber(String(row[cRepl])) : null;
        const sat = cSat >= 0 && String(row[cSat] ?? '').trim() !== '' ? toNumber(String(row[cSat])) : null;
        const rawDate = cDate >= 0 ? String(row[cDate] ?? '').trim() : '';
        const date = rawDate ? (/^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : toIsoDate(rawDate, 'DMY')) : asAt;
        const refusals = [
          !ref ? 'the row names no asset' : null,
          ref && !a ? `"${ref}" is not an Asset Vision identifier or asset number recorded in LGERP` : null,
          cond == null || !(cond >= 1 && cond <= 5) ? `"${row[cCond] ?? ''}" is not a condition from 1 to 5` : null,
          life != null && !(life >= 0) ? 'the remaining life is not a number of years' : null,
          !date ? `"${rawDate}" is not a date this product can read` : null,
          a && touched.has(a.id) ? 'the same asset appears earlier in the file' : null,
        ].filter(Boolean);
        if (refusals.length) {
          unmatched++;
          await c.query(`INSERT INTO property.asset_feed_row (import_id, row_no, raw_line, asset_id, state, refusal) VALUES ($1,$2,$3,$4,'unmatched',$5)`,
            [imp, n, row.join(','), a?.id || null, refusals.join('; ')]);
          continue;
        }
        touched.add(a.id);
        const as = (await c.query(
          `INSERT INTO property.asset_condition_assessment (asset_id, assessment_date, condition, method, assessor, remaining_life_years, cost_to_satisfactory, notes, created_by)
           VALUES ($1,$2,$3,'asset_vision',$4,$5,$6,$7,$8) RETURNING id`,
          [a.id, date, Math.round(cond!), String(dto?.sourceSystem || 'Asset Vision'), life == null ? null : Math.round(life!), r2(sat || 0), `From ${num}`, user])).rows[0].id;
        if (repl != null && repl > 0) await c.query(`UPDATE property.asset SET replacement_cost=$2 WHERE id=$1`, [a.id, r2(repl)]);
        /* The latest assessment rolls onto the asset exactly as one typed in does. */
        const latest = (await c.query(`SELECT condition, cost_to_satisfactory, remaining_life_years, assessment_date FROM property.asset_condition_assessment WHERE asset_id=$1 ORDER BY assessment_date DESC, created_at DESC LIMIT 1`, [a.id])).rows[0];
        await c.query(`UPDATE property.asset SET condition=$2, cost_to_satisfactory=$3, assessed_remaining_life=$4, last_assessed_date=$5 WHERE id=$1`,
          [a.id, latest.condition, r2(latest.cost_to_satisfactory), latest.remaining_life_years, latest.assessment_date]);
        await c.query(`INSERT INTO property.asset_feed_row (import_id, row_no, raw_line, asset_id, state, assessment_id) VALUES ($1,$2,$3,$4,'applied',$5)`, [imp, n, row.join(','), a.id, as]);
        applied++;
      }
      await c.query(`UPDATE property.asset_feed_import SET row_count=$2, applied_count=$3, unmatched_count=$4 WHERE id=$1`, [imp, n, applied, unmatched]);
      return { id: imp, importNumber: num, rows: n, applied, unmatched };
    });
  }

  /** The ten year forecast file: class, financial year, kind of work, amount.
   *  Loading one makes it the current forecast; earlier ones are kept. A file
   *  with any row that does not resolve is refused whole, because a forecast
   *  missing one class's year is a forecast that is short by an amount nobody
   *  can see. */
  async loadForecast(council: string, user: string | null, dto: any) {
    const parsed = parseDelimited(String(dto?.text || ''));
    if (!parsed.rows.length) throw new BadRequestException('There are no rows in that file.');
    const col = columns(parsed.headers);
    const cClass = col('assetclass', 'class', 'category', 'assetcategory');
    const cYear = col('financialyear', 'year', 'fy', 'forecastyear');
    const cType = col('worktype', 'type', 'expenditure', 'expendituretype');
    const cAmt = col('amount', 'cost', 'forecast', 'value');
    const missing = [cClass < 0 ? 'the asset class' : null, cYear < 0 ? 'the financial year' : null, cAmt < 0 ? 'the amount' : null].filter(Boolean);
    if (missing.length) throw new BadRequestException(`That file has no column for ${missing.join(', ')}. The header read: ${parsed.headers.join(', ')}.`);
    const classes = await this.tenant.query<any>(council, `SELECT id, code, name FROM property.asset_class`);
    const findClass = (v: string) => classes.find((k) => k.code.toLowerCase() === v.toLowerCase() || k.name.toLowerCase() === v.toLowerCase());
    const good: any[] = []; const bad: string[] = [];
    parsed.rows.forEach((row, i) => {
      const cls = findClass(String(row[cClass] ?? '').trim());
      const year = fyEndYear(row[cYear]);
      const type = cType >= 0 ? String(row[cType] ?? '').trim().toLowerCase() || 'renewal' : 'renewal';
      const amt = toNumber(String(row[cAmt] ?? ''));
      const why = [
        !cls ? `"${row[cClass] ?? ''}" is not an asset class` : null,
        !year ? `"${row[cYear] ?? ''}" is not a financial year` : null,
        !WORK.includes(type) ? `"${type}" is not renewal, maintenance, upgrade, new or operations` : null,
        amt == null || amt < 0 ? `"${row[cAmt] ?? ''}" is not an amount` : null,
      ].filter(Boolean);
      if (why.length) bad.push(`Row ${i + 1}: ${why.join('; ')}`);
      else good.push({ classId: cls.id, year, type, amount: r2(amt) });
    });
    if (bad.length) throw new BadRequestException(`The forecast was not loaded, because ${bad.length} row(s) could not be read. ${bad.slice(0, 8).join('. ')}${bad.length > 8 ? '. And more.' : '.'}`);
    return this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('ASSET_FEED_NUMBER') AS v`)).rows[0].v;
      await c.query(`UPDATE property.asset_feed_import SET is_current=false WHERE kind='forecast' AND is_current`);
      const imp = (await c.query(
        `INSERT INTO property.asset_feed_import (import_number, kind, source_system, file_name, as_at, row_count, applied_count, is_current, created_by)
         VALUES ($1,'forecast',$2,$3,current_date,$4,$4,true,$5) RETURNING id`,
        [num, String(dto?.sourceSystem || 'Asset Vision'), dto?.fileName || null, good.length, user])).rows[0].id;
      for (const g of good) {
        await c.query(`INSERT INTO property.asset_forecast (import_id, class_id, fy_end_year, work_type, amount) VALUES ($1,$2,$3,$4,$5)`, [imp, g.classId, g.year, g.type, g.amount]);
      }
      return { id: imp, importNumber: num, rows: good.length, classes: new Set(good.map((g) => g.classId)).size };
    });
  }

  /** WP10.16: the ten year forecast by class and year, Asset Vision's where it
   *  has a current forecast for the class and LGERP's renewal forecast where it
   *  does not. Years are financial years by the year they end (2027 is 2026/27). */
  async combinedForecast(council: string, horizon = 10, firstFyEnd?: number) {
    const h = Math.max(1, Math.min(20, Number(horizon) || 10));
    const now = new Date();
    const start = firstFyEnd || (now.getUTCMonth() >= 6 ? now.getUTCFullYear() + 2 : now.getUTCFullYear() + 1);
    const years = Array.from({ length: h }, (_, i) => start + i);
    const av = await this.tenant.query<any>(council,
      `SELECT f.class_id, cl.name AS class_name, f.fy_end_year, f.work_type, sum(f.amount) AS amount
         FROM property.asset_forecast f JOIN property.asset_feed_import i ON i.id=f.import_id AND i.is_current
         JOIN property.asset_class cl ON cl.id=f.class_id
        GROUP BY f.class_id, cl.name, f.fy_end_year, f.work_type`);
    const avClasses = new Set(av.map((r) => r.class_id));
    const [cur] = await this.tenant.query<any>(council, `SELECT import_number, created_at FROM property.asset_feed_import WHERE kind='forecast' AND is_current`);
    /* LGERP's own: each asset's renewal year from its remaining life, by the
       financial year that calendar year falls in (taken as the year ending in
       June of the year after, the conservative reading). */
    const rf = await this.assets.renewalForecast(council, h + 2);
    const assetClass = await this.tenant.query<any>(council, `SELECT a.id, a.class_id, cl.name FROM property.asset a JOIN property.asset_class cl ON cl.id=a.class_id`);
    const clsOf = new Map(assetClass.map((a) => [a.id, a]));
    const byClass = new Map<string, { classId: string; className: string; source: string; values: number[] }>();
    const slot = (classId: string, className: string, source: string) => {
      if (!byClass.has(classId)) byClass.set(classId, { classId, className, source, values: years.map(() => 0) });
      return byClass.get(classId)!;
    };
    for (const a of rf.assets || []) {
      const k = clsOf.get(a.id); if (!k || avClasses.has(k.class_id) || a.renewalYear == null) continue;
      const fy = Number(a.renewalYear) <= rf.thisYear ? start : Number(a.renewalYear) + 1;
      const at = years.indexOf(fy); if (at < 0) continue;
      const s = slot(k.class_id, k.name, 'lgerp'); s.values[at] = r2(s.values[at] + Number(a.renewalCost || 0));
    }
    for (const r of av) {
      const at = years.indexOf(Number(r.fy_end_year)); if (at < 0) continue;
      const s = slot(r.class_id, r.class_name, 'asset_vision'); s.values[at] = r2(s.values[at] + Number(r.amount));
    }
    const classes = [...byClass.values()].sort((a, b) => a.className.localeCompare(b.className));
    const totals = years.map((_, i) => r2(classes.reduce((t, c) => t + c.values[i], 0)));
    const label = (y: number) => `${y - 1}/${String(y % 100).padStart(2, '0')}`;
    return {
      years: years.map((y) => ({ fyEndYear: y, label: label(y) })),
      currentForecast: cur ? { importNumber: cur.import_number, loadedAt: cur.created_at } : null,
      classes, totals, total: r2(totals.reduce((t, v) => t + v, 0)),
    };
  }

  /** WP10.15: every asset with a location, for the map beside the register. */
  mapPoints(council: string, q: any = {}) {
    const p: any[] = []; const where = [`a.latitude IS NOT NULL`, `a.longitude IS NOT NULL`, `a.status <> 'disposed'`];
    if (q.classId) { p.push(q.classId); where.push(`a.class_id=$${p.length}`); }
    return this.tenant.query(council,
      `SELECT a.id, a.asset_number AS "assetNumber", a.name, cl.name AS "className", a.condition, a.criticality,
              a.latitude::float AS lat, a.longitude::float AS lng, a.external_ref AS "externalRef"
         FROM property.asset a JOIN property.asset_class cl ON cl.id=a.class_id
        WHERE ${where.join(' AND ')} ORDER BY cl.name, a.asset_number LIMIT 5000`, p);
  }
}

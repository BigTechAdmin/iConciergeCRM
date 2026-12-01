import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { parseCsv, csvCell } from '../contributions/dc-common';
import { AssetsService } from './assets.service';

import { round2 } from '../common/money';
/* =============================================================================
 * ROADS AND OTHER LINEAR ASSETS, AND REVALUING A WHOLE CLASS FROM A
 * SPREADSHEET (the Lockhart demonstration, 12 November).
 *
 * "Your unit rates, your GPS ... can you drill down and give us an example of
 * that?" and "can you automatically upload a new valuation sheet? ... export to
 * CSV, update it, and then import it again."
 *
 * An asset can carry its dimensions (length, width, area), its surface and
 * road hierarchy, where it starts and ends (chainage, a description and the
 * coordinates), and a unit rate. With a unit rate the replacement cost is the
 * quantity times the rate: area for a rate per square metre, length for a rate
 * per metre, one for a rate per item.
 *
 * The revaluation sheet is a class's assets as a CSV. The valuer fills in the
 * new fair value (and, if they have them, a new unit rate, condition or
 * remaining life), and the sheet is loaded back: every asset with a new fair
 * value is revalued through the ordinary revaluation, with its journal, as if
 * it had been done one at a time. A preview shows what would happen first.
 * ===========================================================================*/
const num = (v: any): number | null => { if (v == null || String(v).trim() === '') return null; const n = Number(String(v).replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : null; };

const SHEET_COLUMNS = [
  'Asset Number', 'Name', 'Location', 'Road Hierarchy', 'Surface', 'Length (m)', 'Width (m)', 'Area (m2)',
  'Unit Rate', 'Rate Basis (m2, m or each)', 'Condition (1-5)', 'Current Fair Value', 'Carrying Amount', 'Replacement Cost',
  'New Fair Value', 'Remaining Life (years)',
];

@Injectable()
export class LinearAssetsService {
  constructor(private readonly tenant: TenantService, private readonly assets: AssetsService) {}

  async linear(council: string, id: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT id, asset_number AS "assetNumber", road_hierarchy AS "roadHierarchy", surface_type AS "surfaceType",
              length_m AS "lengthM", width_m AS "widthM", area_m2 AS "areaM2",
              start_chainage_m AS "startChainageM", end_chainage_m AS "endChainageM",
              start_description AS "startDescription", end_description AS "endDescription",
              start_lat AS "startLat", start_lng AS "startLng", end_lat AS "endLat", end_lng AS "endLng",
              unit_rate AS "unitRate", unit_rate_basis AS "unitRateBasis", replacement_cost AS "replacementCost"
         FROM property.asset WHERE id = $1`, [id]))[0];
    if (!r) throw new NotFoundException('Asset not found');
    return r;
  }

  /** The quantity a unit rate applies to. */
  static quantity(basis: string | null, lengthM: number | null, areaM2: number | null): number | null {
    if (basis === 'm2') return areaM2;
    if (basis === 'm') return lengthM;
    if (basis === 'each') return 1;
    return null;
  }

  async saveLinear(council: string, user: string | null, id: string, b: any) {
    await this.linear(council, id);
    const lengthM = num(b?.lengthM), widthM = num(b?.widthM);
    let areaM2 = num(b?.areaM2);
    if (areaM2 == null && lengthM != null && widthM != null) areaM2 = round2(lengthM * widthM);
    for (const [k, v] of [['length', lengthM], ['width', widthM], ['area', areaM2]] as const) if (v != null && v < 0) throw new BadRequestException(`The ${k} cannot be negative.`);
    const coords = ['startLat', 'startLng', 'endLat', 'endLng'].map((k) => num(b?.[k]));
    if ((coords[0] != null && Math.abs(coords[0]) > 90) || (coords[2] != null && Math.abs(coords[2]) > 90)) throw new BadRequestException('A latitude is between -90 and 90.');
    if ((coords[1] != null && Math.abs(coords[1]) > 180) || (coords[3] != null && Math.abs(coords[3]) > 180)) throw new BadRequestException('A longitude is between -180 and 180.');
    const unitRate = num(b?.unitRate);
    if (unitRate != null && unitRate < 0) throw new BadRequestException('A unit rate cannot be negative.');
    const basis = ['m2', 'm', 'each'].includes(b?.unitRateBasis) ? b.unitRateBasis : null;
    if (unitRate != null && !basis) throw new BadRequestException('Say what the unit rate is per: square metre, metre or each.');
    const qty = LinearAssetsService.quantity(basis, lengthM, areaM2);
    if (unitRate != null && qty == null) throw new BadRequestException(basis === 'm2' ? 'A rate per square metre needs the area (or the length and width).' : 'A rate per metre needs the length.');
    const replacement = unitRate != null && qty != null ? round2(unitRate * qty) : null;
    const txt = (v: any, n = 120) => String(v ?? '').trim().slice(0, n) || null;
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.asset SET road_hierarchy=$2, surface_type=$3, length_m=$4, width_m=$5, area_m2=$6, start_chainage_m=$7, end_chainage_m=$8,
              start_description=$9, end_description=$10, start_lat=$11, start_lng=$12, end_lat=$13, end_lng=$14, unit_rate=$15, unit_rate_basis=$16,
              replacement_cost = COALESCE($17, replacement_cost),
              latitude = COALESCE(latitude, $11), longitude = COALESCE(longitude, $12)
        WHERE id=$1`,
      [id, txt(b?.roadHierarchy, 60), txt(b?.surfaceType, 60), lengthM, widthM, areaM2, num(b?.startChainageM), num(b?.endChainageM),
       txt(b?.startDescription), txt(b?.endDescription), coords[0], coords[1], coords[2], coords[3], unitRate, basis, replacement]));
    return this.linear(council, id);
  }

  /** A class's assets as a revaluation sheet (CSV). */
  async sheet(council: string, classId: string): Promise<string> {
    const cls = (await this.tenant.query<any>(council, `SELECT name FROM property.asset_class WHERE id = $1`, [classId]))[0];
    if (!cls) throw new NotFoundException('That asset class does not exist.');
    const rows = await this.tenant.query<any>(council,
      `SELECT asset_number, name, location, road_hierarchy, surface_type, length_m, width_m, area_m2, unit_rate, unit_rate_basis, condition,
              fair_value, round((acquisition_cost - accumulated_depreciation)::numeric,2) AS carrying, replacement_cost
         FROM property.asset WHERE class_id = $1 AND status <> 'disposed' ORDER BY asset_number`, [classId]);
    const lines = [SHEET_COLUMNS.map(csvCell).join(',')];
    for (const r of rows) {
      lines.push([r.asset_number, r.name, r.location, r.road_hierarchy, r.surface_type, r.length_m, r.width_m, r.area_m2, r.unit_rate, r.unit_rate_basis,
        r.condition, r.fair_value, r.carrying, r.replacement_cost, '', ''].map(csvCell).join(','));
    }
    return lines.join('\r\n') + '\r\n';
  }

  /** Load a filled-in revaluation sheet. `preview` says what would happen and changes nothing. */
  async importSheet(council: string, user: string | null, b: any) {
    const rows = parseCsv(String(b?.csv || ''));
    if (!rows.length) throw new BadRequestException('The sheet is empty. Download the revaluation sheet for the class, fill in the New Fair Value column and load it again.');
    if (!('asset_number' in rows[0])) throw new BadRequestException('The sheet has no Asset Number column. Use the revaluation sheet downloaded from this screen.');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(b?.date || '')) ? b.date : new Date().toISOString().slice(0, 10);
    const preview = b?.preview !== false;
    const batch = `REVAL-${date}-${Date.now().toString(36).toUpperCase()}`;
    const results: any[] = [];
    let revalued = 0, updated = 0, total = 0;
    for (const r of rows) {
      const numStr = String(r.asset_number || '').trim();
      if (!numStr) continue;
      const a = (await this.tenant.query<any>(council,
        `SELECT id, asset_number, status, round((acquisition_cost - accumulated_depreciation)::numeric,2) AS carrying, length_m, area_m2, unit_rate_basis
           FROM property.asset WHERE asset_number = $1`, [numStr]))[0];
      if (!a) { results.push({ assetNumber: numStr, outcome: 'not found', detail: 'No asset has this number. Nothing was changed for this row.' }); continue; }
      if (a.status === 'disposed') { results.push({ assetNumber: numStr, outcome: 'skipped', detail: 'The asset is disposed.' }); continue; }
      const newFair = num(r.new_fair_value);
      const unitRate = num(r.unit_rate);
      const basis = ['m2', 'm', 'each'].includes(String(r.rate_basis_m2_m_or_each || '').trim()) ? String(r.rate_basis_m2_m_or_each).trim() : a.unit_rate_basis;
      const condition = num(r.condition_1_5);
      if (condition != null && !(condition >= 1 && condition <= 5)) { results.push({ assetNumber: numStr, outcome: 'refused', detail: 'Condition is 1 (excellent) to 5 (very poor).' }); continue; }
      if (newFair != null && newFair < 0) { results.push({ assetNumber: numStr, outcome: 'refused', detail: 'A fair value cannot be negative.' }); continue; }
      const changes: string[] = [];
      if (!preview) {
        if (unitRate != null || condition != null) {
          const qty = LinearAssetsService.quantity(basis, a.length_m != null ? Number(a.length_m) : null, a.area_m2 != null ? Number(a.area_m2) : null);
          await this.tenant.withUser(council, user, (c) => c.query(
            `UPDATE property.asset SET unit_rate = COALESCE($2, unit_rate), unit_rate_basis = COALESCE($3, unit_rate_basis), condition = COALESCE($4, condition),
                    replacement_cost = CASE WHEN $2::numeric IS NOT NULL AND $5::numeric IS NOT NULL THEN round(($2::numeric * $5::numeric), 2) ELSE replacement_cost END
              WHERE id = $1`, [a.id, unitRate, unitRate != null ? basis : null, condition, qty]));
          updated++;
        }
        if (newFair != null) {
          await this.assets.revalue(council, user, a.id, { fairValue: newFair, date, remainingLifeYears: num(r.remaining_life_years) ?? undefined });
          await this.tenant.withUser(council, user, (c) => c.query(
            `UPDATE property.asset_revaluation SET batch = $2 WHERE id = (SELECT id FROM property.asset_revaluation WHERE asset_id = $1 ORDER BY created_at DESC LIMIT 1)`, [a.id, batch]));
          revalued++;
        }
      }
      if (unitRate != null) changes.push(`unit rate ${unitRate}`);
      if (condition != null) changes.push(`condition ${condition}`);
      if (newFair != null) { changes.push(`fair value ${Number(a.carrying).toFixed(2)} to ${newFair.toFixed(2)}`); total = round2(total + newFair - Number(a.carrying)); }
      results.push({ assetNumber: numStr, outcome: changes.length ? (preview ? 'would change' : 'changed') : 'no change', detail: changes.join(', ') || 'Nothing filled in for this asset.', increment: newFair != null ? round2(newFair - Number(a.carrying)) : null });
    }
    return { preview, date, batch: preview ? null : batch, rows: results.length, revalued: preview ? results.filter((x) => x.increment != null).length : revalued, otherUpdates: updated, netChange: total, results: results.slice(0, 1000) };
  }
}

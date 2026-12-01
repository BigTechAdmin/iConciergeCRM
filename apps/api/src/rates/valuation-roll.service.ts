import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RatesService } from './rates.service';

import { round2 } from '../common/money';
/* =============================================================================
 * THE LANDGATE VALUATION ROLL AND VALUATION REVIEWS (M06 WP01.15, WP01.24,
 * WP01.16, WP01.09; migration 0361)
 *
 * THE ROLL is read with a header row, and the columns are found by name so a
 * Landgate extract can be taken as it comes: the valuation number (also read
 * as "valuation_no", "val_no", "pin"), the assessment number where the extract
 * carries one, the address, the GRV and the UV. A line with both is two
 * valuations. Staging matches and compares; nothing changes until it is applied.
 *
 * APPLYING records each changed or first valuation as the property's current
 * valuation from the roll's effective date, and, where asked, raises the
 * interim rate on every assessment whose value changed (RatesService.interimRate,
 * which back-rates when the effective date is in an earlier year).
 * ========================================================================== */
const ALIASES: Record<string, string[]> = {
  valuation_number: ['valuation_number', 'valuation_no', 'val_no', 'valno', 'pin', 'land_id', 'valuation_id'],
  assessment_number: ['assessment_number', 'assessment', 'assessment_no', 'rates_assessment'],
  address: ['address', 'property_address', 'street_address', 'situation'],
  grv: ['grv', 'gross_rental_value', 'gross_rental'],
  uv: ['uv', 'unimproved_value', 'unimproved'],
};

@Injectable()
export class ValuationRollService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService) {}

  private parse(text: string) {
    const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
    const split = (x: string) => { const out: string[] = []; let f = '', q = false; for (let i = 0; i < x.length; i++) { const c = x[i]; if (q) { if (c === '"') { if (x[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; } else if (c === '"') q = true; else if (c === ',' || c === '|' || c === '\t') { out.push(f); f = ''; } else f += c; } out.push(f); return out.map((v) => v.trim()); };
    const head = split(lines[0] || '').map((h) => h.toLowerCase().replace(/[\s-]+/g, '_'));
    const idx: Record<string, number> = {};
    for (const [k, al] of Object.entries(ALIASES)) idx[k] = head.findIndex((h) => al.includes(h));
    if (idx.valuation_number < 0 && idx.assessment_number < 0) throw new BadRequestException('The roll needs a valuation number or an assessment number column.');
    if (idx.grv < 0 && idx.uv < 0) throw new BadRequestException('The roll needs a GRV or a UV column.');
    return lines.slice(1).map((l) => split(l)).map((r) => ({
      valuationNumber: idx.valuation_number >= 0 ? r[idx.valuation_number] || null : null,
      assessmentNumber: idx.assessment_number >= 0 ? r[idx.assessment_number] || null : null,
      address: idx.address >= 0 ? r[idx.address] || null : null,
      grv: idx.grv >= 0 && r[idx.grv] !== '' ? Number(String(r[idx.grv]).replace(/[$,]/g, '')) : null,
      uv: idx.uv >= 0 && r[idx.uv] !== '' ? Number(String(r[idx.uv]).replace(/[$,]/g, '')) : null,
    }));
  }

  /** Stage a roll: match each line and compare it with the current valuation. */
  async stage(council: string, user: string | null, dto: any) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dto.effectiveDate || ''))) throw new BadRequestException('Give the date of valuation the roll takes effect from.');
    const text = String(dto.content || '');
    if (!text.trim()) throw new BadRequestException('The roll is empty.');
    if (text.length > 50 * 1024 * 1024) throw new BadRequestException('The roll is larger than 50 MB.');
    const rows = this.parse(text);
    return this.tenant.withUser(council, user, async (c) => {
      const importId = (await c.query(`INSERT INTO property.valuation_roll_import (imported_by, file_name, effective_date) VALUES ($1,$2,$3) RETURNING id`,
        [user, String(dto.fileName || 'landgate-roll.csv').slice(0, 200), dto.effectiveDate])).rows[0].id;
      let n = 0; const counts = { changed: 0, unchanged: 0, first: 0, unmatched: 0 };
      for (const r of rows) {
        let prop: any = null;
        if (r.valuationNumber) prop = (await c.query(`SELECT id FROM property.property WHERE landgate_valuation_number=$1 LIMIT 1`, [r.valuationNumber])).rows[0];
        if (!prop && r.assessmentNumber) prop = (await c.query(`SELECT property_id AS id FROM property.rate_assessment WHERE assessment_number=$1 LIMIT 1`, [r.assessmentNumber])).rows[0];
        const asmt = prop ? (await c.query(`SELECT id FROM property.rate_assessment WHERE property_id=$1 AND status='active' ORDER BY created_at LIMIT 1`, [prop.id])).rows[0] : null;
        const curV = prop ? (await c.query(`SELECT annual_value, land_value FROM property.valuation WHERE property_id=$1 AND is_current ORDER BY effective_date DESC NULLS LAST LIMIT 1`, [prop.id])).rows[0] : null;
        for (const basis of ['grv', 'uv'] as const) {
          const nv = r[basis];
          if (nv == null || isNaN(nv) || nv < 0) continue;
          const old = curV ? (basis === 'grv' ? curV.annual_value : curV.land_value) : null;
          const status = !prop ? 'unmatched' : old == null || Number(old) === 0 ? 'first' : Math.abs(Number(old) - nv) < 0.5 ? 'unchanged' : 'changed';
          counts[status as keyof typeof counts]++;
          n++;
          await c.query(
            `INSERT INTO property.valuation_roll_line (import_id, line_no, valuation_number, assessment_ref, address, basis, new_value, old_value, property_id, assessment_id, match_status, change_pct)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [importId, n, r.valuationNumber, r.assessmentNumber, r.address, basis, nv, old != null ? Number(old) : null, prop?.id || null, asmt?.id || null, status,
             old != null && Number(old) > 0 ? round2(((nv - Number(old)) / Number(old)) * 100) : null]);
        }
      }
      await c.query(`UPDATE property.valuation_roll_import SET rows=$2, changed=$3, unchanged=$4, first_valuation=$5, unmatched=$6 WHERE id=$1`,
        [importId, n, counts.changed, counts.unchanged, counts.first, counts.unmatched]);
      return { importId, rows: n, ...counts };
    });
  }

  async imports(council: string) {
    return this.tenant.query<any>(council,
      `SELECT i.id, i.imported_at AS "importedAt", u.display_name AS "importedBy", i.file_name AS "fileName", to_char(i.effective_date,'YYYY-MM-DD') AS "effectiveDate",
              i.status, i.rows, i.changed, i.unchanged, i.first_valuation AS "firstValuation", i.unmatched, i.applied_at AS "appliedAt", i.interim_total AS "interimTotal"
         FROM property.valuation_roll_import i LEFT JOIN platform.app_user u ON u.id=i.imported_by ORDER BY i.imported_at DESC LIMIT 50`);
  }

  /** The reconciliation and the valuation change report for one import. */
  async report(council: string, importId: string, opts: { status?: string; threshold?: number } = {}) {
    const [imp] = await this.tenant.query<any>(council, `SELECT id, status, to_char(effective_date,'YYYY-MM-DD') AS "effectiveDate", rows, changed, unchanged, first_valuation AS "firstValuation", unmatched FROM property.valuation_roll_import WHERE id=$1`, [importId]);
    if (!imp) throw new NotFoundException('Import not found');
    const threshold = opts.threshold != null && !isNaN(Number(opts.threshold)) ? Number(opts.threshold) : 10;
    const byCat = await this.tenant.query<any>(council,
      `SELECT COALESCE(cat.name, '(no assessment)') AS category, l.basis, count(*)::int AS lines,
              count(*) FILTER (WHERE l.match_status='changed')::int AS changed, COALESCE(sum(l.old_value),0) AS "oldTotal", COALESCE(sum(l.new_value) FILTER (WHERE l.match_status <> 'unmatched'),0) AS "newTotal",
              count(*) FILTER (WHERE abs(l.change_pct) > $2)::int AS "overThreshold"
         FROM property.valuation_roll_line l LEFT JOIN property.rate_assessment ra ON ra.id=l.assessment_id LEFT JOIN property.rating_category cat ON cat.id=ra.rating_category_id
        WHERE l.import_id=$1 GROUP BY 1, 2 ORDER BY 1, 2`, [importId, threshold]);
    const params: any[] = [importId];
    let where = 'l.import_id=$1';
    if (opts.status && ['changed', 'unchanged', 'first', 'unmatched'].includes(opts.status)) { params.push(opts.status); where += ` AND l.match_status=$${params.length}`; }
    const lines = await this.tenant.query<any>(council,
      `SELECT l.line_no AS "lineNo", l.valuation_number AS "valuationNumber", COALESCE(ra.assessment_number, l.assessment_ref) AS "assessmentNumber",
              COALESCE(p.formatted_address, l.address) AS address, l.basis, l.old_value AS "oldValue", l.new_value AS "newValue", l.change_pct AS "changePct",
              l.match_status AS status, l.interim_amount AS "interimAmount"
         FROM property.valuation_roll_line l LEFT JOIN property.property p ON p.id=l.property_id LEFT JOIN property.rate_assessment ra ON ra.id=l.assessment_id
        WHERE ${where} ORDER BY abs(COALESCE(l.change_pct, 0)) DESC, l.line_no LIMIT 2000`, params);
    return { ...imp, threshold, byCategory: byCat.map((r) => ({ ...r, oldTotal: round2(r.oldTotal), newTotal: round2(r.newTotal) })), lines };
  }

  /** Record the valuations, and raise the interim rates where asked. */
  async apply(council: string, user: string | null, importId: string, dto: any) {
    const [imp] = await this.tenant.query<any>(council, `SELECT id, status, to_char(effective_date,'YYYY-MM-DD') AS eff FROM property.valuation_roll_import WHERE id=$1`, [importId]);
    if (!imp) throw new NotFoundException('Import not found');
    if (imp.status !== 'staged') throw new BadRequestException('This roll has already been applied or discarded.');
    const lines = await this.tenant.query<any>(council,
      `SELECT property_id, assessment_id, basis, new_value FROM property.valuation_roll_line WHERE import_id=$1 AND match_status IN ('changed','first') ORDER BY line_no`, [importId]);
    const byProp = new Map<string, { asmt: string | null; grv?: number; uv?: number }>();
    for (const l of lines) { const e = byProp.get(l.property_id) || { asmt: l.assessment_id }; (e as any)[l.basis] = Number(l.new_value); byProp.set(l.property_id, e); }
    await this.tenant.withUser(council, user, async (c) => {
      for (const [pid, v] of byProp) {
        const cur = (await c.query(`SELECT annual_value, land_value FROM property.valuation WHERE property_id=$1 AND is_current ORDER BY effective_date DESC NULLS LAST LIMIT 1`, [pid])).rows[0];
        await c.query(`UPDATE property.valuation SET is_current=false WHERE property_id=$1 AND is_current`, [pid]);
        await c.query(
          `INSERT INTO property.valuation (property_id, source, valuation_type, land_value, annual_value, effective_date, is_current, notes, created_by)
           VALUES ($1,'landgate','WA',$2,$3,$4,true,$5,$6)`,
          [pid, v.uv ?? cur?.land_value ?? null, v.grv ?? cur?.annual_value ?? null, imp.eff, `Landgate roll applied ${new Date().toISOString().slice(0, 10)}`, user]);
      }
      await c.query(`UPDATE property.valuation_roll_import SET status='applied', applied_at=now(), applied_by=$2 WHERE id=$1`, [importId, user]);
    });
    let interimTotal = 0; const failed: string[] = []; let interims = 0;
    if (dto.raiseInterims === true) {
      for (const [, v] of byProp) {
        if (!v.asmt) continue;
        try {
          const r = await this.rates.interimRate(council, user, v.asmt, { effectiveDate: imp.eff, reason: 'Landgate valuation roll', issueNotice: dto.issueNotices === true });
          interimTotal = round2(interimTotal + r.total); if (r.lines.length) interims++;
          await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.valuation_roll_line SET interim_amount=$3 WHERE import_id=$1 AND assessment_id=$2`, [importId, v.asmt, r.total]));
        } catch (e: any) { failed.push(`${v.asmt}: ${e?.message || e}`); }
      }
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.valuation_roll_import SET interim_total=$2 WHERE id=$1`, [importId, interimTotal]));
    }
    return { importId, valuationsRecorded: byProp.size, interims, interimTotal, failed };
  }

  async discard(council: string, user: string | null, importId: string) {
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.valuation_roll_import SET status='discarded' WHERE id=$1 AND status='staged' RETURNING id`, [importId]));
    if (!r.rowCount) throw new BadRequestException('Only a staged roll can be discarded.');
    return { importId, discarded: true };
  }

  /** A valuation review on one assessment: a new value and, where it changes,
   *  a new rating category (UV to GRV), from a date, with the interim. */
  async review(council: string, user: string | null, assessmentId: string, dto: any) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dto.effectiveDate || ''))) throw new BadRequestException('Give the date the review takes effect.');
    const basis = dto.basis === 'uv' ? 'uv' : 'grv';
    const value = Number(dto.value);
    if (!(value > 0)) throw new BadRequestException('Give the new value.');
    const [a] = await this.tenant.query<any>(council,
      `SELECT ra.id, ra.property_id, ra.rating_category_id,
              (SELECT rc.value_basis FROM property.rate_config rc JOIN property.financial_year fy ON fy.id=rc.financial_year_id AND fy.is_current
                WHERE rc.rating_category_id=ra.rating_category_id AND rc.ad_valorem ORDER BY rc.value_basis NULLS LAST LIMIT 1) AS basis
         FROM property.rate_assessment ra WHERE ra.id=$1`, [assessmentId]);
    if (!a) throw new NotFoundException('Assessment not found');
    if (dto.ratingCategoryId) {
      const [cat] = await this.tenant.query<any>(council, `SELECT id FROM property.rating_category WHERE id=$1`, [dto.ratingCategoryId]);
      if (!cat) throw new BadRequestException('That rating category does not exist.');
    }
    const toCat = dto.ratingCategoryId || a.rating_category_id;
    const [toBasis] = await this.tenant.query<any>(council,
      `SELECT rc.value_basis FROM property.rate_config rc JOIN property.financial_year fy ON fy.id=rc.financial_year_id AND fy.is_current WHERE rc.rating_category_id=$1 AND rc.ad_valorem ORDER BY rc.value_basis NULLS LAST LIMIT 1`, [toCat]);
    await this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT annual_value, land_value FROM property.valuation WHERE property_id=$1 AND is_current ORDER BY effective_date DESC NULLS LAST LIMIT 1`, [a.property_id])).rows[0];
      await c.query(`UPDATE property.valuation SET is_current=false WHERE property_id=$1 AND is_current`, [a.property_id]);
      await c.query(`INSERT INTO property.valuation (property_id, source, valuation_type, land_value, annual_value, effective_date, is_current, notes, created_by) VALUES ($1,'review','WA',$2,$3,$4,true,$5,$6)`,
        [a.property_id, basis === 'uv' ? value : cur?.land_value ?? null, basis === 'grv' ? value : cur?.annual_value ?? null, dto.effectiveDate, String(dto.reason || 'Valuation review').slice(0, 200), user]);
      if (toCat !== a.rating_category_id) {
        const code = (await c.query(`SELECT code FROM property.rating_category WHERE id=$1`, [toCat])).rows[0]?.code;
        await c.query(`UPDATE property.rate_assessment SET rating_category_id=$2, rating_category=$3 WHERE id=$1`, [assessmentId, toCat, code]);
      }
    });
    const interim = await this.rates.interimRate(council, user, assessmentId, { effectiveDate: dto.effectiveDate, reason: String(dto.reason || 'Valuation review'), issueNotice: dto.issueNotice !== false });
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.valuation_review (assessment_id, effective_date, from_category_id, to_category_id, from_basis, to_basis, new_value, reason, interim_total, notice_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [assessmentId, dto.effectiveDate, a.rating_category_id, toCat, a.basis || null, toBasis?.value_basis || null, value, dto.reason || null, interim.total, interim.noticeId || null, user])).rows[0].id);
    return { reviewId: id, ...interim };
  }

  /** Reviews in a period, and the UV to GRV ones among them. */
  async reviews(council: string, opts: { from?: string; to?: string } = {}) {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.from || '')) ? opts.from : '1900-01-01';
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.to || '')) ? opts.to : '2999-12-31';
    const rows = await this.tenant.query<any>(council,
      `SELECT v.id, ra.assessment_number AS "assessmentNumber", p.formatted_address AS address, to_char(v.effective_date,'YYYY-MM-DD') AS "effectiveDate",
              fc.name AS "fromCategory", tc.name AS "toCategory", v.from_basis AS "fromBasis", v.to_basis AS "toBasis", v.new_value AS "newValue",
              v.interim_total AS "interimTotal", n.notice_number AS "noticeNumber", v.reason
         FROM property.valuation_review v JOIN property.rate_assessment ra ON ra.id=v.assessment_id LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.rating_category fc ON fc.id=v.from_category_id LEFT JOIN property.rating_category tc ON tc.id=v.to_category_id
         LEFT JOIN property.rate_notice n ON n.id=v.notice_id
        WHERE v.effective_date BETWEEN $1::date AND $2::date ORDER BY v.effective_date DESC`, [from, to]);
    return { rows, uvToGrv: rows.filter((r) => r.fromBasis === 'uv' && r.toBasis === 'grv').length, interimTotal: round2(rows.reduce((t, r) => t + Number(r.interimTotal), 0)) };
  }
}

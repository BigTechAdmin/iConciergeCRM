import { Injectable, BadRequestException, NotFoundException, OnModuleInit } from '@nestjs/common';
import { ApprovalsService } from '../org/approvals.service';
import { ApprovalAuthorityService } from '../org/approval-authority.service';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { RegisterCount } from '../common/register-cap';

import { round2 } from '../common/money';
/* The row ceiling the asset register applies, named once so the list read and the count
   endpoint beside it cannot drift apart. */
const ASSETS_CAP = 500;

const BANK = '1100';            // Cash at Bank
const REVAL_RESERVE = '3400';   // Asset Revaluation Reserve
const GAIN = '4700';            // Gain on Disposal
const LOSS = '5700';            // Loss on Disposal
const DAYS_YEAR = 365;

/**
 * Fixed-asset register (AASB 116). Assets are depreciated straight-line over
 * their useful life (per component where components exist); depreciation posts to
 * the general ledger BY FUNCTION, and the register always reconciles to the
 * ledger — GL cost (PP&E) − GL accumulated depreciation = Σ carrying amounts.
 */
@Injectable()
export class AssetsService implements OnModuleInit {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService,
              private readonly approvals: ApprovalsService, private readonly authority: ApprovalAuthorityService) {}

  /* CAPITALISATION AS A REVIEWED STEP (WP04.11, migration 0329). Where the
     council holds capitalisation, an officer proposes it, at the cost the
     project has reached, and somebody else approves it. The approval posts
     it, at exactly the cost that was reviewed: if more cost has been added
     since, it refuses, because what is being approved is not what was
     looked at. */
  onModuleInit() {
    this.approvals.registerApplier('capitalisation', async (c, h, user) => {
      const cur = (await c.query(`SELECT acquisition_cost FROM property.asset WHERE id=$1`, [h.record_id])).rows[0];
      if (!cur) throw new BadRequestException('The asset this was for no longer exists, so it cannot be capitalised. Decline it.');
      if (round2(cur.acquisition_cost) !== round2(h.amount)) {
        throw new BadRequestException(`The project's cost has changed since this was proposed (${round2(h.amount).toFixed(2)} then, ${round2(cur.acquisition_cost).toFixed(2)} now). Decline it, and propose it again at the current cost.`);
      }
      await this.postCapitalisation(c, user, h.record_id, h.after || {});
    });
  }

  // ---- Asset classes --------------------------------------------------------
  listClasses(council: string) {
    return this.tenant.query(council,
      `SELECT ac.id, ac.code, ac.name, ac.default_useful_life AS "defaultUsefulLife", ac.is_depreciable AS "isDepreciable",
              aa.code AS "assetAccountCode", ad.code AS "accumDepAccountCode", de.code AS "depExpenseAccountCode",
              cc.code AS "costCentreCode", cc.name AS "costCentreName", ac.is_active AS "isActive", ac.sort_order AS "sortOrder"
         FROM property.asset_class ac
         LEFT JOIN property.gl_account aa ON aa.id=ac.asset_account_id
         LEFT JOIN property.gl_account ad ON ad.id=ac.accum_dep_account_id
         LEFT JOIN property.gl_account de ON de.id=ac.dep_expense_account_id
         LEFT JOIN property.gl_cost_centre cc ON cc.id=ac.cost_centre_id
        ORDER BY ac.sort_order, ac.name`);
  }

  async saveClass(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto.code || !dto.name) throw new BadRequestException('A class needs a code and a name');
      const acct = async (code: string | null) => code ? (await c.query(`SELECT id FROM property.gl_account WHERE code=$1`, [code])).rows[0]?.id || null : null;
      const cc = dto.costCentreCode ? (await c.query(`SELECT id FROM property.gl_cost_centre WHERE code=$1 OR legacy_code=$1 ORDER BY (code=$1) DESC LIMIT 1`, [dto.costCentreCode])).rows[0]?.id || null : null;
      const [aa, ad, de] = [await acct(dto.assetAccountCode || '1400'), await acct(dto.accumDepAccountCode || '1490'), await acct(dto.depExpenseAccountCode || '5500')];
      if (dto.id) {
        await c.query(`UPDATE property.asset_class SET code=$2, name=$3, asset_account_id=$4, accum_dep_account_id=$5, dep_expense_account_id=$6, cost_centre_id=$7, default_useful_life=$8, is_depreciable=$9, is_active=$10, sort_order=$11 WHERE id=$1`,
          [dto.id, dto.code, dto.name, aa, ad, de, cc, dto.defaultUsefulLife || null, dto.isDepreciable !== false, dto.isActive !== false, dto.sortOrder ?? 100]);
        return { id: dto.id };
      }
      const dup = (await c.query(`SELECT 1 FROM property.asset_class WHERE code=$1`, [dto.code])).rows[0];
      if (dup) throw new BadRequestException(`Class code ${dto.code} already exists`);
      const r = await c.query(`INSERT INTO property.asset_class (code, name, asset_account_id, accum_dep_account_id, dep_expense_account_id, cost_centre_id, default_useful_life, is_depreciable, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [dto.code, dto.name, aa, ad, de, cc, dto.defaultUsefulLife || null, dto.isDepreciable !== false, dto.sortOrder ?? 100]);
      return { id: r.rows[0].id };
    });
  }

  // ---- Assets ---------------------------------------------------------------
  /* One predicate for the register and the count beside it: two builders would
     eventually disagree, and a heading that contradicts its own rows is worse
     than no heading. */
  private assetsWhere(opts: { q?: string; classId?: string; status?: string }) {
    const params: any[] = []; const where: string[] = [];
    if (opts.q) { params.push(`%${opts.q}%`); where.push(`(a.name ILIKE $${params.length} OR a.asset_number ILIKE $${params.length} OR a.location ILIKE $${params.length})`); }
    if (opts.classId) { params.push(opts.classId); where.push(`a.class_id=$${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`a.status=$${params.length}`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  async listAssets(council: string, opts: { q?: string; classId?: string; status?: string } = {}) {
    const { wsql, params } = this.assetsWhere(opts);
    return this.tenant.query(council,
      `SELECT a.id, a.asset_number AS "assetNumber", a.name, cl.name AS "class", a.location, a.status,
              a.acquisition_cost AS "cost", a.accumulated_depreciation AS "accumulatedDepreciation",
              round((a.acquisition_cost - a.accumulated_depreciation)::numeric,2) AS "carrying", a.condition, a.replacement_cost AS "replacementCost"
         FROM property.asset a LEFT JOIN property.asset_class cl ON cl.id=a.class_id
        ${wsql} ORDER BY a.asset_number LIMIT ${ASSETS_CAP}`, params);
  }

  /**
   * How many assets the filters really match, and what they are carried at,
   * against the 500 the register shows.
   *
   * An asset register is the table in this product most certain to outgrow the
   * cap. NSW councils hold every road segment, culvert, footpath slab, park
   * bench and streetlight in it, component by component, because that is what
   * asset accounting requires: tens of thousands of rows is ordinary and a
   * regional council with a long road network runs to far more. The register
   * showed 500 in asset-number order and the grid filtered THOSE in the browser,
   * so an officer searching for a pump station by name was told the council does
   * not own one.
   *
   * The carrying value is summed in the database over the WHOLE filtered set,
   * never over the page. The reason the asset register exists at all is that it
   * reconciles to the general ledger, and a carrying total that quietly covers
   * the first five hundred assets by number reconciles to nothing. That is a
   * wrong number rather than a missing row, and it is the kind that ends up in a
   * financial statement.
   */
  async assetsCount(council: string, opts: { q?: string; classId?: string; status?: string } = {}): Promise<RegisterCount & { totalCarrying: number }> {
    const { wsql, params } = this.assetsWhere(opts);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n,
              COALESCE(sum(a.acquisition_cost - a.accumulated_depreciation),0) AS carrying
         FROM property.asset a LEFT JOIN property.asset_class cl ON cl.id=a.class_id
        ${wsql}`, params);
    return {
      total: Number(r?.n || 0), cap: ASSETS_CAP,
      totalCarrying: Math.round(Number(r?.carrying || 0) * 100) / 100,
    };
  }

  async getAsset(council: string, id: string) {
    const a = (await this.tenant.query<any>(council,
      `SELECT a.id, a.asset_number AS "assetNumber", a.name, a.description, a.class_id AS "classId", cl.name AS "class",
              cl.is_depreciable AS "classDepreciable", a.cost_centre_id AS "costCentreId", cc.name AS "function",
              a.location, a.status, a.acquisition_date AS "acquisitionDate", a.acquisition_cost AS "cost", a.residual_value AS "residualValue",
              a.useful_life_years AS "usefulLifeYears", a.depreciation_method AS "depreciationMethod", a.accumulated_depreciation AS "accumulatedDepreciation",
              round((a.acquisition_cost - a.accumulated_depreciation)::numeric,2) AS "carrying",
              a.fair_value AS "fairValue", a.last_revaluation_date AS "lastRevaluationDate", a.condition, a.replacement_cost AS "replacementCost",
              a.responsible_officer AS "responsibleOfficer", a.depreciated_to AS "depreciatedTo", a.disposed_date AS "disposedDate", a.disposal_proceeds AS "disposalProceeds", a.notes,
              a.criticality, a.target_condition AS "targetCondition", a.required_annual_maintenance AS "requiredAnnualMaintenance",
              a.actual_annual_maintenance AS "actualAnnualMaintenance", a.cost_to_satisfactory AS "costToSatisfactory",
              a.assessed_remaining_life AS "assessedRemainingLife", a.last_assessed_date AS "lastAssessedDate", a.external_ref AS "externalRef",
              a.latitude, a.longitude, a.impairment_total AS "impairmentTotal", a.custom_data AS "customData",
              a.acquisition_type AS "acquisitionType", COALESCE(a.dv_rate, cl.dv_rate) AS "dvRate",
              po.id AS "sourcePoId", po.po_number AS "sourcePoNumber", api.id AS "sourceApInvoiceId", api.bill_number AS "sourceBillNumber", api.supplier_ref AS "sourceInvoiceNumber",
              CASE WHEN a.depreciation_method='diminishing_value' THEN COALESCE(a.dv_rate, cl.dv_rate, CASE WHEN a.useful_life_years > 0 THEN round(2.0/a.useful_life_years,4) END)
                   WHEN a.useful_life_years > 0 THEN round(1.0/a.useful_life_years,4) END AS "depreciationRate",
              CASE WHEN a.depreciation_method='condition' THEN a.assessed_remaining_life
                   WHEN a.useful_life_years > 0 THEN GREATEST(0, round((a.useful_life_years - (COALESCE(a.depreciated_to, current_date) - COALESCE(a.last_revaluation_date, a.acquisition_date))/365.0)::numeric, 2)) END AS "remainingLifeYears"
         FROM property.asset a LEFT JOIN property.asset_class cl ON cl.id=a.class_id LEFT JOIN property.gl_cost_centre cc ON cc.id=a.cost_centre_id
         LEFT JOIN property.purchase_order po ON po.id=a.source_po_id LEFT JOIN property.ap_invoice api ON api.id=a.source_ap_invoice_id WHERE a.id=$1`, [id]))[0];
    if (!a) throw new NotFoundException('Asset not found');
    a.assessments = await this.listAssessments(council, id);
    a.works = await this.listWorks(council, { assetId: id });
    a.workOrders = await this.listWorkOrders(council, { assetId: id });
    a.components = await this.tenant.query(council,
      `SELECT id, name, cost, residual_value AS "residualValue", useful_life_years AS "usefulLifeYears", accumulated_depreciation AS "accumulatedDepreciation",
              round((cost - accumulated_depreciation)::numeric,2) AS "carrying", condition
         FROM property.asset_component WHERE asset_id=$1 ORDER BY sort_order, name`, [id]);
    a.transactions = await this.tenant.query(council,
      `SELECT t.txn_type AS "txnType", t.txn_date AS "txnDate", t.amount, t.carrying_change AS "carryingChange", t.narration, t.gl_journal_id AS "journalId", j.journal_number AS "journalNumber"
         FROM property.asset_transaction t LEFT JOIN property.gl_journal j ON j.id=t.gl_journal_id WHERE t.asset_id=$1 ORDER BY t.txn_date DESC, t.created_at DESC LIMIT 100`, [id]);
    return a;
  }

  async saveAsset(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto.name) throw new BadRequestException('An asset needs a name');
      const cls = dto.classId ? (await c.query(`SELECT * FROM property.asset_class WHERE id=$1`, [dto.classId])).rows[0] : null;
      const cc = dto.costCentreCode ? (await c.query(`SELECT id FROM property.gl_cost_centre WHERE code=$1 OR legacy_code=$1 ORDER BY (code=$1) DESC LIMIT 1`, [dto.costCentreCode])).rows[0]?.id
        : (dto.costCentreId || cls?.cost_centre_id || null);
      const num2 = (v: any) => v == null || v === '' ? null : Number(v);
      /* WP10.03: the depreciation method, and a diminishing value rate. */
      const method = dto.depreciationMethod || null;
      if (method && !['straight_line', 'diminishing_value', 'condition'].includes(method)) throw new BadRequestException('Depreciation is straight line, diminishing value or condition-based.');
      if (dto.dvRate != null && dto.dvRate !== '' && !(Number(dto.dvRate) > 0 && Number(dto.dvRate) < 1)) throw new BadRequestException('A diminishing value rate is a fraction a year, for example 0.25.');
      if (dto.id) {
        await c.query(`UPDATE property.asset SET name=$2, description=$3, class_id=$4, cost_centre_id=$5, location=$6, residual_value=$7,
             useful_life_years=$8, condition=$9, replacement_cost=$10, responsible_officer=$11, fair_value=$12, notes=$13,
             latitude=$14, longitude=$15, depreciation_method=COALESCE($16, depreciation_method), dv_rate=COALESCE($17, dv_rate),
             source_po_id=COALESCE($18, source_po_id), source_ap_invoice_id=COALESCE($19, source_ap_invoice_id) WHERE id=$1`,
          [dto.id, dto.name, dto.description || null, dto.classId || null, cc, dto.location || null, round2(dto.residualValue), dto.usefulLifeYears || cls?.default_useful_life || null,
           dto.condition || null, dto.replacementCost != null ? round2(dto.replacementCost) : null, dto.responsibleOfficer || null, dto.fairValue != null ? round2(dto.fairValue) : null, dto.notes || null,
           num2(dto.latitude), num2(dto.longitude), method, num2(dto.dvRate), dto.sourcePoId || null, dto.sourceApInvoiceId || null]);
        if (dto.customData && typeof dto.customData === 'object') await c.query(`UPDATE property.asset SET custom_data = custom_data || $2::jsonb WHERE id=$1`, [dto.id, JSON.stringify(dto.customData)]);
        return { id: dto.id };
      }
      /* WP10.01: an asset received at no cost is recognised at its fair value
         against Contributed Assets income, not paid for from the bank. */
      const contributed = dto.acquisitionType === 'contributed';
      const cost = round2(contributed ? (dto.fairValue ?? dto.acquisitionCost) : dto.acquisitionCost);
      if (cost <= 0) throw new BadRequestException(contributed ? 'Enter the fair value the contributed asset is recognised at' : 'Enter the acquisition cost');
      const num = (await c.query(`SELECT meta.next_sequence_value('ASSET_NUMBER') AS n`)).rows[0].n;
      const acqDate = dto.acquisitionDate || new Date().toISOString().slice(0, 10);
      const status = dto.status === 'under_construction' ? 'under_construction' : 'active';
      const id = (await c.query(
        `INSERT INTO property.asset (asset_number, name, description, class_id, cost_centre_id, location, status, acquisition_date, acquisition_cost, residual_value, useful_life_years, fair_value, condition, replacement_cost, responsible_officer, depreciated_to, notes, latitude, longitude)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$8,$16,$17,$18) RETURNING id`,
        [num, dto.name, dto.description || null, dto.classId || null, cc, dto.location || null, status, acqDate, cost, round2(dto.residualValue),
         dto.usefulLifeYears || cls?.default_useful_life || null, dto.fairValue != null ? round2(dto.fairValue) : cost, dto.condition || null,
         dto.replacementCost != null ? round2(dto.replacementCost) : null, dto.responsibleOfficer || null, dto.notes || null, num2(dto.latitude), num2(dto.longitude)])).rows[0].id;
      if (dto.customData && typeof dto.customData === 'object') await c.query(`UPDATE property.asset SET custom_data=$2::jsonb WHERE id=$1`, [id, JSON.stringify(dto.customData)]);
      await c.query(`UPDATE property.asset SET acquisition_type=$2, depreciation_method=COALESCE($3, depreciation_method), dv_rate=$4, source_po_id=$5, source_ap_invoice_id=$6 WHERE id=$1`,
        [id, contributed ? 'contributed' : dto.openingBalance === true ? 'opening' : dto.acquisitionType === 'import' ? 'import' : 'purchase', method, num2(dto.dvRate), dto.sourcePoId || null, dto.sourceApInvoiceId || null]);
      if (dto.openingBalance === true) await c.query(`INSERT INTO property.asset_transaction (asset_id, txn_type, txn_date, amount, narration, carrying_change) VALUES ($1,'opening',$2,0,'Opening carrying amount',$3)`, [id, acqDate, cost]);
      // post the acquisition to the GL: Dr asset account / Cr bank, unless flagged as an opening balance
      if (dto.openingBalance !== true) {
        const assetAcct = cls ? (await c.query(`SELECT code FROM property.gl_account WHERE id=$1`, [cls.asset_account_id])).rows[0]?.code : '1400';
        const jr = await this.finance.postSubledgerJournal(c, user, { date: acqDate, narration: `Asset acquisition ${num}`, source: 'assets', lines: [
          { accountCode: assetAcct || '1400', debit: cost, credit: 0, narration: dto.name },
          { accountCode: contributed ? '4550' : (dto.creditAccountCode || BANK), debit: 0, credit: cost, narration: contributed ? `Contributed ${num}${dto.contributedBy ? ` by ${dto.contributedBy}` : ''}` : `Purchase ${num}` },
        ] });
        await c.query(`INSERT INTO property.asset_transaction (asset_id, txn_type, txn_date, amount, narration, gl_journal_id) VALUES ($1,'acquisition',$2,$3,$4,$5)`,
          [id, acqDate, cost, contributed ? `Contributed ${dto.name} at fair value` : `Acquired ${dto.name}`, jr.id]);
      }
      return { id, assetNumber: num };
    });
  }

  /** Update only the Special Schedule 7 fields — condition (1–5) and current
   *  replacement cost. Leaves cost, depreciation and carrying untouched. */
  async updateCondition(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT id FROM property.asset WHERE id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Asset not found');
      const cond = dto.condition == null || dto.condition === '' ? null : Math.max(1, Math.min(5, Math.round(Number(dto.condition))));
      const repl = dto.replacementCost == null || dto.replacementCost === '' ? null : round2(dto.replacementCost);
      await c.query(`UPDATE property.asset SET condition=$2, replacement_cost=$3 WHERE id=$1`, [id, cond, repl]);
      return { id, condition: cond, replacementCost: repl };
    });
  }

  // ---- Components -----------------------------------------------------------
  async saveComponent(council: string, user: string | null, assetId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto.name) throw new BadRequestException('A component needs a name');
      if (dto.id) {
        await c.query(`UPDATE property.asset_component SET name=$2, cost=$3, residual_value=$4, useful_life_years=$5, condition=$6 WHERE id=$1`,
          [dto.id, dto.name, round2(dto.cost), round2(dto.residualValue), dto.usefulLifeYears || null, dto.condition || null]);
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.asset_component (asset_id, name, cost, residual_value, useful_life_years, condition, depreciated_to) VALUES ($1,$2,$3,$4,$5,$6,(SELECT depreciated_to FROM property.asset WHERE id=$1)) RETURNING id`,
        [assetId, dto.name, round2(dto.cost), round2(dto.residualValue), dto.usefulLifeYears || null, dto.condition || null]);
      return { id: r.rows[0].id };
    });
  }
  async deleteComponent(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      /* `removeServiceLevel` in this same file already reads its row count and
         refuses; this one did not, and a component carries a cost and a useful
         life that the depreciation run reads. An officer told a duplicate
         component was removed, when it was not, leaves the asset depreciating
         twice over the same money. */
      const r = await c.query(`DELETE FROM property.asset_component WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Component not found');
      return { ok: true };
    });
  }

  // ---- Depreciation ---------------------------------------------------------
  private straightLine(cost: number, residual: number, life: number | null, accum: number, from: string, to: string) {
    if (!life || life <= 0) return 0;
    const days = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86400000));
    if (days <= 0) return 0;
    const annual = (Number(cost) - Number(residual)) / life;
    const dep = round2(annual * days / DAYS_YEAR);
    const remaining = round2(Number(cost) - Number(residual) - Number(accum));   // can't depreciate below residual
    return Math.max(0, Math.min(dep, remaining));
  }

  /** WP10.03: the asset's own method. Diminishing value applies the rate to
   *  the carrying amount; condition-based spreads what is left over the
   *  assessed remaining life; otherwise straight line. None goes below the
   *  residual value. */
  depreciationFor(a: any, from: string, to: string) {
    const days = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86400000));
    if (days <= 0) return 0;
    const carrying = Number(a.cost) - Number(a.accum), floor = Math.max(0, round2(carrying - Number(a.residual || 0)));
    if (a.method === 'diminishing_value') {
      const rate = Number(a.dv_rate) > 0 ? Number(a.dv_rate) : (a.life > 0 ? 2 / Number(a.life) : 0);
      return Math.max(0, Math.min(floor, round2(carrying * rate * days / DAYS_YEAR)));
    }
    if (a.method === 'condition' && Number(a.remaining_life) > 0) return Math.max(0, Math.min(floor, round2(floor / Number(a.remaining_life) * days / DAYS_YEAR)));
    return this.straightLine(a.cost, a.residual, a.life, a.accum, from, to);
  }

  /** Straight-line depreciation up to `asOf`. preview=true computes without posting. */
  async runDepreciation(council: string, user: string | null, asOf?: string, preview = false) {
    const to = asOf || new Date().toISOString().slice(0, 10);
    const assets = await this.tenant.query<any>(council,
      `SELECT a.id, a.name, a.acquisition_cost AS cost, a.residual_value AS residual, a.useful_life_years AS life,
              a.accumulated_depreciation AS accum, a.acquisition_date::text AS acquisition_date, a.depreciated_to::text AS depreciated_to, cl.is_depreciable,
              a.depreciation_method AS method, COALESCE(a.dv_rate, cl.dv_rate) AS dv_rate, a.assessed_remaining_life AS remaining_life,
              COALESCE(dea.code,'5500') AS dep_code, COALESCE(ada.code,'1490') AS accum_code,
              COALESCE(cc.code, clc.code) AS fn_code
         FROM property.asset a
         LEFT JOIN property.asset_class cl ON cl.id=a.class_id
         LEFT JOIN property.gl_account dea ON dea.id=cl.dep_expense_account_id
         LEFT JOIN property.gl_account ada ON ada.id=cl.accum_dep_account_id
         LEFT JOIN property.gl_cost_centre cc ON cc.id=a.cost_centre_id
         LEFT JOIN property.gl_cost_centre clc ON clc.id=cl.cost_centre_id
        WHERE a.status='active' AND COALESCE(cl.is_depreciable, true)`);
    const debits = new Map<string, number>();   // `${depCode}|${fnCode}` -> amount
    const credits = new Map<string, number>();   // accumCode -> amount
    const perAsset: any[] = [];
    let total = 0;
    for (const a of assets) {
      const comps = await this.tenant.query<any>(council, `SELECT id, cost, residual_value AS residual, useful_life_years AS life, accumulated_depreciation AS accum, depreciated_to::text AS depreciated_to FROM property.asset_component WHERE asset_id=$1`, [a.id]);
      let assetDep = 0; const compUpdates: any[] = [];
      if (comps.length) {
        for (const cp of comps) {
          const from = (cp.depreciated_to || a.acquisition_date || to);
          const dep = this.straightLine(cp.cost, cp.residual, cp.life, cp.accum, String(from).slice(0, 10), to);
          if (dep > 0) { assetDep = round2(assetDep + dep); compUpdates.push({ id: cp.id, dep }); }
        }
      } else {
        const from = (a.depreciated_to || a.acquisition_date || to);
        assetDep = this.depreciationFor(a, String(from).slice(0, 10), to);
      }
      if (assetDep <= 0) continue;
      total = round2(total + assetDep);
      const dk = `${a.dep_code}|${a.fn_code || ''}`;
      debits.set(dk, round2((debits.get(dk) || 0) + assetDep));
      credits.set(a.accum_code, round2((credits.get(a.accum_code) || 0) + assetDep));
      perAsset.push({ id: a.id, name: a.name, depreciation: assetDep, compUpdates });
    }
    if (preview) return { preview: true, asOf: to, assets: perAsset.length, totalDepreciation: total, details: perAsset.map((p) => ({ name: p.name, depreciation: p.depreciation })) };
    if (!perAsset.length) return { assets: 0, totalDepreciation: 0 };
    return this.tenant.withUser(council, user, async (c) => {
      const glLines: any[] = [];
      for (const [k, amt] of debits.entries()) { const [dep, fn] = k.split('|'); glLines.push({ accountCode: dep, debit: amt, credit: 0, narration: 'Depreciation', costCentreCode: fn || undefined }); }
      for (const [accCode, amt] of credits.entries()) glLines.push({ accountCode: accCode, debit: 0, credit: amt, narration: 'Depreciation' });
      const jr = await this.finance.postSubledgerJournal(c, user, { date: to, narration: `Depreciation to ${to}`, source: 'assets', lines: glLines });
      const run = (await c.query(`INSERT INTO property.asset_depreciation_run (run_date, period_to, total_depreciation, asset_count, gl_journal_id) VALUES ($1,$1,$2,$3,$4) RETURNING id`, [to, total, perAsset.length, jr.id])).rows[0].id;
      for (const p of perAsset) {
        await c.query(`UPDATE property.asset SET accumulated_depreciation = accumulated_depreciation + $2, depreciated_to=$3 WHERE id=$1`, [p.id, p.depreciation, to]);
        for (const cu of p.compUpdates) await c.query(`UPDATE property.asset_component SET accumulated_depreciation = accumulated_depreciation + $2, depreciated_to=$3 WHERE id=$1`, [cu.id, cu.dep, to]);
        await c.query(`INSERT INTO property.asset_transaction (asset_id, txn_type, txn_date, amount, narration, gl_journal_id, run_id) VALUES ($1,'depreciation',$2,$3,'Depreciation',$4,$5)`, [p.id, to, p.depreciation, jr.id, run]);
      }
      return { assets: perAsset.length, totalDepreciation: total, runId: run, journalNumber: jr.journalNumber };
    });
  }

  // ---- Revaluation (net method) ---------------------------------------------
  async revalue(council: string, user: string | null, id: string, dto: any) {
    const newFair = round2(dto.fairValue);
    if (newFair < 0) throw new BadRequestException('Fair value cannot be negative');
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT a.*, cl.asset_account_id, aa.code AS asset_code, ada.code AS accum_code, dea.code AS dep_code
                                  FROM property.asset a
                                  LEFT JOIN property.asset_class cl ON cl.id=a.class_id
                                  LEFT JOIN property.gl_account aa ON aa.id=cl.asset_account_id
                                  LEFT JOIN property.gl_account ada ON ada.id=cl.accum_dep_account_id
                                  LEFT JOIN property.gl_account dea ON dea.id=cl.dep_expense_account_id
                                 WHERE a.id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Asset not found');
      if (a.status === 'disposed') throw new BadRequestException('A disposed asset cannot be revalued');
      const cost = Number(a.acquisition_cost), accum = Number(a.accumulated_depreciation);
      const carrying = round2(cost - accum);
      const increment = round2(newFair - carrying);
      const date = dto.date || new Date().toISOString().slice(0, 10);
      const assetCode = a.asset_code || '1400';
      const accumCode = a.accum_code || '1490';       // the class's own accumulated-dep account
      const impairCode = a.dep_code || '5500';        // decrement with no surplus → impairment expense (P&L)
      // net method: eliminate accum dep, move cost to fair value, then the increment.
      const lines: any[] = [];
      const push = (code: string, amt: number, narr: string) => { if (Math.abs(amt) < 0.005) return; if (amt > 0) lines.push({ accountCode: code, debit: amt, credit: 0, narration: narr }); else lines.push({ accountCode: code, debit: 0, credit: -amt, narration: narr }); };
      push(assetCode, round2(newFair - cost), 'Revaluation to fair value');   // change gross cost to fair value
      push(accumCode, round2(accum), 'Eliminate accumulated depreciation');    // Dr accum dep (reduce its credit balance)
      if (increment >= 0) {
        push(REVAL_RESERVE, round2(-increment), 'Revaluation reserve');        // Cr reserve on an increment (surplus)
      } else {
        // AASB 116: a decrement first reverses this asset's existing revaluation
        // surplus (Dr reserve), and only the remainder is an impairment expense.
        const priorNet = round2(Number((await c.query(`SELECT COALESCE(sum(increment),0) AS s FROM property.asset_revaluation WHERE asset_id=$1`, [id])).rows[0].s));
        const surplus = Math.max(0, priorNet);
        const decrement = -increment;                    // positive magnitude
        const fromReserve = round2(Math.min(surplus, decrement));
        const toExpense = round2(decrement - fromReserve);
        push(REVAL_RESERVE, fromReserve, 'Reverse revaluation surplus');       // Dr reserve (down) up to available surplus
        push(impairCode, toExpense, 'Impairment expense');                     // Dr expense (P&L) for the rest
      }
      let jr: any = null;
      if (lines.length) jr = await this.finance.postSubledgerJournal(c, user, { date, narration: `Asset revaluation ${a.asset_number}`, source: 'assets', lines });
      // register: cost -> fair value, accum -> 0
      /* WP10.04: the new value is depreciated over what is left of the life,
         not the whole life again: the remaining life given, or the useful life
         less the years since acquisition (at least a year). */
      const lifeFrom = a.last_revaluation_date || a.acquisition_date;
      const elapsed = lifeFrom ? (new Date(date).getTime() - new Date(lifeFrom).getTime()) / (DAYS_YEAR * 86400000) : 0;
      const remaining = dto.remainingLifeYears != null && dto.remainingLifeYears !== '' ? Number(dto.remainingLifeYears)
        : a.useful_life_years ? Math.max(1, Math.round((Number(a.useful_life_years) - elapsed) * 100) / 100) : null;
      /* useful_life_years is a whole number of years, so a remaining life worked
         out to the part year (an asset revalued part way through its life) is
         rounded to the nearest year, at least one; it used to be refused by
         the database as "invalid input syntax for type integer" (found loading
         a class revaluation sheet, 13 November). */
      const remainingYears = remaining == null ? null : Math.max(1, Math.round(Number(remaining)));
      await c.query(`UPDATE property.asset SET acquisition_cost=$2, accumulated_depreciation=0, fair_value=$2, last_revaluation_date=$3, depreciated_to=$3, useful_life_years=COALESCE($4, useful_life_years) WHERE id=$1`, [id, newFair, date, remainingYears]);
      const comps = (await c.query(`SELECT id, cost, accumulated_depreciation FROM property.asset_component WHERE asset_id=$1`, [id])).rows;
      if (comps.length) {
        const totalCarrying = comps.reduce((s: number, cp: any) => s + (Number(cp.cost) - Number(cp.accumulated_depreciation)), 0) || 1;
        for (const cp of comps) {
          const cpCarry = Number(cp.cost) - Number(cp.accumulated_depreciation);
          await c.query(`UPDATE property.asset_component SET cost=$2, accumulated_depreciation=0, depreciated_to=$3 WHERE id=$1`, [cp.id, round2(newFair * cpCarry / totalCarrying), date]);
        }
      }
      await c.query(`INSERT INTO property.asset_revaluation (asset_id, revaluation_date, old_carrying, new_fair_value, increment, gl_journal_id) VALUES ($1,$2,$3,$4,$5,$6)`, [id, date, carrying, newFair, increment, jr?.id || null]);
      await c.query(`INSERT INTO property.asset_transaction (asset_id, txn_type, txn_date, amount, narration, gl_journal_id) VALUES ($1,'revaluation',$2,$3,$4,$5)`, [id, date, increment, `Revalued to ${newFair}`, jr?.id || null]);
      return { carryingBefore: carrying, newFairValue: newFair, increment, remainingLifeYears: remaining };
    });
  }

  // ---- Disposal -------------------------------------------------------------
  async dispose(council: string, user: string | null, id: string, dto: any) {
    const proceeds = round2(dto.proceeds);
    if (proceeds < 0) throw new BadRequestException('Proceeds cannot be negative');
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT a.*, aa.code AS asset_code, ada.code AS accum_code FROM property.asset a LEFT JOIN property.asset_class cl ON cl.id=a.class_id LEFT JOIN property.gl_account aa ON aa.id=cl.asset_account_id LEFT JOIN property.gl_account ada ON ada.id=cl.accum_dep_account_id WHERE a.id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Asset not found');
      if (a.status === 'disposed') throw new BadRequestException('This asset is already disposed');
      const cost = Number(a.acquisition_cost), accum = Number(a.accumulated_depreciation);
      const carrying = round2(cost - accum);
      const gain = round2(proceeds - carrying);
      const date = dto.date || new Date().toISOString().slice(0, 10);
      const lines: any[] = [
        { accountCode: a.asset_code || '1400', debit: 0, credit: cost, narration: `Dispose ${a.asset_number} (cost)` },
      ];
      if (accum > 0) lines.push({ accountCode: a.accum_code || '1490', debit: accum, credit: 0, narration: 'Remove accumulated depreciation' });
      if (proceeds > 0) lines.push({ accountCode: BANK, debit: proceeds, credit: 0, narration: `Disposal proceeds ${a.asset_number}` });
      if (gain > 0) lines.push({ accountCode: GAIN, debit: 0, credit: gain, narration: 'Gain on disposal' });
      else if (gain < 0) lines.push({ accountCode: LOSS, debit: -gain, credit: 0, narration: 'Loss on disposal' });
      const jr = await this.finance.postSubledgerJournal(c, user, { date, narration: `Asset disposal ${a.asset_number}`, source: 'assets', lines });
      await c.query(`UPDATE property.asset SET status='disposed', disposed_date=$2, disposal_proceeds=$3 WHERE id=$1`, [id, date, proceeds]);
      await c.query(`INSERT INTO property.asset_transaction (asset_id, txn_type, txn_date, amount, narration, gl_journal_id) VALUES ($1,'disposal',$2,$3,$4,$5)`, [id, date, proceeds, gain >= 0 ? `Disposed — gain ${gain}` : `Disposed — loss ${-gain}`, jr.id]);
      return { proceeds, carrying, gain };
    });
  }

  // ---- Reconciliation & reports ---------------------------------------------
  async reconcile(council: string) {
    // GL cost = the class PP&E accounts + the Work-in-Progress account (1450),
    // so assets under construction (whose cost sits in WIP) reconcile too.
    const glCost = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.debit-e.credit),0) AS v FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft'
        WHERE e.account_id IN (SELECT DISTINCT asset_account_id FROM property.asset_class WHERE asset_account_id IS NOT NULL)
           OR e.account_id = (SELECT id FROM property.gl_account WHERE code='1450')`))[0];
    const glAccum = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.credit-e.debit),0) AS v FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id AND j.status<>'draft'
        WHERE e.account_id IN (SELECT DISTINCT accum_dep_account_id FROM property.asset_class WHERE accum_dep_account_id IS NOT NULL)`))[0];
    const reg = (await this.tenant.query<any>(council, `SELECT COALESCE(sum(acquisition_cost),0) AS cost, COALESCE(sum(accumulated_depreciation),0) AS accum FROM property.asset WHERE status<>'disposed'`))[0];
    const glCarrying = round2(Number(glCost.v) - Number(glAccum.v));
    const registerCarrying = round2(Number(reg.cost) - Number(reg.accum));
    return { glCost: round2(glCost.v), glAccumulatedDepreciation: round2(glAccum.v), glCarrying, registerCarrying, matched: Math.abs(glCarrying - registerCarrying) < 0.01 };
  }

  /** Special Schedule 7 / "Report on Infrastructure Assets" — by class: cost,
   *  carrying, replacement cost, condition, the backlog (cost to bring to a
   *  satisfactory standard) and required vs actual maintenance; plus the three
   *  IP&R infrastructure ratios computed over the buildings-&-infrastructure
   *  classes. */
  async specialSchedule7(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT cl.id AS "classId", cl.name AS "class", cl.is_infrastructure AS "isInfrastructure", count(a.id)::int AS "assets",
              COALESCE(sum(a.acquisition_cost),0) AS "cost",
              COALESCE(sum(a.accumulated_depreciation),0) AS "accumulatedDepreciation",
              COALESCE(sum(a.acquisition_cost - a.accumulated_depreciation),0) AS "carrying",
              COALESCE(sum(a.replacement_cost),0) AS "replacementCost",
              COALESCE(sum(a.cost_to_satisfactory),0) AS "costToSatisfactory",
              COALESCE(sum(a.required_annual_maintenance),0) AS "requiredMaintenance",
              COALESCE(sum(a.actual_annual_maintenance),0) AS "actualMaintenance",
              round(avg(a.condition)::numeric,1) AS "avgCondition"
         FROM property.asset_class cl LEFT JOIN property.asset a ON a.class_id=cl.id AND a.status<>'disposed'
        GROUP BY cl.id, cl.name, cl.is_infrastructure, cl.sort_order HAVING count(a.id) > 0 ORDER BY cl.sort_order`);
    const classes = rows.map((r) => ({ ...r,
      cost: round2(r.cost), accumulatedDepreciation: round2(r.accumulatedDepreciation), carrying: round2(r.carrying),
      replacementCost: round2(r.replacementCost), costToSatisfactory: round2(r.costToSatisfactory),
      requiredMaintenance: round2(r.requiredMaintenance), actualMaintenance: round2(r.actualMaintenance) }));
    const sum = (f: (r: any) => number, pred: (r: any) => boolean = () => true) => round2(classes.filter(pred).reduce((t, r) => t + f(r), 0));
    const totals = {
      assets: classes.reduce((t, r) => t + r.assets, 0),
      cost: sum((r) => r.cost), carrying: sum((r) => r.carrying), replacementCost: sum((r) => r.replacementCost),
      costToSatisfactory: sum((r) => r.costToSatisfactory), requiredMaintenance: sum((r) => r.requiredMaintenance), actualMaintenance: sum((r) => r.actualMaintenance),
    };
    // IP&R infrastructure ratios (over the buildings-&-infrastructure classes)
    const infra = (r: any) => r.isInfrastructure;
    const infraCarrying = sum((r) => r.carrying, infra);
    const infraBacklog = sum((r) => r.costToSatisfactory, infra);
    const reqMaint = sum((r) => r.requiredMaintenance, infra);
    const actMaint = sum((r) => r.actualMaintenance, infra);
    // annual depreciation charge (estimate) and programmed renewals for the renewals ratio
    const dep = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(CASE WHEN a.useful_life_years>0 THEN (a.acquisition_cost - a.residual_value)/a.useful_life_years ELSE 0 END),0) AS d
         FROM property.asset a JOIN property.asset_class cl ON cl.id=a.class_id
        WHERE a.status<>'disposed' AND cl.is_infrastructure AND cl.is_depreciable`))[0];
    const renewals = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(w.estimated_cost),0) AS r FROM property.asset_works_program w
        WHERE w.work_type='renewal' AND w.status IN ('funded','in_progress','complete')`))[0];
    const depreciation = round2(dep.d);
    const renewalsExpenditure = round2(renewals.r);
    const ratios = {
      infrastructureBacklogRatio: infraCarrying > 0 ? round2((infraBacklog / infraCarrying) * 100) : 0,   // %, benchmark < 2%
      assetMaintenanceRatio: reqMaint > 0 ? round2((actMaint / reqMaint) * 100) : null,                    // %, benchmark >= 100%
      assetRenewalsRatio: depreciation > 0 ? round2((renewalsExpenditure / depreciation) * 100) : null,    // %, benchmark >= 100%
      backlog: infraBacklog, infraCarrying, requiredMaintenance: reqMaint, actualMaintenance: actMaint,
      depreciation, renewalsExpenditure,
      benchmarks: { infrastructureBacklogRatio: '< 2%', assetMaintenanceRatio: '>= 100%', assetRenewalsRatio: '>= 100%' },
    };
    return { classes, totals, ratios };
  }

  // ==========================================================================
  //  Strategic asset management
  // ==========================================================================
  listAssessments(council: string, assetId: string) {
    return this.tenant.query(council,
      `SELECT id, assessment_date AS "assessmentDate", condition, method, assessor,
              remaining_life_years AS "remainingLifeYears", cost_to_satisfactory AS "costToSatisfactory", notes
         FROM property.asset_condition_assessment WHERE asset_id=$1 ORDER BY assessment_date DESC, created_at DESC`, [assetId]);
  }
  /**
   * Roll the latest REMAINING assessment onto the asset master. This is the only
   * place that derives the asset's four denormalised assessment fields, so that
   * recording an assessment and removing one can never disagree about what they
   * mean: two derivations of the same four figures is how they drift apart.
   *
   * They are not decorative. `condition` and `assessed_remaining_life` feed the
   * deterioration model and the renewal forecast, and `cost_to_satisfactory` is
   * the infrastructure backlog in Special Schedule 7. A figure left standing here
   * after the assessment behind it was removed is a figure the council reports
   * with no evidence under it.
   *
   * With nothing left, the asset reads as NEVER ASSESSED rather than as assessed
   * at zero: no condition, no remaining life, no last assessed date. The backlog
   * column is NOT NULL so it can only go to 0, and it is the empty
   * `last_assessed_date` beside it that says "never measured" rather than
   * "measured, and the backlog is nil". Returns the assessment it rolled on, or
   * null when the asset now has none.
   */
  private async rollLatestAssessment(c: PoolClient, assetId: string) {
    const latest = (await c.query(
      `SELECT condition, cost_to_satisfactory, remaining_life_years, assessment_date
         FROM property.asset_condition_assessment WHERE asset_id=$1 ORDER BY assessment_date DESC, created_at DESC LIMIT 1`,
      [assetId])).rows[0];
    await c.query(
      `UPDATE property.asset SET condition=$2, cost_to_satisfactory=$3, assessed_remaining_life=$4, last_assessed_date=$5 WHERE id=$1`,
      [assetId, latest ? latest.condition : null, latest ? round2(latest.cost_to_satisfactory) : 0,
       latest ? latest.remaining_life_years : null, latest ? latest.assessment_date : null]);
    return latest ?? null;
  }

  /** Record a condition assessment; the latest assessment updates the asset's
   *  current condition, backlog and assessed remaining life. */
  async addAssessment(council: string, user: string | null, assetId: string, dto: any) {
    const condition = Math.max(1, Math.min(5, Math.round(Number(dto.condition))));
    if (!condition) throw new BadRequestException('Enter a condition rating (1–5)');
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT id FROM property.asset WHERE id=$1`, [assetId])).rows[0];
      if (!a) throw new NotFoundException('Asset not found');
      const date = dto.assessmentDate || new Date().toISOString().slice(0, 10);
      const r = await c.query(
        `INSERT INTO property.asset_condition_assessment (asset_id, assessment_date, condition, method, assessor, remaining_life_years, cost_to_satisfactory, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [assetId, date, condition, dto.method || 'visual', dto.assessor || null,
         dto.remainingLifeYears != null && dto.remainingLifeYears !== '' ? Number(dto.remainingLifeYears) : null,
         round2(dto.costToSatisfactory || 0), dto.notes || null, user]);
      // roll the latest assessment onto the asset master
      await this.rollLatestAssessment(c, assetId);
      return { id: r.rows[0].id };
    });
  }
  /** Remove a condition assessment, and put the asset back in step with the
   *  history that remains. Removing the LATEST one is the dangerous case: without
   *  the recompute below, the asset would keep advertising a condition, a backlog
   *  and a remaining life derived from a row that no longer exists. */
  async removeAssessment(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      // RETURNING the asset id, because once the row is gone there is no other way
      // back to the asset that needs recomputing.
      const gone = (await c.query(`DELETE FROM property.asset_condition_assessment WHERE id=$1 RETURNING asset_id`, [id])).rows[0];
      if (!gone) throw new NotFoundException('Assessment not found');
      const latest = await this.rollLatestAssessment(c, gone.asset_id);
      return { removed: id, assetId: gone.asset_id, assessed: !!latest };
    });
  }

  /** Update the strategic fields on an asset (criticality, target condition,
   *  required/actual maintenance) without touching cost or depreciation. */
  async updateStrategic(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      /* A 1-to-5 band, and a value that is not a number at all is refused by
         name rather than clamped into NaN and sent to Postgres, which answered
         a bare 400 with nothing in it. "high" is exactly what somebody types
         into a criticality box, so the message says what the scale is. */
      const clamp = (v: any, what: string) => {
        if (v == null || v === '') return null;
        const n = Number(v);
        if (!Number.isFinite(n)) throw new BadRequestException(`${what} is a number from 1 to 5.`);
        return Math.max(1, Math.min(5, Math.round(n)));
      };
      const r = await c.query(
        `UPDATE property.asset SET criticality=COALESCE($2,criticality), target_condition=COALESCE($3,target_condition),
           required_annual_maintenance=COALESCE($4,required_annual_maintenance), actual_annual_maintenance=COALESCE($5,actual_annual_maintenance) WHERE id=$1`,
        [id, clamp(dto.criticality, 'Criticality'), clamp(dto.targetCondition, 'Target condition'),
         dto.requiredAnnualMaintenance != null && dto.requiredAnnualMaintenance !== '' ? round2(dto.requiredAnnualMaintenance) : null,
         dto.actualAnnualMaintenance != null && dto.actualAnnualMaintenance !== '' ? round2(dto.actualAnnualMaintenance) : null]);
      if (!r.rowCount) throw new NotFoundException('Asset not found');
      return { id };
    });
  }

  /** Renewal forecast — remaining useful life → the year each asset falls due
   *  for renewal, and the renewal-demand profile over a horizon. */
  async renewalForecast(council: string, horizon = 10) {
    const thisYear = new Date().getFullYear();
    const assets = await this.tenant.query<any>(council,
      `SELECT a.id, a.asset_number AS "assetNumber", a.name, cl.name AS "class", a.condition, a.criticality,
              a.acquisition_date AS "acquisitionDate", a.useful_life_years AS "usefulLifeYears",
              a.assessed_remaining_life AS "assessedRemainingLife",
              COALESCE(a.replacement_cost, a.acquisition_cost) AS "renewalCost"
         FROM property.asset a JOIN property.asset_class cl ON cl.id=a.class_id
        WHERE a.status<>'disposed' AND cl.is_depreciable AND a.useful_life_years IS NOT NULL`);
    const byYear: Record<number, { count: number; cost: number }> = {};
    let overdueCount = 0, overdueCost = 0, beyondCount = 0, beyondCost = 0;
    const rows = assets.map((a) => {
      // acquisitionDate is a 'YYYY-MM-DD' string — take the year from its digits,
      // not via new Date().getFullYear() which can shift a day (and the year for a
      // 1 Jan date) on a server west of UTC.
      const age = a.acquisitionDate ? thisYear - Number(String(a.acquisitionDate).slice(0, 4)) : 0;
      const baseRemaining = a.usefulLifeYears != null ? Math.max(0, Number(a.usefulLifeYears) - age) : null;
      const remaining = a.assessedRemainingLife != null ? Number(a.assessedRemainingLife) : baseRemaining;
      const cost = round2(a.renewalCost);
      const renewalYear = remaining != null ? thisYear + remaining : null;
      if (remaining != null) {
        if (remaining <= 0) { overdueCount++; overdueCost = round2(overdueCost + cost); }
        else if (remaining <= horizon) { const y = thisYear + remaining; byYear[y] = byYear[y] || { count: 0, cost: 0 }; byYear[y].count++; byYear[y].cost = round2(byYear[y].cost + cost); }
        else { beyondCount++; beyondCost = round2(beyondCost + cost); }
      }
      return { ...a, age, remainingLife: remaining, renewalYear, renewalCost: cost };
    });
    const profile: Array<{ year: number; count: number; cost: number }> = [];
    for (let i = 1; i <= horizon; i++) { const y = thisYear + i; profile.push({ year: y, count: byYear[y]?.count || 0, cost: byYear[y]?.cost || 0 }); }
    const within = round2(profile.reduce((t, p) => t + p.cost, 0));
    return {
      thisYear, horizon,
      overdue: { count: overdueCount, cost: overdueCost },
      profile, beyond: { count: beyondCount, cost: beyondCost },
      totalWithinHorizon: within, totalForecast: round2(overdueCost + within + beyondCost),
      assets: rows.sort((a, b) => (a.remainingLife ?? 1e9) - (b.remainingLife ?? 1e9)),
    };
  }

  // ---- Forward works program ------------------------------------------------
  listWorks(council: string, opts: { status?: string; workType?: string; year?: string; assetId?: string } = {}) {
    const params: any[] = []; const where: string[] = [];
    if (opts.status) { params.push(opts.status); where.push(`w.status=$${params.length}`); }
    if (opts.workType) { params.push(opts.workType); where.push(`w.work_type=$${params.length}`); }
    if (opts.year) { params.push(Number(opts.year)); where.push(`w.planned_year=$${params.length}`); }
    if (opts.assetId) { params.push(opts.assetId); where.push(`w.asset_id=$${params.length}`); }
    return this.tenant.query(council,
      `SELECT w.id, w.work_type AS "workType", w.title, w.planned_year AS "plannedYear", w.estimated_cost AS "estimatedCost",
              w.funding_source AS "fundingSource", w.priority, w.status, w.notes, w.asset_id AS "assetId",
              a.name AS "assetName", a.asset_number AS "assetNumber", cl.name AS "class"
         FROM property.asset_works_program w
         LEFT JOIN property.asset a ON a.id=w.asset_id
         LEFT JOIN property.asset_class cl ON cl.id=w.class_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY w.planned_year, w.priority, w.title`, params);
  }
  async saveWork(council: string, user: string | null, dto: any) {
    if (!dto.title) throw new BadRequestException('A work item needs a title');
    const workType = ['renewal', 'maintenance', 'upgrade', 'new', 'disposal'].includes(dto.workType) ? dto.workType : 'renewal';
    const status = ['proposed', 'programmed', 'funded', 'in_progress', 'complete', 'deferred'].includes(dto.status) ? dto.status : 'proposed';
    return this.tenant.withUser(council, user, async (c) => {
      let classId = dto.classId || null;
      if (!classId && dto.assetId) classId = (await c.query(`SELECT class_id FROM property.asset WHERE id=$1`, [dto.assetId])).rows[0]?.class_id || null;
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.asset_works_program SET asset_id=$2, class_id=$3, work_type=$4, title=$5, planned_year=$6,
             estimated_cost=$7, funding_source=$8, priority=$9, status=$10, notes=$11, updated_by=$12 WHERE id=$1`,
          [dto.id, dto.assetId || null, classId, workType, dto.title, dto.plannedYear ? Number(dto.plannedYear) : null,
           round2(dto.estimatedCost || 0), dto.fundingSource || null, Number(dto.priority || 3), status, dto.notes || null, user]);
        if (!r.rowCount) throw new NotFoundException('Work item not found');
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.asset_works_program (asset_id, class_id, work_type, title, planned_year, estimated_cost, funding_source, priority, status, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) RETURNING id`,
        [dto.assetId || null, classId, workType, dto.title, dto.plannedYear ? Number(dto.plannedYear) : null,
         round2(dto.estimatedCost || 0), dto.fundingSource || null, Number(dto.priority || 3), status, dto.notes || null, user]);
      return { id: r.rows[0].id };
    });
  }
  async removeWork(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.asset_works_program WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Work item not found');
      return { removed: id };
    });
  }
  async worksSummary(council: string) {
    const byYear = await this.tenant.query<any>(council,
      `SELECT planned_year AS "year",
              COALESCE(sum(estimated_cost),0) AS "total",
              COALESCE(sum(estimated_cost) FILTER (WHERE status IN ('funded','in_progress','complete')),0) AS "funded",
              COALESCE(sum(estimated_cost) FILTER (WHERE status NOT IN ('funded','in_progress','complete')),0) AS "unfunded"
         FROM property.asset_works_program WHERE planned_year IS NOT NULL GROUP BY planned_year ORDER BY planned_year`);
    const byType = await this.tenant.query<any>(council,
      `SELECT work_type AS "workType", count(*)::int AS "count", COALESCE(sum(estimated_cost),0) AS "total"
         FROM property.asset_works_program GROUP BY work_type ORDER BY sum(estimated_cost) DESC`);
    const t = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(estimated_cost),0) AS total,
              COALESCE(sum(estimated_cost) FILTER (WHERE status IN ('funded','in_progress','complete')),0) AS funded,
              COALESCE(sum(estimated_cost) FILTER (WHERE status NOT IN ('funded','in_progress','complete')),0) AS unfunded
         FROM property.asset_works_program`))[0];
    return {
      byYear: byYear.map((r) => ({ year: r.year, total: round2(r.total), funded: round2(r.funded), unfunded: round2(r.unfunded) })),
      byType: byType.map((r) => ({ ...r, total: round2(r.total) })),
      total: round2(t.total), funded: round2(t.funded), unfunded: round2(t.unfunded),
    };
  }

  // ---- Levels of service ----------------------------------------------------
  listServiceLevels(council: string, classId?: string) {
    const params: any[] = []; let where = '';
    if (classId) { params.push(classId); where = `WHERE sl.class_id=$1`; }
    return this.tenant.query(council,
      `SELECT sl.id, sl.class_id AS "classId", cl.name AS "class", sl.measure, sl.category, sl.target, sl.actual, sl.unit, sl.is_met AS "isMet", sl.notes, sl.sort_order AS "sortOrder"
         FROM property.asset_service_level sl JOIN property.asset_class cl ON cl.id=sl.class_id ${where} ORDER BY cl.sort_order, sl.sort_order`, params);
  }
  async saveServiceLevel(council: string, user: string | null, dto: any) {
    if (!dto.classId) throw new BadRequestException('Choose an asset class');
    if (!dto.measure) throw new BadRequestException('A service level needs a measure');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const r = await c.query(`UPDATE property.asset_service_level SET measure=$2, category=$3, target=$4, actual=$5, unit=$6, is_met=$7, notes=$8, sort_order=$9 WHERE id=$1`,
          [dto.id, dto.measure, dto.category || 'technical', dto.target || null, dto.actual || null, dto.unit || null, typeof dto.isMet === 'boolean' ? dto.isMet : null, dto.notes || null, Number(dto.sortOrder ?? 100)]);
        if (!r.rowCount) throw new NotFoundException('Service level not found');
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.asset_service_level (class_id, measure, category, target, actual, unit, is_met, notes, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [dto.classId, dto.measure, dto.category || 'technical', dto.target || null, dto.actual || null, dto.unit || null, typeof dto.isMet === 'boolean' ? dto.isMet : null, dto.notes || null, Number(dto.sortOrder ?? 100)]);
      return { id: r.rows[0].id };
    });
  }
  async removeServiceLevel(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.asset_service_level WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Service level not found');
      return { removed: id };
    });
  }

  // ---- Asset Management Plans -----------------------------------------------
  listPlans(council: string) {
    return this.tenant.query(council,
      `SELECT p.id, p.class_id AS "classId", cl.name AS "class", p.name, p.version, p.horizon_years AS "horizonYears",
              p.status, p.adopted_date AS "adoptedDate", p.review_date AS "reviewDate", p.objectives, p.notes,
              p.lifecycle_strategy AS "lifecycleStrategy", p.demand_forecast AS "demandForecast", p.risk_summary AS "riskSummary",
              p.financial_summary AS "financialSummary", p.improvement_plan AS "improvementPlan", p.key_assumptions AS "keyAssumptions", p.data_confidence AS "dataConfidence"
         FROM property.asset_management_plan p LEFT JOIN property.asset_class cl ON cl.id=p.class_id ORDER BY cl.sort_order NULLS LAST, p.name`);
  }
  async savePlan(council: string, user: string | null, dto: any) {
    if (!dto.name) throw new BadRequestException('A plan needs a name');
    const status = ['draft', 'adopted', 'under_review'].includes(dto.status) ? dto.status : 'draft';
    const narr = [dto.lifecycleStrategy || null, dto.demandForecast || null, dto.riskSummary || null, dto.financialSummary || null, dto.improvementPlan || null, dto.keyAssumptions || null, dto.dataConfidence || null];
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const r = await c.query(`UPDATE property.asset_management_plan SET class_id=$2, name=$3, version=$4, horizon_years=$5, status=$6, adopted_date=$7, review_date=$8, objectives=$9, notes=$10,
             lifecycle_strategy=$12, demand_forecast=$13, risk_summary=$14, financial_summary=$15, improvement_plan=$16, key_assumptions=$17, data_confidence=$18, updated_by=$11 WHERE id=$1`,
          [dto.id, dto.classId || null, dto.name, dto.version || null, Number(dto.horizonYears || 10), status, dto.adoptedDate || null, dto.reviewDate || null, dto.objectives || null, dto.notes || null, user, ...narr]);
        if (!r.rowCount) throw new NotFoundException('Plan not found');
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.asset_management_plan (class_id, name, version, horizon_years, status, adopted_date, review_date, objectives, notes,
             lifecycle_strategy, demand_forecast, risk_summary, financial_summary, improvement_plan, key_assumptions, data_confidence, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17) RETURNING id`,
        [dto.classId || null, dto.name, dto.version || null, Number(dto.horizonYears || 10), status, dto.adoptedDate || null, dto.reviewDate || null, dto.objectives || null, dto.notes || null, ...narr, user]);
      return { id: r.rows[0].id };
    });
  }

  /** Merge custom-field values into an asset (Configure-Fields values). */
  async saveCustomFields(council: string, user: string | null, id: string, customData: any) {
    if (!customData || typeof customData !== 'object') throw new BadRequestException('No custom-field values supplied');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.asset SET custom_data = custom_data || $2::jsonb WHERE id=$1`, [id, JSON.stringify(customData)]);
      if (!r.rowCount) throw new NotFoundException('Asset not found');
      return { id };
    });
  }

  // ==========================================================================
  //  Predictive deterioration modelling
  // ==========================================================================
  listDeteriorationModels(council: string) {
    // Every depreciable class is listed — those without a model yet come back with
    // no rate (condition is derived) and a default intervention condition, so any
    // class can be configured, not just the ones seeded with a model.
    return this.tenant.query(council,
      `SELECT m.id, cl.id AS "classId", cl.name AS "class",
              COALESCE(m.intervention_condition, 4) AS "interventionCondition",
              m.annual_rate AS "annualRate", COALESCE(m.curve, 'linear') AS curve, m.notes,
              (m.id IS NOT NULL) AS "configured"
         FROM property.asset_class cl
         LEFT JOIN property.asset_deterioration_model m ON m.class_id=cl.id
        WHERE cl.is_depreciable
        ORDER BY cl.sort_order`);
  }
  async saveDeteriorationModel(council: string, user: string | null, dto: any) {
    if (!dto.classId) throw new BadRequestException('Choose an asset class');
    return this.tenant.withUser(council, user, async (c) => {
      const ic = Math.max(2, Math.min(5, Math.round(Number(dto.interventionCondition || 4))));
      const rate = dto.annualRate != null && dto.annualRate !== '' ? Number(dto.annualRate) : null;
      await c.query(
        `INSERT INTO property.asset_deterioration_model (class_id, intervention_condition, annual_rate, curve, notes)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (class_id) DO UPDATE SET intervention_condition=EXCLUDED.intervention_condition, annual_rate=EXCLUDED.annual_rate, curve=EXCLUDED.curve, notes=EXCLUDED.notes`,
        [dto.classId, ic, rate, dto.curve || 'linear', dto.notes || null]);
      return { ok: true };
    });
  }
  /** Predictive deterioration forecast: project each asset's condition forward
   *  (rate derived from its assessment history where available, else from the
   *  class model or its useful life) to the year it reaches the intervention
   *  condition, and build the network condition distribution over the horizon. */
  async deteriorationForecast(council: string, horizon = 10) {
    const thisYear = new Date().getFullYear();
    const models: Record<string, any> = {};
    for (const m of await this.tenant.query<any>(council, `SELECT class_id, intervention_condition, annual_rate FROM property.asset_deterioration_model`)) models[m.class_id] = m;
    const assets = await this.tenant.query<any>(council,
      `SELECT a.id, a.asset_number AS "assetNumber", a.name, a.class_id AS "classId", cl.name AS "class", a.condition,
              a.acquisition_date AS "acquisitionDate", a.useful_life_years AS "usefulLifeYears",
              COALESCE(a.replacement_cost, a.acquisition_cost) AS "renewalCost"
         FROM property.asset a JOIN property.asset_class cl ON cl.id=a.class_id
        WHERE a.status='active' AND cl.is_depreciable AND a.condition IS NOT NULL`);
    // condition band counts per projected year
    const bands = [1, 2, 3, 4, 5];
    const network: Array<{ year: number; dist: Record<number, number> }> = [];
    for (let i = 0; i <= horizon; i++) network.push({ year: thisYear + i, dist: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } });
    let interventionCount = 0, interventionCost = 0;
    const rows = [] as any[];
    for (const a of assets) {
      const model = models[a.classId] || {};
      const interventionCond = Number(model.intervention_condition || 4);
      // derive the annual deterioration rate
      let rate: number | null = model.annual_rate != null ? Number(model.annual_rate) : null;
      let rateSource = rate != null ? 'model' : '';
      if (rate == null) {
        const hist = await this.tenant.query<any>(council, `SELECT assessment_date, condition FROM property.asset_condition_assessment WHERE asset_id=$1 ORDER BY assessment_date`, [a.id]);
        if (hist.length >= 2) {
          const first = hist[0], last = hist[hist.length - 1];
          const years = (new Date(last.assessment_date).getTime() - new Date(first.assessment_date).getTime()) / (365.25 * 864e5);
          if (years > 0.5 && last.condition > first.condition) { rate = (last.condition - first.condition) / years; rateSource = 'history'; }
        }
      }
      if (rate == null || rate <= 0) { rate = a.usefulLifeYears ? (5 - 1) / Number(a.usefulLifeYears) : 0.1; rateSource = rateSource || 'life'; }
      const cur = Number(a.condition);
      // project condition each year and tally the network distribution
      for (let i = 0; i <= horizon; i++) {
        const proj = Math.max(1, Math.min(5, Math.round(cur + rate * i)));
        network[i].dist[proj]++;
      }
      // year the asset reaches its intervention condition
      let interventionYear: number | null = null;
      if (cur >= interventionCond) interventionYear = thisYear;
      else if (rate > 0) interventionYear = thisYear + Math.ceil((interventionCond - cur) / rate);
      if (interventionYear != null && interventionYear <= thisYear + horizon) { interventionCount++; interventionCost = round2(interventionCost + Number(a.renewalCost)); }
      rows.push({ ...a, currentCondition: cur, annualRate: round2(rate), rateSource, interventionCondition: interventionCond, interventionYear, renewalCost: round2(a.renewalCost) });
    }
    return {
      thisYear, horizon, bands,
      network: network.map((n) => ({ year: n.year, ...n.dist })),
      interventionWithinHorizon: { count: interventionCount, cost: interventionCost },
      assets: rows.sort((x, y) => (x.interventionYear ?? 9e9) - (y.interventionYear ?? 9e9)),
    };
  }

  // ==========================================================================
  //  Work-order maintenance management
  // ==========================================================================
  listWorkOrders(council: string, opts: { status?: string; woType?: string; assetId?: string } = {}) {
    const params: any[] = []; const where: string[] = [];
    if (opts.status) { params.push(opts.status); where.push(`wo.status=$${params.length}`); }
    if (opts.woType) { params.push(opts.woType); where.push(`wo.wo_type=$${params.length}`); }
    if (opts.assetId) { params.push(opts.assetId); where.push(`wo.asset_id=$${params.length}`); }
    return this.tenant.query(council,
      `SELECT wo.id, wo.wo_number AS "woNumber", wo.wo_type AS "woType", wo.description, wo.priority, wo.status,
              wo.raised_date AS "raisedDate", wo.due_date AS "dueDate", wo.completed_date AS "completedDate",
              wo.assigned_to AS "assignedTo", wo.estimated_cost AS "estimatedCost", wo.actual_cost AS "actualCost",
              wo.asset_id AS "assetId", a.name AS "assetName", a.asset_number AS "assetNumber", wo.condition_after AS "conditionAfter",
              (wo.status<>'complete' AND wo.status<>'cancelled' AND wo.due_date IS NOT NULL AND wo.due_date < current_date) AS "overdue"
         FROM property.asset_work_order wo LEFT JOIN property.asset a ON a.id=wo.asset_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY wo.status='complete', wo.priority, wo.raised_date DESC`, params);
  }
  async saveWorkOrder(council: string, user: string | null, dto: any) {
    if (!dto.description) throw new BadRequestException('A work order needs a description');
    const woType = ['planned', 'reactive', 'inspection', 'breakdown'].includes(dto.woType) ? dto.woType : 'reactive';
    const status = ['raised', 'assigned', 'in_progress', 'complete', 'cancelled'].includes(dto.status) ? dto.status : 'raised';
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.asset_work_order SET asset_id=$2, wo_type=$3, description=$4, priority=$5, status=$6, due_date=$7,
             assigned_to=$8, estimated_cost=$9, actual_cost=$10, completed_date=$11, notes=$12, updated_by=$13 WHERE id=$1`,
          [dto.id, dto.assetId || null, woType, dto.description, Number(dto.priority || 3), status, dto.dueDate || null,
           dto.assignedTo || null, round2(dto.estimatedCost || 0), round2(dto.actualCost || 0),
           status === 'complete' ? (dto.completedDate || new Date().toISOString().slice(0, 10)) : null, dto.notes || null, user]);
        if (!r.rowCount) throw new NotFoundException('Work order not found');
        const assessed = status === 'complete' ? await this.conditionFromWorkOrder(c, user, dto.id, dto) : null;
        return { id: dto.id, ...(assessed ? { assessmentId: assessed } : {}) };
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('WORK_ORDER_NUMBER') AS n`)).rows[0].n;
      const r = await c.query(
        `INSERT INTO property.asset_work_order (wo_number, asset_id, wo_type, description, priority, status, raised_date, due_date, assigned_to, estimated_cost, actual_cost, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,current_date,$7,$8,$9,$10,$11,$12,$12) RETURNING id`,
        [num, dto.assetId || null, woType, dto.description, Number(dto.priority || 3), status, dto.dueDate || null, dto.assignedTo || null, round2(dto.estimatedCost || 0), round2(dto.actualCost || 0), dto.notes || null, user]);
      const assessed = status === 'complete' ? await this.conditionFromWorkOrder(c, user, r.rows[0].id, dto) : null;
      return { id: r.rows[0].id, woNumber: num, ...(assessed ? { assessmentId: assessed } : {}) };
    });
  }
  /** WP10.25: the condition the asset was left in, as an assessment dated the
   *  day the work was finished, rolled onto the asset. Once per work order. */
  private async conditionFromWorkOrder(c: PoolClient, user: string | null, woId: string, dto: any): Promise<string | null> {
    if (dto.conditionAfter == null || dto.conditionAfter === '') return null;
    const cond = Math.round(Number(dto.conditionAfter));
    if (!(cond >= 1 && cond <= 5)) throw new BadRequestException('The condition the asset was left in is a rating from 1 to 5.');
    const wo = (await c.query(`SELECT wo_number, asset_id, completed_date::text AS done, assessment_id, assigned_to FROM property.asset_work_order WHERE id=$1`, [woId])).rows[0];
    if (!wo?.asset_id) throw new BadRequestException('The work order is not on an asset, so there is no condition to record.');
    if (wo.assessment_id) {
      await c.query(`UPDATE property.asset_condition_assessment SET condition=$2, remaining_life_years=COALESCE($3, remaining_life_years), cost_to_satisfactory=COALESCE($4, cost_to_satisfactory) WHERE id=$1`,
        [wo.assessment_id, cond, dto.remainingLifeYears != null && dto.remainingLifeYears !== '' ? Number(dto.remainingLifeYears) : null, dto.costToSatisfactory != null && dto.costToSatisfactory !== '' ? round2(dto.costToSatisfactory) : null]);
      await c.query(`UPDATE property.asset_work_order SET condition_after=$2 WHERE id=$1`, [woId, cond]);
      await this.rollLatestAssessment(c, wo.asset_id);
      return wo.assessment_id;
    }
    const a = (await c.query(
      `INSERT INTO property.asset_condition_assessment (asset_id, assessment_date, condition, method, assessor, remaining_life_years, cost_to_satisfactory, notes, created_by)
       VALUES ($1,$2,$3,'work_order',$4,$5,$6,$7,$8) RETURNING id`,
      [wo.asset_id, wo.done || new Date().toISOString().slice(0, 10), cond, wo.assigned_to || null,
       dto.remainingLifeYears != null && dto.remainingLifeYears !== '' ? Number(dto.remainingLifeYears) : null, round2(dto.costToSatisfactory || 0),
       `Condition after work order ${wo.wo_number}.`, user])).rows[0].id;
    await c.query(`UPDATE property.asset_work_order SET condition_after=$2, assessment_id=$3 WHERE id=$1`, [woId, cond, a]);
    await this.rollLatestAssessment(c, wo.asset_id);
    return a;
  }
  async removeWorkOrder(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.asset_work_order WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Work order not found');
      return { removed: id };
    });
  }
  async workOrderSummary(council: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE status NOT IN ('complete','cancelled')) AS open,
              count(*) FILTER (WHERE status NOT IN ('complete','cancelled') AND due_date < current_date) AS overdue,
              count(*) FILTER (WHERE status='in_progress') AS in_progress,
              count(*) FILTER (WHERE status='complete' AND completed_date >= date_trunc('month', current_date)) AS completed_month,
              COALESCE(sum(actual_cost) FILTER (WHERE status='complete'),0) AS spend,
              COALESCE(sum(estimated_cost) FILTER (WHERE status NOT IN ('complete','cancelled')),0) AS committed
         FROM property.asset_work_order`))[0];
    return { open: Number(s.open || 0), overdue: Number(s.overdue || 0), inProgress: Number(s.in_progress || 0), completedThisMonth: Number(s.completed_month || 0), completedSpend: round2(s.spend), openCommitted: round2(s.committed) };
  }

  // ==========================================================================
  //  Work in progress + capitalisation
  // ==========================================================================
  listWip(council: string) {
    return this.tenant.query(council,
      `SELECT a.id, a.asset_number AS "assetNumber", a.name, cl.name AS "class", a.location, a.acquisition_cost AS "cost",
              a.acquisition_date AS "startDate", a.responsible_officer AS "responsibleOfficer"
         FROM property.asset a LEFT JOIN property.asset_class cl ON cl.id=a.class_id
        WHERE a.status='under_construction' ORDER BY a.asset_number`);
  }
  /** Create a work-in-progress asset (no GL post; costs are added via WIP costs). */
  async createWip(council: string, user: string | null, dto: any) {
    if (!dto.name) throw new BadRequestException('A WIP asset needs a name');
    return this.tenant.withUser(council, user, async (c) => {
      const cls = dto.classId ? (await c.query(`SELECT cost_centre_id FROM property.asset_class WHERE id=$1`, [dto.classId])).rows[0] : null;
      const num = (await c.query(`SELECT meta.next_sequence_value('ASSET_NUMBER') AS n`)).rows[0].n;
      const id = (await c.query(
        `INSERT INTO property.asset (asset_number, name, description, class_id, cost_centre_id, location, status, acquisition_cost, fair_value, responsible_officer, latitude, longitude)
         VALUES ($1,$2,$3,$4,$5,$6,'under_construction',0,0,$7,$8,$9) RETURNING id`,
        [num, dto.name, dto.description || null, dto.classId || null, dto.costCentreId || cls?.cost_centre_id || null, dto.location || null, dto.responsibleOfficer || null,
         dto.latitude != null && dto.latitude !== '' ? Number(dto.latitude) : null, dto.longitude != null && dto.longitude !== '' ? Number(dto.longitude) : null])).rows[0].id;
      return { id, assetNumber: num };
    });
  }
  /** Add cost to a WIP asset: Dr Work in Progress (1450) / Cr Bank. */
  async addWipCost(council: string, user: string | null, id: string, dto: any) {
    const amount = round2(dto.amount);
    if (!(amount > 0)) throw new BadRequestException('Enter an amount');
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT status FROM property.asset WHERE id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Asset not found');
      if (a.status !== 'under_construction') throw new BadRequestException('Costs can only be added to a work-in-progress asset.');
      const date = dto.date || new Date().toISOString().slice(0, 10);
      const jr = await this.finance.postSubledgerJournal(c, user, { date, narration: dto.description || `WIP cost — asset ${id}`, source: 'assets', lines: [
        { accountCode: '1450', debit: amount, credit: 0, narration: dto.description || 'Work in progress' },
        { accountCode: BANK, debit: 0, credit: amount, narration: 'WIP expenditure' },
      ] });
      await c.query(`UPDATE property.asset SET acquisition_cost = acquisition_cost + $2, fair_value = COALESCE(fair_value,0) + $2 WHERE id=$1`, [id, amount]);
      await c.query(`INSERT INTO property.asset_transaction (asset_id, txn_type, txn_date, amount, narration, gl_journal_id) VALUES ($1,'wip_cost',$2,$3,$4,$5)`, [id, date, amount, dto.description || 'WIP cost', jr.id]);
      return { id, added: amount };
    });
  }
  /** Capitalise a WIP asset: reclassify Work in Progress → PP&E and begin
   *  depreciation from the capitalisation date. */
  async capitaliseWip(council: string, user: string | null, id: string, dto: any) {
    let mail: any[] = [];
    const out = await this.tenant.withUser(council, user, async (c) => {
      if ((await this.authority.settings(council, c)).hold.capitalisation) {
        const a = (await c.query(`SELECT asset_number, name, status, acquisition_cost FROM property.asset WHERE id=$1`, [id])).rows[0];
        if (!a) throw new NotFoundException('Asset not found');
        if (a.status !== 'under_construction') throw new BadRequestException('Only a work-in-progress asset can be capitalised.');
        const cost = round2(a.acquisition_cost);
        if (cost <= 0) throw new BadRequestException('There is no accumulated cost to capitalise.');
        const h = await this.approvals.holdChange(c, council, user, {
          kind: 'capitalisation', recordId: id, recordLabel: `${a.asset_number} ${a.name}`,
          summary: `Capitalise ${a.asset_number} ${a.name} at its cost to date, $${cost.toFixed(2)}${dto.date ? `, dated ${dto.date}` : ''}.`,
          before: { status: 'Work in progress', cost }, after: { date: dto.date || null, usefulLifeYears: dto.usefulLifeYears || null, condition: dto.condition || null },
          amount: cost, title: `Capitalisation: ${a.asset_number} ${a.name}`,
        });
        mail = h.mail;
        return { id, held: { approvalId: h.result.approvalId, reference: h.result.reference }, capitalised: 0, proposed: cost };
      }
      return this.postCapitalisation(c, user, id, dto);
    });
    if (mail.length) await this.approvals.sendRaised(council, mail);
    return out;
  }

  /** Capitalise within the caller's transaction. */
  private async postCapitalisation(c: PoolClient, user: string | null, id: string, dto: any) {
    {
      const a = (await c.query(`SELECT a.*, cl.asset_account_id, cl.default_useful_life FROM property.asset a LEFT JOIN property.asset_class cl ON cl.id=a.class_id WHERE a.id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Asset not found');
      if (a.status !== 'under_construction') throw new BadRequestException('Only a work-in-progress asset can be capitalised.');
      const cost = round2(a.acquisition_cost);
      if (cost <= 0) throw new BadRequestException('There is no accumulated cost to capitalise.');
      const date = dto.date || new Date().toISOString().slice(0, 10);
      const assetAcct = a.asset_account_id ? (await c.query(`SELECT code FROM property.gl_account WHERE id=$1`, [a.asset_account_id])).rows[0]?.code : '1400';
      const jr = await this.finance.postSubledgerJournal(c, user, { date, narration: `Capitalise ${a.asset_number} — ${a.name}`, source: 'assets', lines: [
        { accountCode: assetAcct || '1400', debit: cost, credit: 0, narration: 'Capitalisation' },
        { accountCode: '1450', debit: 0, credit: cost, narration: 'WIP reclassified' },
      ] });
      const life = dto.usefulLifeYears ? Number(dto.usefulLifeYears) : a.default_useful_life || null;
      await c.query(`UPDATE property.asset SET status='active', acquisition_date=$2, useful_life_years=$3, condition=$4, depreciated_to=$2 WHERE id=$1`,
        [id, date, life, dto.condition ? Math.max(1, Math.min(5, Math.round(Number(dto.condition)))) : (a.condition || 1)]);
      await c.query(`INSERT INTO property.asset_transaction (asset_id, txn_type, txn_date, amount, narration, gl_journal_id) VALUES ($1,'capitalisation',$2,$3,$4,$5)`, [id, date, cost, `Capitalised ${a.name}`, jr.id]);
      return { id, capitalised: cost };
    }
  }

  // ==========================================================================
  //  Impairment
  // ==========================================================================
  /** Recognise an impairment loss: Dr Asset Impairment Losses (5900) / Cr
   *  Accumulated Depreciation & Impairment (1490) — reducing the carrying amount.
   *  The amount may be given directly, or derived from a recoverable amount. */
  async impair(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT * FROM property.asset WHERE id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Asset not found');
      if (a.status === 'disposed') throw new BadRequestException('A disposed asset cannot be impaired.');
      const carrying = round2(Number(a.acquisition_cost) - Number(a.accumulated_depreciation));
      let amount: number;
      if (dto.recoverableAmount != null && dto.recoverableAmount !== '') amount = round2(carrying - Number(dto.recoverableAmount));
      else amount = round2(dto.amount);
      if (!(amount > 0)) throw new BadRequestException('The impairment amount must be positive (recoverable amount below carrying).');
      if (amount > carrying + 0.01) throw new BadRequestException('The impairment cannot exceed the carrying amount.');
      const date = dto.date || new Date().toISOString().slice(0, 10);
      const jr = await this.finance.postSubledgerJournal(c, user, { date, narration: `Impairment — ${a.asset_number} — ${dto.reason || 'impairment'}`.slice(0, 200), source: 'assets', lines: [
        { accountCode: '5900', debit: amount, credit: 0, narration: dto.reason || 'Impairment loss' },
        { accountCode: '1490', debit: 0, credit: amount, narration: 'Accumulated impairment' },
      ] });
      await c.query(`UPDATE property.asset SET accumulated_depreciation = accumulated_depreciation + $2, impairment_total = impairment_total + $2 WHERE id=$1`, [id, amount]);
      await c.query(`INSERT INTO property.asset_transaction (asset_id, txn_type, txn_date, amount, narration, gl_journal_id) VALUES ($1,'impairment',$2,$3,$4,$5)`, [id, date, amount, dto.reason || 'Impairment', jr.id]);
      return { id, impaired: amount, newCarrying: round2(carrying - amount) };
    });
  }

  async summary(council: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(acquisition_cost),0) AS cost, COALESCE(sum(accumulated_depreciation),0) AS accum
         FROM property.asset WHERE status<>'disposed'`))[0];
    const recon = await this.reconcile(council);
    return { assets: s.n, grossCost: round2(s.cost), accumulatedDepreciation: round2(s.accum), carrying: round2(Number(s.cost) - Number(s.accum)), reconciled: recon.matched, glCarrying: recon.glCarrying };
  }
}

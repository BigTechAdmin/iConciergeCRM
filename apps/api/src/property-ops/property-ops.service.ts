import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { RegisterCount } from '../common/register-cap';

/** How many subdivision / consolidation proposals the register returns. Named once
 *  so the list read and the count endpoint beside it cannot drift apart. */
const PROPOSALS_CAP = 500;

interface TorrensChild { lot: string; landArea?: number; address?: string; classificationCode?: string; }
interface StrataLot { lot: string; unitEntitlement: number; address?: string; }

/**
 * PropertyOpsService — subdivision and consolidation.
 *
 *  • Torrens subdivision: one parent parcel -> N child parcels (new Deposited
 *    Plan), each with its own property.
 *  • Strata subdivision:  one parent parcel -> a Strata Plan with N unit lots,
 *    each carrying a unit entitlement (which must sum to the aggregate), each
 *    with its own property. Rateable value is later apportioned by entitlement.
 *  • Consolidation:       N parent parcels -> one new parcel + property.
 *
 * Parents are superseded to 'historical' (with a pointer to the transaction);
 * full provenance and audit are preserved. Everything runs in one DB
 * transaction, so an operation either completes wholly or not at all.
 */
@Injectable()
export class PropertyOpsService {
  constructor(private readonly tenant: TenantService) {}

  private async titleTypeId(c: PoolClient, code: string): Promise<string> {
    const r = await c.query('SELECT id FROM property.title_type WHERE code=$1', [code]);
    if (!r.rowCount) throw new BadRequestException(`Title type ${code} not configured`);
    return r.rows[0].id;
  }
  private async seq(c: PoolClient, code: string): Promise<string> {
    const r = await c.query('SELECT meta.next_sequence_value($1) AS v', [code]);
    return r.rows[0].v;
  }
  private async classificationId(c: PoolClient, code?: string): Promise<string | null> {
    if (!code) return null;
    const r = await c.query(
      `SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id
        WHERE ls.code='PROPERTY_CLASSIFICATION' AND lv.code=$1`, [code]);
    return r.rowCount ? r.rows[0].id : null;
  }

  /** Load a parent parcel + its (first) property, or throw. */
  private async loadParent(c: PoolClient, parcelId: string) {
    const r = await c.query(
      `SELECT pa.id, pa.parcel_number, pa.status, pa.parcel_type_id, pa.land_area, pa.strata_transaction_id, pa.zoning_id,
              pr.id AS property_id, pr.formatted_address, pr.street_id, pr.classification_id
         FROM property.parcel pa
         LEFT JOIN property.property_parcel pp ON pp.parcel_id = pa.id
         LEFT JOIN property.property pr ON pr.id = pp.property_id
        WHERE pa.id = $1`, [parcelId]);
    if (!r.rowCount) throw new NotFoundException(`Parcel ${parcelId} not found`);
    if (r.rows[0].status === 'historical') throw new BadRequestException('Parcel is already superseded');
    return r.rows[0];
  }

  /** Create a child parcel + property + link. Returns {parcelId, propertyId}. */
  private async createChild(
    c: PoolClient, userId: string | null, parent: any, txnId: string,
    opts: { titleTypeId: string; lot: string; planNumber: string; planPrefix: string; landArea?: number;
            address?: string; classificationId?: string | null; unitEntitlement?: number; strataTxnId?: string | null },
  ) {
    const parcelNumber = await this.seq(c, 'PARCEL_NUMBER');
    // store the raw plan number in the title fields; the title_type template
    // supplies the prefix (DP/SP/CT), so the formatted title reads cleanly.
    const pr = await c.query(
      `INSERT INTO property.parcel
         (parcel_number, parcel_type_id, title_type_id, title_fields, land_area, jurisdiction,
          created_by_transaction_id, unit_entitlement, strata_transaction_id, created_by, updated_by, zoning_id)
       VALUES ($1,$2,$3,$4,$5,'NSW',$6,$7,$8,$9,$9,$10) RETURNING id`,
      [parcelNumber, parent.parcel_type_id, opts.titleTypeId,
       JSON.stringify({ lot: opts.lot, plan: opts.planNumber }), opts.landArea ?? null,
       txnId, opts.unitEntitlement ?? null, opts.strataTxnId ?? null, userId,
       /* Build 37: a new lot keeps its parent parcel's zoning unless another is given. */
       opts.classificationId ?? parent.zoning_id ?? parent.classification_id ?? null],
    );
    const parcelId = pr.rows[0].id;

    const propertyNumber = (await c.query(`SELECT property.formatted_number('property', $1::text) AS v`, [await this.seq(c, 'PROPERTY_NUMBER')])).rows[0].v;
    const address = opts.address
      ?? `Lot ${opts.lot} ${opts.planPrefix} ${opts.planNumber}${parent.formatted_address ? ' (from ' + parent.formatted_address + ')' : ''}`;
    const propRes = await c.query(
      `INSERT INTO property.property
         (property_number, street_id, formatted_address, classification_id, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$5) RETURNING id`,
      [propertyNumber, parent.street_id ?? null, address,
       opts.classificationId ?? parent.classification_id ?? null, userId],
    );
    const propertyId = propRes.rows[0].id;

    await c.query(`INSERT INTO property.property_parcel (property_id, parcel_id, relationship) VALUES ($1,$2,'primary')`,
      [propertyId, parcelId]);
    await c.query(
      `INSERT INTO property.parcel_transaction_output (transaction_id, parcel_id, property_id, unit_entitlement)
       VALUES ($1,$2,$3,$4)`, [txnId, parcelId, propertyId, opts.unitEntitlement ?? null]);
    return { parcelId, propertyId, parcelNumber, propertyNumber, address };
  }

  private async supersedeParents(c: PoolClient, parentIds: string[], txnId: string) {
    await c.query(
      `UPDATE property.parcel SET status='historical', superseded_by_transaction_id=$2 WHERE id = ANY($1)`,
      [parentIds, txnId]);
    // mark linked properties historical too
    await c.query(
      `UPDATE property.property SET status='historical'
        WHERE id IN (SELECT property_id FROM property.property_parcel WHERE parcel_id = ANY($1))`,
      [parentIds]);
    for (const pid of parentIds)
      await c.query(`INSERT INTO property.parcel_transaction_input (transaction_id, parcel_id) VALUES ($1,$2)`, [txnId, pid]);
  }

  private async createTxn(c: PoolClient, userId: string | null, type: string,
                          planType: string, planNumber: string, effectiveDate: string,
                          aggregate?: number, description?: string,
                          ownershipBasis?: string, parentTxnId?: string | null) {
    const num = await this.seq(c, 'PROPERTY_TRANSACTION');
    const r = await c.query(
      `INSERT INTO property.parcel_transaction
         (transaction_number, type, status, plan_type, plan_number, aggregate_entitlement,
          effective_date, registered_date, description, ownership_basis, parent_transaction_id, created_by)
       VALUES ($1,$2,'registered',$3,$4,$5,$6,$6,$7,$8,$9,$10) RETURNING id, transaction_number`,
      [num, type, planType, planNumber, aggregate ?? null, effectiveDate, description ?? null,
       ownershipBasis ?? null, parentTxnId ?? null, userId]);
    return r.rows[0];
  }

  // --- Torrens subdivision --------------------------------------------------
  async subdivideTorrens(council: string, userId: string | null, dto: {
    parcelId: string; planNumber: string; effectiveDate?: string; children: TorrensChild[];
  }) {
    if (!dto.children?.length || dto.children.length < 2)
      throw new BadRequestException('A subdivision must produce at least two lots');
    const eff = dto.effectiveDate ?? new Date().toISOString().slice(0, 10);
    return this.tenant.withUser(council, userId, async (c) => {
      const parent = await this.loadParent(c, dto.parcelId);
      const dp = await this.titleTypeId(c, 'DP');
      const txn = await this.createTxn(c, userId, 'subdivision_torrens', 'DP', dto.planNumber, eff, undefined,
        `Torrens subdivision of parcel ${parent.parcel_number}`);
      const outputs: any[] = [];
      for (const ch of dto.children) {
        outputs.push(await this.createChild(c, userId, parent, txn.id, {
          titleTypeId: dp, lot: ch.lot, planNumber: dto.planNumber, planPrefix: 'DP', landArea: ch.landArea,
          address: ch.address, classificationId: await this.classificationId(c, ch.classificationCode),
        }));
      }
      await this.supersedeParents(c, [parent.id], txn.id);
      return { transaction: txn, type: 'subdivision_torrens', supersededParcel: parent.parcel_number, outputs };
    });
  }

  // --- Strata-family subdivision (strata / company / part-strata) -----------
  // Each produces N lots whose per-lot value (unit entitlement, or company
  // share) may vary but must sum to the aggregate.
  private async strataFamily(
    council: string, userId: string | null,
    mode: 'strata' | 'company' | 'part_strata',
    dto: { parcelId: string; planNumber: string; aggregate: number; effectiveDate?: string;
           lots: Array<{ lot: string; value: number; address?: string }> },
  ) {
    if (!dto.lots?.length) throw new BadRequestException('At least one lot is required');
    const sum = dto.lots.reduce((a, l) => a + Number(l.value || 0), 0);
    if (Number(dto.aggregate) !== sum)
      throw new BadRequestException(`Lot values sum to ${sum} but the aggregate is ${dto.aggregate}`);
    const cfg = {
      strata:      { code: 'SP',          type: 'subdivision_strata',      basis: 'unit_entitlement', prefix: 'SP', label: 'Strata subdivision' },
      company:     { code: 'COMPANY',     type: 'subdivision_company',     basis: 'company_share',    prefix: 'CT', label: 'Company-title subdivision' },
      part_strata: { code: 'PART_STRATA', type: 'subdivision_part_strata', basis: 'unit_entitlement', prefix: 'SP', label: 'Part-strata (strata on strata) subdivision' },
    }[mode];
    const eff = dto.effectiveDate ?? new Date().toISOString().slice(0, 10);
    return this.tenant.withUser(council, userId, async (c) => {
      const parent = await this.loadParent(c, dto.parcelId);
      if (mode === 'part_strata' && !parent.strata_transaction_id)
        throw new BadRequestException('Part-strata must be created from a lot that belongs to an existing strata scheme');
      const tt = await this.titleTypeId(c, cfg.code);
      const parentScheme = mode === 'part_strata' ? parent.strata_transaction_id : null;
      const txn = await this.createTxn(c, userId, cfg.type, cfg.prefix === 'CT' ? 'CT' : 'SP', dto.planNumber, eff,
        dto.aggregate, `${cfg.label} of parcel ${parent.parcel_number}`, cfg.basis, parentScheme);
      const outputs: any[] = [];
      for (const lot of dto.lots) {
        outputs.push(await this.createChild(c, userId, parent, txn.id, {
          titleTypeId: tt, lot: lot.lot, planNumber: dto.planNumber, planPrefix: cfg.prefix,
          address: lot.address, unitEntitlement: lot.value, strataTxnId: txn.id,
        }));
      }
      await this.supersedeParents(c, [parent.id], txn.id);
      return { transaction: txn, type: cfg.type, ownershipBasis: cfg.basis, aggregate: dto.aggregate,
        masterScheme: parentScheme, supersededParcel: parent.parcel_number, outputs };
    });
  }

  subdivideStrata(council: string, userId: string | null, dto: any) {
    return this.strataFamily(council, userId, 'strata',
      { parcelId: dto.parcelId, planNumber: dto.planNumber, aggregate: dto.aggregateEntitlement ?? dto.aggregate,
        effectiveDate: dto.effectiveDate, lots: (dto.lots || []).map((l: any) => ({ lot: l.lot, value: l.unitEntitlement ?? l.value, address: l.address })) });
  }
  subdivideCompany(council: string, userId: string | null, dto: any) {
    return this.strataFamily(council, userId, 'company',
      { parcelId: dto.parcelId, planNumber: dto.planNumber, aggregate: dto.aggregateShares ?? dto.aggregate,
        effectiveDate: dto.effectiveDate, lots: (dto.lots || []).map((l: any) => ({ lot: l.lot, value: l.shares ?? l.value, address: l.address })) });
  }
  subdividePartStrata(council: string, userId: string | null, dto: any) {
    return this.strataFamily(council, userId, 'part_strata',
      { parcelId: dto.parcelId, planNumber: dto.planNumber, aggregate: dto.aggregateEntitlement ?? dto.aggregate,
        effectiveDate: dto.effectiveDate, lots: (dto.lots || []).map((l: any) => ({ lot: l.lot, value: l.unitEntitlement ?? l.value, address: l.address })) });
  }

  // --- Consolidation --------------------------------------------------------
  async consolidate(council: string, userId: string | null, dto: {
    parcelIds: string[]; planNumber: string; lot: string; effectiveDate?: string; address?: string; classificationCode?: string;
  }) {
    if (!dto.parcelIds?.length || dto.parcelIds.length < 2)
      throw new BadRequestException('A consolidation needs at least two parcels');
    const eff = dto.effectiveDate ?? new Date().toISOString().slice(0, 10);
    return this.tenant.withUser(council, userId, async (c) => {
      const parents: any[] = [];
      let totalArea = 0;
      for (const id of dto.parcelIds) { const p = await this.loadParent(c, id); parents.push(p); totalArea += Number(p.land_area || 0); }
      const dp = await this.titleTypeId(c, 'DP');
      const txn = await this.createTxn(c, userId, 'consolidation', 'DP', dto.planNumber, eff, undefined,
        `Consolidation of ${parents.length} parcels`);
      const child = await this.createChild(c, userId, parents[0], txn.id, {
        titleTypeId: dp, lot: dto.lot, planNumber: dto.planNumber, planPrefix: 'DP', landArea: totalArea || undefined,
        address: dto.address, classificationId: await this.classificationId(c, dto.classificationCode),
      });
      await this.supersedeParents(c, parents.map((p) => p.id), txn.id);
      return { transaction: txn, type: 'consolidation', supersededParcels: parents.map((p) => p.parcel_number), output: child };
    });
  }

  // ==========================================================================
  //  Rates assessments for (subdivided) parcels
  // ==========================================================================
  /** Ensure a property's rate assessment carries the chosen rating category and
   *  rateable value. Every new property already gets a BARE assessment (via the
   *  auto-create trigger); this populates that bare one, or creates one if none
   *  exists, or leaves an already-categorised assessment untouched.
   *  Returns { outcome: 'created'|'updated'|'skipped', assessmentNumber }. */
  private async applyAssessment(c: PoolClient, propertyId: string, opts: { ratingCategoryCode?: string; rateableValue?: number } = {}) {
    const cat = opts.ratingCategoryCode
      ? (await c.query(`SELECT id, code FROM property.rating_category WHERE code=$1`, [opts.ratingCategoryCode])).rows[0]
      : null;
    const owner = (await c.query(
      `SELECT customer_id FROM property.property_role WHERE property_id=$1 AND role='owner' AND is_current ORDER BY is_primary DESC LIMIT 1`, [propertyId])).rows[0];
    const existing = (await c.query(
      `SELECT id, assessment_number, rating_category_id, rateable_value FROM property.rate_assessment WHERE property_id=$1 ORDER BY created_at LIMIT 1`, [propertyId])).rows[0];

    if (existing) {
      const isBare = !existing.rating_category_id && (existing.rateable_value == null || Number(existing.rateable_value) === 0);
      if (isBare && (cat || opts.rateableValue != null)) {
        await c.query(
          `UPDATE property.rate_assessment SET rating_category_id=COALESCE($2, rating_category_id), rating_category=COALESCE($3, rating_category),
             rateable_value=COALESCE($4, rateable_value), ratepayer_customer_id=COALESCE(ratepayer_customer_id, $5), rateable=true WHERE id=$1`,
          [existing.id, cat?.id || null, cat?.code || null, opts.rateableValue ?? null, owner?.customer_id || null]);
        return { outcome: 'updated', assessmentId: existing.id, assessmentNumber: existing.assessment_number };
      }
      return { outcome: 'skipped', assessmentId: existing.id, assessmentNumber: existing.assessment_number };
    }
    const num = (await c.query(`SELECT property.formatted_number('assessment', meta.next_sequence_value('RATE_ASSESSMENT_NUMBER')::text) AS v`)).rows[0].v;
    const r = await c.query(
      `INSERT INTO property.rate_assessment
         (assessment_number, property_id, ratepayer_customer_id, rating_category_id, rating_category, rateable_value, status, effective_date, balance, rateable)
       VALUES ($1,$2,$3,$4,$5,$6,'active',current_date,0,true) RETURNING id`,
      [num, propertyId, owner?.customer_id || null, cat?.id || null, cat?.code || null, opts.rateableValue ?? null]);
    return { outcome: 'created', assessmentId: r.rows[0].id, assessmentNumber: num };
  }

  /** Raise/populate a rates assessment for a set of (subdivided) properties —
   *  "create a rates assessment for each new parcel". Fills the bare auto-created
   *  assessment with the chosen rating category + rateable value. */
  async createAssessmentsForProperties(council: string, userId: string | null, dto: { items: Array<{ propertyId: string; ratingCategoryCode?: string; rateableValue?: number }> }) {
    if (!dto.items?.length) throw new BadRequestException('No properties selected');
    return this.tenant.withUser(council, userId, async (c) => {
      const assessments: any[] = []; let created = 0, updated = 0, skipped = 0;
      for (const it of dto.items) {
        const a = await this.applyAssessment(c, it.propertyId, { ratingCategoryCode: it.ratingCategoryCode, rateableValue: it.rateableValue });
        if (a.outcome === 'created') created++; else if (a.outcome === 'updated') updated++; else skipped++;
        assessments.push({ propertyId: it.propertyId, ...a });
      }
      return { created, updated, skipped, raised: created + updated, assessments };
    });
  }

  // ==========================================================================
  //  Parcel maintenance
  // ==========================================================================
  /**
   * What removing a parcel would DO, as one SQL expression over the alias `pa`.
   *
   * 'retire' and 'delete' are different words to a records officer, and a screen
   * that promises one and performs the other is worse than no button at all. So
   * the confirmation has to be able to say which, before it happens, and this is
   * the single expression both the search (which tells the screen what to warn
   * about) and `deleteParcel` (which acts) read it from. Two copies of this
   * predicate would be exactly the drift that makes the promise false.
   *
   *   blocked  a superseded parcel is the input to a registered transaction and
   *            is not removable at all.
   *   retire   the parcel was born of a transaction, or carries a rate
   *            assessment: provenance and the rates ledger both need it, so it
   *            goes to 'inactive' and stays readable.
   *   delete   a genuine orphan, keyed in error and connected to nothing.
   */
  private static readonly REMOVAL_EFFECT_SQL = `
    CASE WHEN pa.status='historical' THEN 'blocked'
         WHEN pa.created_by_transaction_id IS NOT NULL
           OR EXISTS (SELECT 1 FROM property.rate_assessment ra
                        JOIN property.property_parcel pp ON pp.property_id=ra.property_id
                       WHERE pp.parcel_id=pa.id) THEN 'retire'
         ELSE 'delete' END`;

  /** Search active parcels (for picking parent titles / the parcel-attribute title,
   *  and for parcel maintenance, which needs `removalEffect` to warn honestly). */
  searchParcels(council: string, q: string) {
    const like = `%${(q || '').trim()}%`;
    return this.tenant.query(council,
      `SELECT pa.id, pa.parcel_number AS "parcelNumber", pa.formatted_title AS "formattedTitle",
              pa.title_fields AS "titleFields", pa.lpi_lot_id AS "lpiLotId", pa.status,
              tt.code AS "titleTypeCode", tt.name AS "titleType",
              pr.id AS "propertyId", pr.formatted_address AS "address",
              ${PropertyOpsService.REMOVAL_EFFECT_SQL} AS "removalEffect"
         FROM property.parcel pa
         LEFT JOIN property.title_type tt ON tt.id=pa.title_type_id
         LEFT JOIN property.property_parcel pp ON pp.parcel_id=pa.id
         LEFT JOIN property.property pr ON pr.id=pp.property_id
        WHERE pa.status<>'historical'
          AND ($1='%%' OR pa.parcel_number ILIKE $1 OR pa.formatted_title ILIKE $1 OR pa.lpi_lot_id ILIKE $1 OR pr.formatted_address ILIKE $1)
        ORDER BY pa.parcel_number LIMIT 25`, [like]);
  }

  /** Delete (or retire) a parcel. If it has transaction lineage or an assessment
   *  it is retired to 'inactive' rather than hard-deleted, to preserve provenance.
   *  Which of the two happened is in the response, because the screen said which
   *  it would be and the officer is entitled to see that it was. */
  async deleteParcel(council: string, userId: string | null, parcelId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      // Read the effect from the same expression the search showed the officer, so
      // the act and the warning cannot disagree.
      const p = (await c.query(
        `SELECT pa.parcel_number, ${PropertyOpsService.REMOVAL_EFFECT_SQL} AS effect FROM property.parcel pa WHERE pa.id=$1`, [parcelId])).rows[0];
      if (!p) throw new NotFoundException('Parcel not found');
      if (p.effect === 'blocked') throw new BadRequestException('That parcel is already superseded');
      if (p.effect === 'retire') {
        await c.query(`UPDATE property.parcel SET status='inactive', updated_by=$2 WHERE id=$1`, [parcelId, userId]);
        return { ok: true, retired: true, parcelNumber: p.parcel_number };
      }
      /* Build 38: a land parcel with current owners of its own and no property keeps its owners. */
      const owned = await c.query(`SELECT 1 FROM property.property_role WHERE parcel_id=$1 AND property_id IS NULL AND is_current LIMIT 1`, [parcelId]);
      if (owned.rowCount) throw new BadRequestException('That land parcel has current owners recorded against it. End its owners on Search Land Parcels first, or retire it instead.');
      await c.query(`DELETE FROM property.property_parcel WHERE parcel_id=$1`, [parcelId]);
      await c.query(`DELETE FROM property.parcel WHERE id=$1`, [parcelId]);
      return { ok: true, deleted: true, parcelNumber: p.parcel_number };
    });
  }

  // ==========================================================================
  //  Subdivision / Consolidation Proposals (screenshot i_pr050)
  // ==========================================================================
  /** One predicate for the proposals register and the count beside it. Written as
   *  the same single parameter both use, so the heading and the rows cannot come to
   *  mean different things. */
  private static readonly PROPOSAL_MATCH =
    `($1='%%' OR sp.proposal_number ILIKE $1 OR sp.proposed_plan_number ILIKE $1 OR sp.subdivision_name ILIKE $1)`;

  /**
   * How many subdivision and consolidation proposals the search really matches.
   *
   * The register returns the newest 500 and the grid filtered THOSE in the browser,
   * so a proposal older than the last five hundred could not be found from the
   * screen at all - and this register is permanent: a proposal is the paper trail
   * for how a parcel became several, and it is looked up years later when somebody
   * queries a title or a rate assessment that came out of it. A growing council
   * lodges a few hundred a year.
   *
   * The free text now runs on the server for the same reason the count exists, so
   * the register's one search cell reaches every proposal rather than the page.
   */
  async proposalsCount(council: string, q?: string): Promise<RegisterCount> {
    const like = `%${(q || '').trim()}%`;
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.subdivision_proposal sp
        WHERE ${PropertyOpsService.PROPOSAL_MATCH}`, [like]);
    return { total: Number(r?.n || 0), cap: PROPOSALS_CAP };
  }

  async listProposals(council: string, q?: string) {
    const like = `%${(q || '').trim()}%`;
    return this.tenant.query(council,
      `SELECT sp.id, sp.proposal_number AS "proposalNumber", sp.kind, sp.status,
              sp.proposed_plan_number AS "proposedPlanNumber", sp.subdivision_name AS "subdivisionName",
              sp.number_of_lots AS "numberOfLots", sp.start_lot_number AS "startLot", sp.end_lot_number AS "endLot",
              tt.label AS "proposedPlanTitleType", ct.label AS "consentType",
              sp.consent_year AS "consentYear", sp.consent_number AS "consentNumber",
              pa.parcel_number AS "parentParcel", sp.created_at AS "createdAt"
         FROM property.subdivision_proposal sp
         LEFT JOIN meta.lookup_value tt ON tt.id=sp.proposed_plan_title_type_id
         LEFT JOIN meta.lookup_value ct ON ct.id=sp.consent_type_id
         LEFT JOIN property.parcel pa ON pa.id=sp.parcel_attribute_title_parcel_id
        WHERE ${PropertyOpsService.PROPOSAL_MATCH}
        ORDER BY sp.created_at DESC LIMIT ${PROPOSALS_CAP}`, [like]);
  }

  async getProposal(council: string, id: string) {
    const sp = (await this.tenant.query<any>(council,
      `SELECT sp.*, tt.label AS "proposedPlanTitleTypeLabel", tt.code AS "proposedPlanTitleTypeCode",
              ct.label AS "consentTypeLabel", ct.code AS "consentTypeCode",
              pa.parcel_number AS "parentParcelNumber", pa.formatted_title AS "parentParcelTitle"
         FROM property.subdivision_proposal sp
         LEFT JOIN meta.lookup_value tt ON tt.id=sp.proposed_plan_title_type_id
         LEFT JOIN meta.lookup_value ct ON ct.id=sp.consent_type_id
         LEFT JOIN property.parcel pa ON pa.id=sp.parcel_attribute_title_parcel_id
        WHERE sp.id=$1`, [id]))[0];
    if (!sp) throw new NotFoundException('Proposal not found');
    sp.parents = await this.tenant.query(council,
      `SELECT id, parcel_id AS "parcelId", parcel_number AS "parcelNumber", formatted_title AS "formattedTitle"
         FROM property.subdivision_proposal_parent WHERE proposal_id=$1 ORDER BY created_at`, [id]);
    // if executed, the resulting lots
    if (sp.registered_transaction_id) {
      sp.outputs = await this.tenant.query(council,
        `SELECT o.parcel_id AS "parcelId", o.property_id AS "propertyId", pa.parcel_number AS "parcelNumber",
                pa.formatted_title AS "formattedTitle", pr.formatted_address AS "address",
                (SELECT ra.assessment_number FROM property.rate_assessment ra WHERE ra.property_id=o.property_id ORDER BY ra.created_at LIMIT 1) AS "assessmentNumber"
           FROM property.parcel_transaction_output o
           LEFT JOIN property.parcel pa ON pa.id=o.parcel_id
           LEFT JOIN property.property pr ON pr.id=o.property_id
          WHERE o.transaction_id=$1 ORDER BY pa.parcel_number`, [sp.registered_transaction_id]);
    }
    return sp;
  }

  private async lookupValueId(c: PoolClient, setCode: string, valueCode?: string): Promise<string | null> {
    if (!valueCode) return null;
    const r = await c.query(
      `SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id WHERE ls.code=$1 AND lv.code=$2`, [setCode, valueCode]);
    return r.rows[0]?.id || null;
  }

  async saveProposal(council: string, userId: string | null, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const cols = {
        kind: dto.kind === 'consolidation' ? 'consolidation' : 'subdivision',
        plan_type: ['torrens', 'strata', 'company', 'part_strata'].includes(dto.planType) ? dto.planType : 'torrens',
        aggregate_entitlement: dto.aggregateEntitlement != null && dto.aggregateEntitlement !== '' ? Number(dto.aggregateEntitlement) : null,
        proposed_plan_title_type_id: dto.proposedPlanTitleTypeId || await this.lookupValueId(c, 'PROPOSED_PLAN_TITLE_TYPE', dto.proposedPlanTitleTypeCode) || null,
        consent_type_id: dto.consentTypeId || await this.lookupValueId(c, 'SUBDIVISION_CONSENT_TYPE', dto.consentTypeCode) || null,
        consent_year: dto.consentYear || null,
        consent_number: dto.consentNumber || null,
        consent_part: dto.consentPart || null,
        proposed_plan_number: dto.proposedPlanNumber || null,
        subdivision_name: dto.subdivisionName || null,
        number_of_lots: dto.numberOfLots || null,
        start_lot_number: dto.startLotNumber || null,
        end_lot_number: dto.endLotNumber || null,
        parcel_attribute_title_parcel_id: dto.parcelAttributeTitleParcelId || null,
        effective_date: dto.effectiveDate || null,
        notes: dto.notes || null,
      };
      let id = dto.id;
      if (id) {
        const sets = Object.keys(cols).map((k, i) => `${k}=$${i + 2}`).join(', ');
        await c.query(`UPDATE property.subdivision_proposal SET ${sets}, updated_by=$${Object.keys(cols).length + 2} WHERE id=$1`,
          [id, ...Object.values(cols), userId]);
      } else {
        const num = await this.seq(c, 'SUBDIVISION_PROPOSAL');
        const keys = Object.keys(cols);
        const r = await c.query(
          `INSERT INTO property.subdivision_proposal (proposal_number, ${keys.join(', ')}, created_by, updated_by)
           VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')}, $${keys.length + 2}, $${keys.length + 2}) RETURNING id`,
          [num, ...Object.values(cols), userId]);
        id = r.rows[0].id;
      }
      // replace parent titles if supplied
      if (Array.isArray(dto.parents)) {
        await c.query(`DELETE FROM property.subdivision_proposal_parent WHERE proposal_id=$1`, [id]);
        for (const p of dto.parents) {
          const pid = typeof p === 'string' ? p : p.parcelId;
          if (!pid) continue;
          const par = (await c.query(`SELECT parcel_number, formatted_title FROM property.parcel WHERE id=$1`, [pid])).rows[0];
          await c.query(`INSERT INTO property.subdivision_proposal_parent (proposal_id, parcel_id, parcel_number, formatted_title) VALUES ($1,$2,$3,$4) ON CONFLICT (proposal_id, parcel_id) DO NOTHING`,
            [id, pid, par?.parcel_number || null, par?.formatted_title || null]);
        }
      }
      return { id };
    });
  }

  async deleteProposal(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const sp = (await c.query(`SELECT status FROM property.subdivision_proposal WHERE id=$1`, [id])).rows[0];
      if (!sp) throw new NotFoundException('Proposal not found');
      if (sp.status === 'registered') throw new BadRequestException('A registered proposal cannot be deleted.');
      await c.query(`DELETE FROM property.subdivision_proposal WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  // strata-family configuration (mirrors strataFamily) — for proposal execution.
  private readonly STRATA_CFG: Record<string, { code: string; type: string; basis: string; prefix: string }> = {
    strata:      { code: 'SP',          type: 'subdivision_strata',      basis: 'unit_entitlement', prefix: 'SP' },
    company:     { code: 'COMPANY',     type: 'subdivision_company',     basis: 'company_share',    prefix: 'CT' },
    part_strata: { code: 'PART_STRATA', type: 'subdivision_part_strata', basis: 'unit_entitlement', prefix: 'SP' },
  };

  /** Execute a proposal: register the proposed plan by creating the new parcels +
   *  properties (Torrens, Strata, Company or Part-strata — or a Consolidation),
   *  superseding the parent titles, and optionally raising a rates assessment for
   *  each new parcel. */
  async executeProposal(council: string, userId: string | null, id: string, opts: { createAssessments?: boolean; ratingCategoryCode?: string; rateableValue?: number } = {}) {
    return this.tenant.withUser(council, userId, async (c) => {
      const sp = (await c.query(`SELECT * FROM property.subdivision_proposal WHERE id=$1`, [id])).rows[0];
      if (!sp) throw new NotFoundException('Proposal not found');
      if (sp.status === 'registered') throw new BadRequestException('This proposal is already registered.');
      if (!sp.parcel_attribute_title_parcel_id) throw new BadRequestException('Set the Parcel Attribute Title (the parent parcel) before executing.');
      const eff = sp.effective_date ? String(sp.effective_date).slice(0, 10) : new Date().toISOString().slice(0, 10);
      const planNumber = sp.proposed_plan_number || sp.proposal_number;
      const parent = await this.loadParent(c, sp.parcel_attribute_title_parcel_id);
      const otherParentIds = (await c.query(`SELECT parcel_id FROM property.subdivision_proposal_parent WHERE proposal_id=$1 AND parcel_id IS NOT NULL AND parcel_id<>$2`, [id, parent.id])).rows.map((r) => r.parcel_id);
      const raise = async (child: any) => {
        if (opts.createAssessments) { const a = await this.applyAssessment(c, child.propertyId, { ratingCategoryCode: opts.ratingCategoryCode, rateableValue: opts.rateableValue }); child.assessmentNumber = a.assessmentNumber; }
        return child;
      };

      let txn: any; const outputs: any[] = [];

      if (sp.kind === 'consolidation') {
        // consolidate the parent title(s) into a single new parcel
        const dp = await this.titleTypeId(c, 'DP');
        let totalArea = Number(parent.land_area || 0);
        for (const pid of otherParentIds) { const p = await this.loadParent(c, pid); totalArea += Number(p.land_area || 0); }
        txn = await this.createTxn(c, userId, 'consolidation', 'DP', planNumber, eff, undefined, `Consolidation registered from proposal ${sp.proposal_number}`);
        const child: any = await this.createChild(c, userId, parent, txn.id, { titleTypeId: dp, lot: String(sp.start_lot_number || 1), planNumber, planPrefix: 'DP', landArea: totalArea || undefined });
        outputs.push(await raise(child));
        await this.supersedeParents(c, [parent.id, ...otherParentIds], txn.id);
      } else {
        // subdivision — Torrens or the strata family, over the start..end lot range
        const start = Number(sp.start_lot_number), end = Number(sp.end_lot_number);
        if (!start || !end || end < start) throw new BadRequestException('Set a valid Start and End Lot Number.');
        const nLots = end - start + 1;
        if (nLots < 2) throw new BadRequestException('A subdivision must produce at least two lots.');
        const planType = ['strata', 'company', 'part_strata'].includes(sp.plan_type) ? sp.plan_type : 'torrens';

        if (planType === 'torrens') {
          const dp = await this.titleTypeId(c, 'DP');
          txn = await this.createTxn(c, userId, 'subdivision_torrens', 'DP', planNumber, eff, undefined,
            `Registered from proposal ${sp.proposal_number}${sp.subdivision_name ? ' — ' + sp.subdivision_name : ''}`);
          for (let n = start; n <= end; n++) {
            outputs.push(await raise(await this.createChild(c, userId, parent, txn.id, { titleTypeId: dp, lot: String(n), planNumber, planPrefix: 'DP' })));
          }
        } else {
          const cfg = this.STRATA_CFG[planType];
          if (planType === 'part_strata' && !parent.strata_transaction_id) throw new BadRequestException('Part-strata must be registered from a lot that already belongs to a strata scheme.');
          const tt = await this.titleTypeId(c, cfg.code);
          const parentScheme = planType === 'part_strata' ? parent.strata_transaction_id : null;
          // even split of the aggregate across the lots (remainder to the last lot)
          const aggregate = Number(sp.aggregate_entitlement) || nLots;   // default 1 unit per lot
          const base = Math.floor(aggregate / nLots);
          txn = await this.createTxn(c, userId, cfg.type, cfg.prefix === 'CT' ? 'CT' : 'SP', planNumber, eff, aggregate,
            `Registered from proposal ${sp.proposal_number}${sp.subdivision_name ? ' — ' + sp.subdivision_name : ''}`, cfg.basis, parentScheme);
          let i = 0;
          for (let n = start; n <= end; n++) {
            const value = (i === nLots - 1) ? aggregate - base * (nLots - 1) : base;
            outputs.push(await raise(await this.createChild(c, userId, parent, txn.id, { titleTypeId: tt, lot: String(n), planNumber, planPrefix: cfg.prefix, unitEntitlement: value, strataTxnId: txn.id })));
            i++;
          }
        }
        await this.supersedeParents(c, [parent.id, ...otherParentIds], txn.id);
      }

      await c.query(`UPDATE property.subdivision_proposal SET status='registered', registered_transaction_id=$2, updated_by=$3 WHERE id=$1`, [id, txn.id, userId]);
      return { transaction: txn, proposalNumber: sp.proposal_number, kind: sp.kind, planType: sp.plan_type, supersededParcel: parent.parcel_number, outputs, assessmentsCreated: opts.createAssessments ? outputs.length : 0 };
    });
  }

  /** History/provenance for a parcel: the transaction that created it and the one that superseded it. */
  async lineage(council: string, parcelId: string) {
    const rows = await this.tenant.query(council,
      `SELECT pa.parcel_number, pa.status, pa.unit_entitlement,
              ct.transaction_number AS created_by, ct.type AS created_type,
              st.transaction_number AS superseded_by, st.type AS superseded_type
         FROM property.parcel pa
         LEFT JOIN property.parcel_transaction ct ON ct.id = pa.created_by_transaction_id
         LEFT JOIN property.parcel_transaction st ON st.id = pa.superseded_by_transaction_id
        WHERE pa.id = $1`, [parcelId]);
    if (!rows.length) throw new NotFoundException('Parcel not found');
    return rows[0];
  }
}

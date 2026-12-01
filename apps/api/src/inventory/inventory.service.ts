import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { csvCell, parseDelimited, toIsoDate, toNumber } from '../migration/csv';

import { round2 } from '../common/money';
/* =============================================================================
 * STORES AND INVENTORY.
 *
 * ============================== WHAT WAS THERE ===============================
 *
 * Nothing: 0 met, 0 partial, 25 absent. There was no stock item, no location, no
 * quantity and no movement in the product. A council's stores issues reached a
 * job the only way they could, as a supplier bill coded to it, which means the
 * council bought a pallet of road base in July and the whole pallet landed on
 * whichever job happened to be open that day.
 *
 * ========================== THE ONE MECHANISM IN HERE ========================
 *
 * `move()`. Every quantity in this module changes through that one private
 * method: receipts, issues, returns, stocktake adjustments, transfers,
 * revaluations and reversals all call it, and nothing else writes a
 * `stock_movement` or touches `stock_item_location`. That is not tidiness. The
 * rolling average cost, the negative-stock refusal, the archived-item refusal and
 * the cache that every screen reads are each stated ONCE inside it, which is the
 * only arrangement in which they cannot disagree with each other.
 *
 * The arithmetic it carries, in order, because the order is the whole of it:
 *
 *   1. The item and the location are resolved and checked (archived, inactive).
 *   2. The unit cost is decided by the item's VALUATION METHOD, unless the
 *      caller supplied one. A receipt supplies one; an issue almost never does.
 *   3. For an outward movement, the balance is checked and refused if it would
 *      go negative, unless the item is declared as one that may.
 *   4. The movement row is written.
 *   5. The cache is updated: quantity, value, and the ROLLING AVERAGE recomputed
 *      from the quantity and value now on hand. An issue does not change the
 *      average, which is the point of the method: issuing stock cannot make the
 *      rest of it worth more or less.
 *
 * ========================== WHAT IT REFUSES, AND WHY ========================
 *
 *   * AN ISSUE THAT WOULD TAKE A LOCATION NEGATIVE, unless the item allows it.
 *     Stock that goes negative silently is a store nobody can trust, and the
 *     first person to notice is an auditor.
 *   * A MOVEMENT ON AN ARCHIVED ITEM. Archiving hides it from the pickers (F249)
 *     and keeps every movement it already has, which is the whole point.
 *   * A SECOND POSTING OF ONE BATCH, by state here and by a unique index on the
 *     journal link in the database.
 *   * A STOCKTAKE COUNT WITH NOBODY'S NAME ON IT (N61 asks for a fixed audit
 *     trail of adjustments, and an adjustment nobody signed is not one).
 *   * A FUEL IMPORT WITH AN UNRECOGNISED PLANT REFERENCE STILL IN IT (F267). The
 *     row is kept, listed and refused, and a person maps it, corrects it or
 *     excludes it. Nothing is guessed and nothing is dropped.
 *   * DELETING ANYTHING. A posted movement is reversed; an item is archived.
 * ===========================================================================*/

const ITEMS_CAP = 500;
const num = (v: any) => (v == null ? 0 : Number(v));
const round3 = (v: any) => Math.round((Number(v) || 0) * 1000) / 1000;
const round4 = (v: any) => Math.round((Number(v) || 0) * 10000) / 10000;

/** One movement, as `move()` takes it. */
type Move = {
  itemId: string;
  locationId: string;
  /* `opening` is the cutover one: the balance a council brings across, which
     has to be a movement so that the on-hand cache stays rebuildable from its
     own ledger. See migration 0306. It behaves exactly like a receipt here. */
  kind: 'opening' | 'receipt' | 'issue' | 'return' | 'adjustment' | 'transfer_out' | 'transfer_in' | 'revalue' | 'write_off';
  /** Signed, in the item's own unit. */
  quantity: number;
  /** Left undefined, the item's valuation method decides it. */
  unitCost?: number | null;
  date?: string;
  source?: string;
  jobId?: string | null;
  accountId?: string | null;
  costCentreId?: string | null;
  takenBy?: string | null;
  employeeId?: string | null;
  plantId?: string | null;
  issueId?: string | null;
  receiptId?: string | null;
  stocktakeId?: string | null;
  transferId?: string | null;
  fuelImportId?: string | null;
  poLineId?: string | null;
  apInvoiceId?: string | null;
  journalId?: string | null;
  reversesMovementId?: string | null;
  note?: string | null;
  /** A revaluation changes the VALUE and not the quantity. */
  valueOverride?: number | null;
};

@Injectable()
export class InventoryService {
  private readonly log = new Logger('InventoryService');

  constructor(
    private readonly tenant: TenantService,
    private readonly finance: FinanceService,
  ) {}

  /* =========================================================================
   * 1. THE ONE MOVEMENT MECHANISM
   * ===================================================================== */

  /**
   * Write one movement and bring the item-at-location cache with it.
   *
   * Takes the client it is given, so it runs inside its caller's transaction and
   * a movement and the journal that explains it commit together or not at all.
   */
  private async move(c: PoolClient, user: string | null, m: Move) {
    const [item] = (await c.query<any>(
      `SELECT i.id, i.item_number, i.name, i.is_active, i.archived_at, i.valuation_method, i.fixed_cost,
              i.allow_negative, i.expense_account_id, i.cost_centre_id,
              cat.expense_account_id AS category_account_id
         FROM property.stock_item i
         LEFT JOIN property.stock_category cat ON cat.id = i.category_id
        WHERE i.id = $1`, [m.itemId])).rows;
    if (!item) throw new NotFoundException('That stock item is not there.');
    if (item.archived_at) {
      throw new BadRequestException(
        `${item.item_number} ${item.name} is archived, so nothing can be moved against it. Everything it has `
        + 'already done is kept and still reported, which is what archiving is for. Bring it back if the store '
        + 'is carrying it again.');
    }
    if (item.is_active === false) {
      throw new BadRequestException(`${item.item_number} ${item.name} is marked inactive.`);
    }
    const [loc] = (await c.query<any>(
      `SELECT id, code, name, is_active FROM property.stock_location WHERE id=$1`, [m.locationId])).rows;
    if (!loc) throw new NotFoundException('That stock location is not there.');
    if (loc.is_active === false) throw new BadRequestException(`${loc.code} ${loc.name} is not an active location.`);

    /* The balance BEFORE, which the average is carried forward from. Locked for
       the transaction, because two storemen issuing the same item at the same
       moment would otherwise each compute an average from the same stale row. */
    const [bal] = (await c.query<any>(
      `SELECT id, on_hand, value_on_hand, average_cost, last_cost
         FROM property.stock_item_location WHERE stock_item_id=$1 AND location_id=$2 FOR UPDATE`,
      [m.itemId, m.locationId])).rows;
    const onHand = num(bal?.on_hand);
    const valueOnHand = round2(bal?.value_on_hand);
    const avg = num(bal?.average_cost);

    /* ---- THE UNIT COST ----------------------------------------------------
       A receipt supplies one. Everything else takes the item's valuation
       method, which is the one place the method is read. */
    let unitCost = m.unitCost == null ? null : round4(m.unitCost);
    if (unitCost == null) {
      if (item.valuation_method === 'fixed') unitCost = round4(item.fixed_cost);
      else if (item.valuation_method === 'last') unitCost = round4(bal?.last_cost ?? avg);
      else unitCost = round4(avg);
    }
    const qty = m.kind === 'revalue' ? round3(m.quantity || 0) : round3(m.quantity);
    if (m.kind !== 'revalue' && !(Math.abs(qty) > 0)) {
      throw new BadRequestException('A movement of nothing is not a movement. A value correction with no quantity is a revaluation.');
    }
    const value = m.valueOverride != null ? round2(m.valueOverride) : round2(qty * num(unitCost));

    /* ---- THE NEGATIVE-STOCK REFUSAL --------------------------------------
       Checked for anything that takes stock OUT, and bypassed only where the
       item declares it. See the note on `allow_negative` in migration 0303: a
       bulk tank is dipped rather than counted, so a litre of apparent overdraw
       is the ordinary state of one. A box of bolts going negative is a mistake
       somebody has to find, and finding it later is the expensive way. */
    if (qty < 0 && !item.allow_negative) {
      const after = round3(onHand + qty);
      if (after < -0.0001) {
        throw new BadRequestException(
          `${loc.code} holds ${onHand} of ${item.item_number} ${item.name} and this would take it to ${after}. `
          + 'Stock that goes negative is a store nobody can trust, so it is refused here rather than found at the '
          + 'next stocktake. Count what is there and adjust it, or issue from the location that has it.');
      }
    }

    const r = await c.query<any>(
      `INSERT INTO property.stock_movement
         (stock_item_id, location_id, movement_date, kind, quantity, unit_cost, value,
          job_id, account_id, cost_centre_id, taken_by, employee_id, plant_id, source,
          issue_id, receipt_id, stocktake_id, transfer_id, fuel_import_id, ap_invoice_id, po_line_id,
          gl_journal_id, reverses_movement_id, note, created_by)
       VALUES ($1,$2,COALESCE($3::date, current_date),$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
       RETURNING id`,
      [m.itemId, m.locationId, m.date || null, m.kind, qty, num(unitCost), value,
        m.jobId || null, m.accountId || null, m.costCentreId || null, m.takenBy || null,
        m.employeeId || null, m.plantId || null, m.source || 'manual',
        m.issueId || null, m.receiptId || null, m.stocktakeId || null, m.transferId || null,
        m.fuelImportId || null, m.apInvoiceId || null, m.poLineId || null,
        m.journalId || null, m.reversesMovementId || null, m.note || null, user]);

    /* ---- AND THE CACHE ----------------------------------------------------
       The rolling average is recomputed from the quantity and value NOW on
       hand, which is what makes it rolling. Two things are deliberate:

       · AN OUTWARD MOVEMENT DOES NOT CHANGE THE AVERAGE. Issuing stock cannot
         make the rest of it worth more or less, and an implementation that
         divided the remaining value by the remaining quantity after every issue
         would drift by a cent a time and end the year somewhere else.
       · A LOCATION THAT GOES TO ZERO KEEPS ITS AVERAGE rather than resetting to
         nothing, because the next issue of an item with no stock (which is legal
         on a bulk tank) has to be valued at something explainable. */
    const newQty = round3(onHand + qty);
    const newValue = round2(valueOnHand + value);
    const isInward = qty > 0;
    const newAvg = isInward && newQty > 0 ? round4(newValue / newQty) : (newQty === 0 ? avg : (avg || round4(unitCost)));
    if (bal) {
      await c.query(
        `UPDATE property.stock_item_location
            SET on_hand=$2, value_on_hand=$3, average_cost=$4,
                last_cost = CASE WHEN $5 THEN $6 ELSE last_cost END,
                last_movement_at = now()
          WHERE id=$1`,
        [bal.id, newQty, newValue, newAvg, isInward && m.unitCost != null, num(unitCost)]);
    } else {
      await c.query(
        `INSERT INTO property.stock_item_location
           (stock_item_id, location_id, on_hand, value_on_hand, average_cost, last_cost, last_movement_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,now(),$7)`,
        [m.itemId, m.locationId, newQty, newValue, newAvg, isInward && m.unitCost != null ? num(unitCost) : null, user]);
    }
    return { id: r.rows[0].id as string, quantity: qty, unitCost: num(unitCost), value, onHandAfter: newQty, averageCostAfter: newAvg };
  }

  /** Where an issue's cost is debited: the line, the item, the category, the job. */
  private async expenseAccountFor(c: PoolClient, opts: { lineAccountId?: string | null; itemId: string; jobId?: string | null }) {
    if (opts.lineAccountId) return opts.lineAccountId;
    const [row] = (await c.query<any>(
      `SELECT i.expense_account_id AS item_account, cat.expense_account_id AS category_account,
              j.account_id AS job_account
         FROM property.stock_item i
         LEFT JOIN property.stock_category cat ON cat.id = i.category_id
         LEFT JOIN property.job j ON j.id = $2
        WHERE i.id = $1`, [opts.itemId, opts.jobId || null])).rows;
    /* THE JOB WINS, where there is one. A works job carries the account its
       costs belong in, and an item-level override that beat it would mean the
       same bag of cold mix landed in a different account depending on which
       store it came out of. The item and the category are the fallbacks for an
       issue to nothing in particular. */
    return row?.job_account || row?.item_account || row?.category_account || null;
  }

  private async settings(c: PoolClient) {
    const [s] = (await c.query<any>(
      `SELECT inventory_account_id, write_off_account_id, accrual_account_id,
              held_issue_days, variance_warn_percent FROM property.stock_settings WHERE id=1`)).rows;
    return s || {};
  }

  /* =========================================================================
   * 2. UNITS, CATEGORIES AND LOCATIONS
   * ===================================================================== */

  listUnits(council: string) {
    return this.tenant.query<any>(council,
      `SELECT u.id, u.code, u.name, u.decimals, u.is_active AS "isActive", u.sort_order AS "sortOrder",
              (SELECT count(*)::int FROM property.stock_item i WHERE i.unit_id = u.id) AS items
         FROM property.stock_unit u ORDER BY u.is_active DESC, u.sort_order, u.code`);
  }

  async saveUnit(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim();
    const name = String(dto?.name || '').trim();
    if (!code) throw new BadRequestException('A unit needs a code, which is what appears beside every quantity.');
    if (!name) throw new BadRequestException('A unit needs a name.');
    const decimals = Math.max(0, Math.min(4, Number(dto?.decimals ?? 2)));
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.stock_unit SET code=$2, name=$3, decimals=$4, is_active=$5, sort_order=$6 WHERE id=$1`,
          [dto.id, code, name, decimals, dto.isActive !== false, Number(dto.sortOrder ?? 100)]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.stock_unit (code, name, decimals, is_active, sort_order, created_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [code, name, decimals, dto.isActive !== false, Number(dto.sortOrder ?? 100), user]);
      return { id: r.rows[0].id };
    });
  }

  listCategories(council: string) {
    return this.tenant.query<any>(council,
      `SELECT c.id, c.code, c.name, c.description, c.is_active AS "isActive", c.sort_order AS "sortOrder",
              c.expense_account_id AS "expenseAccountId", ga.code AS "expenseAccountCode",
              c.default_element_code_id AS "defaultElementCodeId", jc.code AS "elementCode",
              (SELECT count(*)::int FROM property.stock_item i WHERE i.category_id = c.id AND i.archived_at IS NULL) AS items
         FROM property.stock_category c
         LEFT JOIN property.gl_account ga ON ga.id = c.expense_account_id
         LEFT JOIN property.job_code jc ON jc.id = c.default_element_code_id
        ORDER BY c.is_active DESC, c.sort_order, c.code`);
  }

  async saveCategory(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim();
    const name = String(dto?.name || '').trim();
    if (!code) throw new BadRequestException('A category needs a code, which is the prefix a council groups its stock numbers by.');
    if (!name) throw new BadRequestException('A category needs a name.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.stock_category
              SET code=$2, name=$3, description=$4, expense_account_id=$5, default_element_code_id=$6,
                  is_active=$7, sort_order=$8
            WHERE id=$1`,
          [dto.id, code, name, dto.description || null, dto.expenseAccountId || null,
            dto.defaultElementCodeId || null, dto.isActive !== false, Number(dto.sortOrder ?? 100)]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.stock_category
           (code, name, description, expense_account_id, default_element_code_id, is_active, sort_order, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [code, name, dto.description || null, dto.expenseAccountId || null, dto.defaultElementCodeId || null,
          dto.isActive !== false, Number(dto.sortOrder ?? 100), user]);
      return { id: r.rows[0].id };
    });
  }

  listLocations(council: string) {
    return this.tenant.query<any>(council,
      `SELECT l.id, l.code, l.name, l.kind, l.address, l.is_active AS "isActive", l.sort_order AS "sortOrder",
              l.cost_centre_id AS "costCentreId", cc.code AS "costCentreCode",
              l.plant_id AS "plantId", p.plant_number AS "plantNumber", p.name AS "plantName",
              (SELECT count(*)::int FROM property.stock_item_location il
                WHERE il.location_id = l.id AND il.on_hand <> 0) AS "itemsHeld",
              COALESCE((SELECT sum(il.value_on_hand) FROM property.stock_item_location il
                         WHERE il.location_id = l.id), 0) AS "valueHeld"
         FROM property.stock_location l
         LEFT JOIN property.gl_cost_centre cc ON cc.id = l.cost_centre_id
         LEFT JOIN property.plant p ON p.id = l.plant_id
        ORDER BY l.is_active DESC, l.sort_order, l.code`);
  }

  async saveLocation(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim();
    const name = String(dto?.name || '').trim();
    if (!code) throw new BadRequestException('A location needs a code.');
    if (!name) throw new BadRequestException('A location needs a name.');
    const kind = ['store', 'tank', 'mobile'].includes(dto?.kind) ? dto.kind : 'store';
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        /* A LOCATION THAT STILL HOLDS STOCK CANNOT BE SWITCHED OFF. The stock
           does not stop existing because the screen stopped offering the place
           it is in, and the first person to find out is whoever goes looking
           for it. */
        if (dto.isActive === false) {
          const [{ n }] = (await c.query<any>(
            `SELECT count(*)::int AS n FROM property.stock_item_location WHERE location_id=$1 AND on_hand <> 0`, [dto.id])).rows;
          if (num(n) > 0) {
            throw new BadRequestException(
              `${code} still holds ${n} item(s) with stock in them. Transfer the stock somewhere else first: a `
              + 'location that is switched off while it holds stock makes that stock unreachable without making it '
              + 'disappear from the valuation.');
          }
        }
        await c.query(
          `UPDATE property.stock_location
              SET code=$2, name=$3, kind=$4, address=$5, cost_centre_id=$6, plant_id=$7, is_active=$8, sort_order=$9
            WHERE id=$1`,
          [dto.id, code, name, kind, dto.address || null, dto.costCentreId || null, dto.plantId || null,
            dto.isActive !== false, Number(dto.sortOrder ?? 100)]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.stock_location
           (code, name, kind, address, cost_centre_id, plant_id, is_active, sort_order, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [code, name, kind, dto.address || null, dto.costCentreId || null, dto.plantId || null,
          dto.isActive !== false, Number(dto.sortOrder ?? 100), user]);
      return { id: r.rows[0].id };
    });
  }

  /* =========================================================================
   * 3. STOCK ITEMS (F249, F252, F253, F254)
   * ===================================================================== */

  async listItems(council: string, opts: {
    q?: string; categoryId?: string; locationId?: string; includeArchived?: boolean;
    lowOnly?: boolean; belowSafeOnly?: boolean;
  } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (!opts.includeArchived) where.push(`i.archived_at IS NULL`);
    if (opts.categoryId) { params.push(opts.categoryId); where.push(`i.category_id = $${params.length}`); }
    if (opts.q) {
      params.push(`%${opts.q}%`);
      where.push(`(i.item_number ILIKE $${params.length} OR i.name ILIKE $${params.length}
                   OR COALESCE(i.code,'') ILIKE $${params.length} OR COALESCE(i.supplier_code,'') ILIKE $${params.length})`);
    }
    if (opts.locationId) {
      params.push(opts.locationId);
      where.push(`EXISTS (SELECT 1 FROM property.stock_item_location il
                           WHERE il.stock_item_id = i.id AND il.location_id = $${params.length})`);
    }
    const rows = await this.tenant.query<any>(council,
      `SELECT i.id, i.item_number AS "itemNumber", i.code, i.name, i.description,
              i.category_id AS "categoryId", cat.code AS "categoryCode", cat.name AS "categoryName",
              i.unit_id AS "unitId", u.code AS "unitCode", u.decimals,
              i.valuation_method AS "valuationMethod", i.fixed_cost AS "fixedCost",
              i.min_level AS "minLevel", i.safe_level AS "safeLevel", i.reorder_quantity AS "reorderQuantity",
              i.allow_negative AS "allowNegative", i.is_active AS "isActive", i.archived_at AS "archivedAt",
              cr.name AS "supplier", i.supplier_code AS "supplierCode",
              ga.code AS "expenseAccountCode",
              COALESCE((SELECT sum(il.on_hand) FROM property.stock_item_location il WHERE il.stock_item_id = i.id), 0) AS "onHand",
              COALESCE((SELECT sum(il.value_on_hand) FROM property.stock_item_location il WHERE il.stock_item_id = i.id), 0) AS "valueOnHand",
              (SELECT il.average_cost FROM property.stock_item_location il
                WHERE il.stock_item_id = i.id ORDER BY il.on_hand DESC NULLS LAST LIMIT 1) AS "averageCost",
              (SELECT count(*)::int FROM property.stock_item_location il
                WHERE il.stock_item_id = i.id AND il.on_hand <> 0) AS locations
         FROM property.stock_item i
         LEFT JOIN property.stock_category cat ON cat.id = i.category_id
         JOIN property.stock_unit u ON u.id = i.unit_id
         LEFT JOIN property.ap_creditor cr ON cr.id = i.creditor_id
         LEFT JOIN property.gl_account ga ON ga.id = i.expense_account_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY i.item_number
        LIMIT ${ITEMS_CAP}`, params);
    /* The two level flags, computed once here so the register, the dashboard and
       the reorder report cannot disagree about what "low" means. */
    const marked = rows.map((r) => ({
      ...r,
      belowMinimum: r.minLevel != null && num(r.onHand) < num(r.minLevel),
      belowSafe: r.safeLevel != null && num(r.onHand) < num(r.safeLevel),
    }));
    if (opts.lowOnly) return marked.filter((r) => r.belowMinimum);
    if (opts.belowSafeOnly) return marked.filter((r) => r.belowSafe && !r.belowMinimum);
    return marked;
  }

  async itemsCount(council: string, opts: { categoryId?: string; includeArchived?: boolean } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (!opts.includeArchived) where.push(`archived_at IS NULL`);
    if (opts.categoryId) { params.push(opts.categoryId); where.push(`category_id = $${params.length}`); }
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS total,
              COALESCE(sum(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END),0)::int AS archived
         FROM property.stock_item ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`, params);
    const [v] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(value_on_hand),0) AS "totalValue", COALESCE(sum(on_hand),0) AS "totalUnits"
         FROM property.stock_item_location`);
    return { ...r, totalValue: round2(v?.totalValue), totalUnits: round3(v?.totalUnits), cap: ITEMS_CAP };
  }

  async getItem(council: string, id: string) {
    const [i] = await this.tenant.query<any>(council,
      `SELECT i.id, i.item_number AS "itemNumber", i.code, i.name, i.description,
              i.category_id AS "categoryId", cat.code AS "categoryCode", cat.name AS "categoryName",
              i.unit_id AS "unitId", u.code AS "unitCode", u.name AS "unitName", u.decimals,
              i.valuation_method AS "valuationMethod", i.fixed_cost AS "fixedCost",
              i.min_level AS "minLevel", i.safe_level AS "safeLevel", i.reorder_quantity AS "reorderQuantity",
              i.creditor_id AS "creditorId", cr.name AS "supplier", i.supplier_code AS "supplierCode",
              i.expense_account_id AS "expenseAccountId", ga.code AS "expenseAccountCode", ga.name AS "expenseAccountName",
              i.cost_centre_id AS "costCentreId", cc.code AS "costCentreCode",
              i.allow_negative AS "allowNegative", i.is_active AS "isActive",
              i.archived_at AS "archivedAt", i.notes
         FROM property.stock_item i
         LEFT JOIN property.stock_category cat ON cat.id = i.category_id
         JOIN property.stock_unit u ON u.id = i.unit_id
         LEFT JOIN property.ap_creditor cr ON cr.id = i.creditor_id
         LEFT JOIN property.gl_account ga ON ga.id = i.expense_account_id
         LEFT JOIN property.gl_cost_centre cc ON cc.id = i.cost_centre_id
        WHERE i.id=$1`, [id]);
    if (!i) throw new NotFoundException('That stock item is not there.');
    const balances = await this.tenant.query<any>(council,
      `SELECT il.id, il.location_id AS "locationId", l.code AS "locationCode", l.name AS "locationName", l.kind,
              il.bin, il.min_level AS "minLevel", il.safe_level AS "safeLevel",
              il.on_hand AS "onHand", il.value_on_hand AS "valueOnHand", il.average_cost AS "averageCost",
              il.last_cost AS "lastCost", il.last_movement_at AS "lastMovementAt", il.last_counted_at AS "lastCountedAt"
         FROM property.stock_item_location il
         JOIN property.stock_location l ON l.id = il.location_id
        WHERE il.stock_item_id=$1 ORDER BY l.sort_order, l.code`, [id]);
    const movements = await this.tenant.query<any>(council,
      `SELECT m.id, m.movement_date AS "movementDate", m.kind, m.quantity, m.unit_cost AS "unitCost", m.value,
              m.source, m.taken_by AS "takenBy", m.note,
              l.code AS "locationCode", j.job_number AS "jobNumber", j.name AS "jobName",
              ga.code AS "accountCode", gj.journal_number AS "journalNumber",
              p.plant_number AS "plantNumber"
         FROM property.stock_movement m
         JOIN property.stock_location l ON l.id = m.location_id
         LEFT JOIN property.job j ON j.id = m.job_id
         LEFT JOIN property.gl_account ga ON ga.id = m.account_id
         LEFT JOIN property.gl_journal gj ON gj.id = m.gl_journal_id
         LEFT JOIN property.plant p ON p.id = m.plant_id
        WHERE m.stock_item_id=$1 ORDER BY m.movement_date DESC, m.created_at DESC LIMIT 100`, [id]);
    const conversions = await this.tenant.query<any>(council,
      `SELECT cv.id, cv.from_unit_id AS "fromUnitId", fu.code AS "fromUnitCode", fu.name AS "fromUnitName",
              cv.factor, cv.note
         FROM property.stock_unit_conversion cv
         JOIN property.stock_unit fu ON fu.id = cv.from_unit_id
        WHERE cv.stock_item_id=$1 ORDER BY fu.code`, [id]);
    const onHand = round3(balances.reduce((t, b) => t + num(b.onHand), 0));
    const valueOnHand = round2(balances.reduce((t, b) => t + num(b.valueOnHand), 0));
    return {
      ...i, balances, movements, conversions, onHand, valueOnHand,
      belowMinimum: i.minLevel != null && onHand < num(i.minLevel),
      belowSafe: i.safeLevel != null && onHand < num(i.safeLevel),
    };
  }

  async saveItem(council: string, user: string | null, dto: any) {
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('A stock item needs a name, which is what a storeman looks for it by.');
    if (!dto?.unitId) throw new BadRequestException('A stock item needs a unit. Without one a quantity means nothing.');
    const method = ['rolling', 'last', 'fixed'].includes(dto?.valuationMethod) ? dto.valuationMethod : 'rolling';
    if (method === 'fixed' && dto?.fixedCost == null) {
      throw new BadRequestException(
        'A fixed-cost item needs its cost. Without one the store is carrying stock worth nothing on the balance sheet.');
    }
    const minLevel = dto?.minLevel == null || dto.minLevel === '' ? null : num(dto.minLevel);
    const safeLevel = dto?.safeLevel == null || dto.safeLevel === '' ? null : num(dto.safeLevel);
    if (minLevel != null && safeLevel != null && safeLevel < minLevel) {
      throw new BadRequestException(
        'The safe level is the HIGHER of the two marks: it is the one that says "order some before it runs low", '
        + 'and the minimum is the one that says "it has run low". A safe level below the minimum would warn in the '
        + 'wrong order.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.stock_item
              SET code=$2, name=$3, description=$4, category_id=$5, unit_id=$6, valuation_method=$7,
                  fixed_cost=$8, min_level=$9, safe_level=$10, reorder_quantity=$11, creditor_id=$12,
                  supplier_code=$13, expense_account_id=$14, cost_centre_id=$15, allow_negative=$16,
                  is_active=$17, notes=$18, updated_by=$19
            WHERE id=$1`,
          [dto.id, dto.code || null, name, dto.description || null, dto.categoryId || null, dto.unitId,
            method, method === 'fixed' ? round4(dto.fixedCost) : null, minLevel, safeLevel,
            dto.reorderQuantity == null || dto.reorderQuantity === '' ? null : num(dto.reorderQuantity),
            dto.creditorId || null, dto.supplierCode || null, dto.expenseAccountId || null,
            dto.costCentreId || null, dto.allowNegative === true, dto.isActive !== false,
            dto.notes || null, user]);
        return { id: dto.id };
      }
      const number = (await c.query<any>(`SELECT meta.next_sequence_value('STOCK_ITEM_NUMBER') AS v`)).rows[0].v;
      const r = await c.query<any>(
        `INSERT INTO property.stock_item
           (item_number, code, name, description, category_id, unit_id, valuation_method, fixed_cost,
            min_level, safe_level, reorder_quantity, creditor_id, supplier_code, expense_account_id,
            cost_centre_id, allow_negative, is_active, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$19)
         RETURNING id`,
        [number, dto.code || null, name, dto.description || null, dto.categoryId || null, dto.unitId,
          method, method === 'fixed' ? round4(dto.fixedCost) : null, minLevel, safeLevel,
          dto.reorderQuantity == null || dto.reorderQuantity === '' ? null : num(dto.reorderQuantity),
          dto.creditorId || null, dto.supplierCode || null, dto.expenseAccountId || null,
          dto.costCentreId || null, dto.allowNegative === true, dto.isActive !== false, dto.notes || null, user]);
      return { id: r.rows[0].id, itemNumber: number };
    });
  }

  /**
   * Copy an item (F253): the attributes, the conversions, and the bins it is
   * kept in. No quantities and no movements, for the reason a copied job takes
   * no costs: a new item that arrived with somebody else's stock on hand is a
   * figure nobody can explain.
   */
  async copyItem(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [src] = (await c.query<any>(`SELECT * FROM property.stock_item WHERE id=$1`, [id])).rows;
      if (!src) throw new NotFoundException('That stock item is not there.');
      const number = (await c.query<any>(`SELECT meta.next_sequence_value('STOCK_ITEM_NUMBER') AS v`)).rows[0].v;
      const r = await c.query<any>(
        `INSERT INTO property.stock_item
           (item_number, code, name, description, category_id, unit_id, valuation_method, fixed_cost,
            min_level, safe_level, reorder_quantity, creditor_id, supplier_code, expense_account_id,
            cost_centre_id, allow_negative, is_active, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,true,$17,$18,$18)
         RETURNING id`,
        [number, dto?.code || null, String(dto?.name || `${src.name} (copy)`).trim(), src.description,
          src.category_id, src.unit_id, src.valuation_method, src.fixed_cost, src.min_level, src.safe_level,
          src.reorder_quantity, src.creditor_id, src.supplier_code, src.expense_account_id,
          src.cost_centre_id, src.allow_negative, src.notes, user]);
      const newId = r.rows[0].id as string;
      await c.query(
        `INSERT INTO property.stock_unit_conversion (stock_item_id, from_unit_id, factor, note, created_by)
         SELECT $1, from_unit_id, factor, note, $2 FROM property.stock_unit_conversion WHERE stock_item_id=$3`,
        [newId, user, id]);
      /* The BINS are copied and the quantities are not, which is the point of
         copying an item at all: the new bolt goes in the same drawer as the old
         one and the drawer is empty until somebody receives into it. */
      await c.query(
        `INSERT INTO property.stock_item_location (stock_item_id, location_id, bin, min_level, safe_level, created_by)
         SELECT $1, location_id, bin, min_level, safe_level, $2
           FROM property.stock_item_location WHERE stock_item_id=$3`,
        [newId, user, id]);
      return { id: newId, itemNumber: number, copiedFrom: id };
    });
  }

  /** Archive an item (F249). Nothing is deleted and nothing historical moves. */
  async archiveItem(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [i] = (await c.query<any>(
        `SELECT i.id, i.item_number, i.archived_at,
                COALESCE((SELECT sum(il.on_hand) FROM property.stock_item_location il WHERE il.stock_item_id=i.id),0) AS on_hand
           FROM property.stock_item i WHERE i.id=$1`, [id])).rows;
      if (!i) throw new NotFoundException('That stock item is not there.');
      if (dto?.restore === true) {
        await c.query(`UPDATE property.stock_item SET archived_at=NULL, archived_by=NULL, is_active=true, updated_by=$2 WHERE id=$1`, [id, user]);
        return { id, archived: false };
      }
      if (i.archived_at) throw new BadRequestException(`${i.item_number} is already archived.`);
      if (Math.abs(num(i.on_hand)) > 0.0001) {
        throw new BadRequestException(
          `${i.item_number} still has ${num(i.on_hand)} on hand. Issue it, transfer it or write it off first: an `
          + 'archived item that still carries stock leaves a value on the balance sheet with nothing on screen '
          + 'pointing at it.');
      }
      await c.query(
        `UPDATE property.stock_item SET archived_at=now(), archived_by=$2, is_active=false, updated_by=$2 WHERE id=$1`,
        [id, user]);
      return { id, archived: true };
    });
  }

  /** The alternative-unit conversions a stocktake can be counted in (F262). */
  async saveConversion(council: string, user: string | null, dto: any) {
    if (!dto?.stockItemId || !dto?.fromUnitId) throw new BadRequestException('A conversion is for one item and one unit.');
    const factor = num(dto?.factor);
    if (!(factor > 0)) {
      throw new BadRequestException(
        'How many of the item\'s own unit does one of these make? A factor of nothing would turn every count into zero.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [item] = (await c.query<any>(`SELECT unit_id FROM property.stock_item WHERE id=$1`, [dto.stockItemId])).rows;
      if (!item) throw new NotFoundException('That stock item is not there.');
      if (item.unit_id === dto.fromUnitId) {
        throw new BadRequestException('That is the item\'s own unit, so there is nothing to convert.');
      }
      const r = await c.query<any>(
        `INSERT INTO property.stock_unit_conversion (stock_item_id, from_unit_id, factor, note, created_by)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (stock_item_id, from_unit_id) DO UPDATE SET factor=EXCLUDED.factor, note=EXCLUDED.note
         RETURNING id`,
        [dto.stockItemId, dto.fromUnitId, round4(factor), dto.note || null, user]);
      return { id: r.rows[0].id };
    });
  }

  /** The bin and the per-location levels. */
  async saveItemLocation(council: string, user: string | null, dto: any) {
    if (!dto?.stockItemId || !dto?.locationId) throw new BadRequestException('Which item, and which location?');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query<any>(
        `INSERT INTO property.stock_item_location (stock_item_id, location_id, bin, min_level, safe_level, created_by)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (stock_item_id, location_id) DO UPDATE
            SET bin = EXCLUDED.bin, min_level = EXCLUDED.min_level, safe_level = EXCLUDED.safe_level
         RETURNING id`,
        [dto.stockItemId, dto.locationId, dto.bin || null,
          dto.minLevel == null || dto.minLevel === '' ? null : num(dto.minLevel),
          dto.safeLevel == null || dto.safeLevel === '' ? null : num(dto.safeLevel), user]);
      return { id: r.rows[0].id };
    });
  }

  /* =========================================================================
   * 4. RECEIPTS
   * ===================================================================== */

  listReceipts(council: string, opts: { state?: string; locationId?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.state) { params.push(opts.state); where.push(`r.state = $${params.length}`); }
    if (opts.locationId) { params.push(opts.locationId); where.push(`r.location_id = $${params.length}`); }
    return this.tenant.query<any>(council,
      `SELECT r.id, r.receipt_number AS "receiptNumber", r.receipt_date AS "receiptDate", r.state,
              r.line_count AS "lineCount", r.total_value AS "totalValue", r.docket_ref AS "docketRef",
              l.code AS "locationCode", l.name AS "locationName", cr.name AS supplier,
              po.po_number AS "poNumber", gj.journal_number AS "journalNumber", r.posted_at AS "postedAt"
         FROM property.stock_receipt r
         JOIN property.stock_location l ON l.id = r.location_id
         LEFT JOIN property.ap_creditor cr ON cr.id = r.creditor_id
         LEFT JOIN property.purchase_order po ON po.id = r.po_id
         LEFT JOIN property.gl_journal gj ON gj.id = r.gl_journal_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY r.receipt_date DESC, r.created_at DESC LIMIT 200`, params);
  }

  async getReceipt(council: string, id: string) {
    const [r] = await this.tenant.query<any>(council,
      `SELECT r.id, r.receipt_number AS "receiptNumber", r.receipt_date AS "receiptDate", r.state,
              r.location_id AS "locationId", l.code AS "locationCode", l.name AS "locationName",
              r.creditor_id AS "creditorId", cr.name AS supplier, r.po_id AS "poId", po.po_number AS "poNumber",
              r.docket_ref AS "docketRef", r.line_count AS "lineCount", r.total_value AS "totalValue",
              gj.journal_number AS "journalNumber", r.posted_at AS "postedAt", r.note
         FROM property.stock_receipt r
         JOIN property.stock_location l ON l.id = r.location_id
         LEFT JOIN property.ap_creditor cr ON cr.id = r.creditor_id
         LEFT JOIN property.purchase_order po ON po.id = r.po_id
         LEFT JOIN property.gl_journal gj ON gj.id = r.gl_journal_id
        WHERE r.id=$1`, [id]);
    if (!r) throw new NotFoundException('That receipt is not there.');
    const lines = await this.tenant.query<any>(council,
      `SELECT rl.id, rl.line_no AS "lineNo", rl.stock_item_id AS "stockItemId",
              i.item_number AS "itemNumber", i.name AS "itemName", u.code AS "unitCode",
              rl.quantity, rl.unit_cost AS "unitCost", (rl.quantity * rl.unit_cost) AS value,
              rl.invoiced_unit_cost AS "invoicedUnitCost", rl.invoiced_at AS "invoicedAt",
              rl.po_line_id AS "poLineId", rl.note
         FROM property.stock_receipt_line rl
         JOIN property.stock_item i ON i.id = rl.stock_item_id
         JOIN property.stock_unit u ON u.id = i.unit_id
        WHERE rl.receipt_id=$1 ORDER BY rl.line_no`, [id]);
    return { ...r, lines };
  }

  async saveReceipt(council: string, user: string | null, dto: any) {
    if (!dto?.locationId) throw new BadRequestException('Which location is the stock arriving at?');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const [cur] = (await c.query<any>(`SELECT state FROM property.stock_receipt WHERE id=$1`, [dto.id])).rows;
        if (!cur) throw new NotFoundException('That receipt is not there.');
        if (cur.state !== 'open') throw new BadRequestException('A posted receipt is the record of stock that arrived and is not edited.');
        await c.query(
          `UPDATE property.stock_receipt
              SET location_id=$2, receipt_date=$3, creditor_id=$4, po_id=$5, docket_ref=$6, note=$7, updated_by=$8
            WHERE id=$1`,
          [dto.id, dto.locationId, dto.receiptDate || null, dto.creditorId || null, dto.poId || null,
            dto.docketRef || null, dto.note || null, user]);
        return { id: dto.id };
      }
      const number = (await c.query<any>(`SELECT meta.next_sequence_value('STOCK_RECEIPT_NUMBER') AS v`)).rows[0].v;
      const r = await c.query<any>(
        `INSERT INTO property.stock_receipt
           (receipt_number, location_id, receipt_date, creditor_id, po_id, docket_ref, note, created_by, updated_by)
         VALUES ($1,$2,COALESCE($3::date, current_date),$4,$5,$6,$7,$8,$8) RETURNING id`,
        [number, dto.locationId, dto.receiptDate || null, dto.creditorId || null, dto.poId || null,
          dto.docketRef || null, dto.note || null, user]);
      return { id: r.rows[0].id, receiptNumber: number };
    });
  }

  /** A receipt line, saved as it is entered, exactly like an issue line. */
  async saveReceiptLine(council: string, user: string | null, dto: any) {
    if (!dto?.receiptId) throw new BadRequestException('Which receipt?');
    if (!dto?.stockItemId) throw new BadRequestException('Which stock item arrived?');
    const quantity = num(dto?.quantity);
    if (!(quantity > 0)) throw new BadRequestException('How many arrived?');
    /* The cost must be SUPPLIED, not merely non-negative. num(undefined) is 0
       and 0 >= 0, so a check written that way accepts a line with no cost on it
       at all and puts the stock on the balance sheet at nothing: a delivery of
       forty tonnes of road base worth zero, which then drags the rolling average
       of everything already there down with it. */
    if (dto?.unitCost == null || dto.unitCost === '') {
      throw new BadRequestException(
        'A receipt needs the cost the stock arrived at, which is what sets the value the store carries it at. '
        + 'Stock genuinely received for nothing is entered as a cost of 0.');
    }
    const unitCost = num(dto.unitCost);
    if (!(unitCost >= 0)) throw new BadRequestException('A cost cannot be negative. Stock the supplier paid the council to take is a credit note, not a receipt.');
    return this.tenant.withUser(council, user, async (c) => {
      const [rec] = (await c.query<any>(`SELECT state FROM property.stock_receipt WHERE id=$1`, [dto.receiptId])).rows;
      if (!rec) throw new NotFoundException('That receipt is not there.');
      if (rec.state !== 'open') throw new BadRequestException('That receipt has been posted.');
      if (dto?.id) {
        await c.query(
          `UPDATE property.stock_receipt_line
              SET stock_item_id=$2, quantity=$3, unit_cost=$4, po_line_id=$5, note=$6 WHERE id=$1`,
          [dto.id, dto.stockItemId, round3(quantity), round4(unitCost), dto.poLineId || null, dto.note || null]);
      } else {
        const [{ seq }] = (await c.query<any>(
          `SELECT COALESCE(max(line_no),0)+1 AS seq FROM property.stock_receipt_line WHERE receipt_id=$1`, [dto.receiptId])).rows;
        await c.query(
          `INSERT INTO property.stock_receipt_line
             (receipt_id, line_no, stock_item_id, quantity, unit_cost, po_line_id, note, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [dto.receiptId, seq, dto.stockItemId, round3(quantity), round4(unitCost), dto.poLineId || null, dto.note || null, user]);
      }
      return this.refreshReceiptTotals(c, dto.receiptId);
    });
  }

  async deleteReceiptLine(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const [l] = (await c.query<any>(
        `SELECT rl.receipt_id, r.state FROM property.stock_receipt_line rl
           JOIN property.stock_receipt r ON r.id = rl.receipt_id WHERE rl.id=$1`, [id])).rows;
      if (!l) throw new NotFoundException('That line is not there.');
      if (l.state !== 'open') throw new BadRequestException('A posted receipt is not edited. Reverse it instead.');
      await c.query(`DELETE FROM property.stock_receipt_line WHERE id=$1`, [id]);
      return this.refreshReceiptTotals(c, l.receipt_id);
    });
  }

  private async refreshReceiptTotals(c: PoolClient, receiptId: string) {
    const [t] = (await c.query<any>(
      `SELECT count(*)::int AS n, COALESCE(sum(quantity * unit_cost),0) AS v
         FROM property.stock_receipt_line WHERE receipt_id=$1`, [receiptId])).rows;
    await c.query(`UPDATE property.stock_receipt SET line_count=$2, total_value=$3 WHERE id=$1`,
      [receiptId, num(t.n), round2(t.v)]);
    return { receiptId, lineCount: num(t.n), totalValue: round2(t.v) };
  }

  /**
   * Post a receipt: a movement per line, and ONE journal.
   *
   * Dr the stores inventory account, Cr wherever the money came from. Where the
   * receipt is against a purchase order the credit goes to the ACCOUNT THE
   * ORDER WAS CODED TO, which is a reclassification rather than a new expense:
   * procurement has already expensed the order, and this moves that value onto
   * the balance sheet where stock belongs until it is issued. Where there is no
   * order it goes to the accrual account, because the goods are here and the
   * invoice is not.
   */
  async postReceipt(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [rec] = (await c.query<any>(
        `SELECT r.*, l.code AS location_code FROM property.stock_receipt r
           JOIN property.stock_location l ON l.id = r.location_id WHERE r.id=$1 FOR UPDATE`, [id])).rows;
      if (!rec) throw new NotFoundException('That receipt is not there.');
      if (rec.state !== 'open') throw new BadRequestException(`That receipt is already ${rec.state}.`);
      const lines = (await c.query<any>(
        `SELECT rl.*, i.item_number, i.name AS item_name,
                pl.account_id AS po_account_id
           FROM property.stock_receipt_line rl
           JOIN property.stock_item i ON i.id = rl.stock_item_id
           LEFT JOIN property.purchase_order_line pl ON pl.id = rl.po_line_id
          WHERE rl.receipt_id=$1 ORDER BY rl.line_no`, [id])).rows;
      if (!lines.length) throw new BadRequestException('There is nothing on this receipt to post.');

      const s = await this.settings(c);
      if (!s.inventory_account_id) {
        throw new BadRequestException(
          'The stores inventory account is not set, so a receipt has nowhere to put the value of the stock. It is '
          + 'set once in Stores and Inventory settings, and it is the account the whole valuation reconciles to.');
      }
      const creditDefault = dto?.creditAccountId || s.accrual_account_id || null;

      /* The credit side is grouped by ACCOUNT, so a receipt of nine lines
         against one order is two journal lines rather than eighteen. */
      const credits = new Map<string, number>();
      let total = 0;
      for (const l of lines) {
        const value = round2(num(l.quantity) * num(l.unit_cost));
        total = round2(total + value);
        const acct = l.po_account_id || creditDefault;
        if (!acct) {
          throw new BadRequestException(
            `Line ${l.line_no} (${l.item_number} ${l.item_name}) is not against a purchase order and the accrual `
            + 'account is not set, so there is nowhere to credit the value from. Set the accrual account in Stores '
            + 'and Inventory settings, or name the account on this posting.');
        }
        credits.set(acct, round2((credits.get(acct) || 0) + value));
      }

      const glLines: any[] = [
        { accountId: s.inventory_account_id, debit: total, credit: 0, narration: `Stock received into ${rec.location_code}` },
        ...[...credits.entries()].map(([accountId, amount]) => ({
          accountId, debit: 0, credit: amount, narration: `Stock receipt ${rec.receipt_number}`,
        })),
      ];
      const journal = await this.finance.postSubledgerJournal(c, user, {
        date: String(rec.receipt_date).slice(0, 10),
        narration: `Stock receipt ${rec.receipt_number} into ${rec.location_code}`,
        source: 'stores',
        lines: glLines,
      });

      for (const l of lines) {
        await this.move(c, user, {
          itemId: l.stock_item_id, locationId: rec.location_id, kind: 'receipt',
          quantity: num(l.quantity), unitCost: num(l.unit_cost), date: String(rec.receipt_date).slice(0, 10),
          source: 'stores', receiptId: id, poLineId: l.po_line_id, journalId: journal.id,
          note: l.note || null,
        });
      }
      await c.query(
        `UPDATE property.stock_receipt
            SET state='posted', gl_journal_id=$2, posted_at=now(), posted_by=$3, total_value=$4, line_count=$5
          WHERE id=$1`,
        [id, journal.id, user, total, lines.length]);
      return { id, journalNumber: journal.journalNumber, lines: lines.length, totalValue: total };
    });
  }

  /* =========================================================================
   * 5. ISSUES (F256 to F259, N58, N59)
   * ===================================================================== */

  listIssues(council: string, opts: { state?: string; locationId?: string; jobId?: string; heldOnly?: boolean } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.state) { params.push(opts.state); where.push(`s.state = $${params.length}`); }
    if (opts.locationId) { params.push(opts.locationId); where.push(`s.location_id = $${params.length}`); }
    if (opts.jobId) { params.push(opts.jobId); where.push(`s.job_id = $${params.length}`); }
    if (opts.heldOnly) where.push(`s.is_held`);
    return this.tenant.query<any>(council,
      `SELECT s.id, s.issue_number AS "issueNumber", s.issue_date AS "issueDate", s.state,
              s.line_count AS "lineCount", s.total_value AS "totalValue", s.taken_by AS "takenBy",
              s.is_held AS "isHeld", s.held_reason AS "heldReason",
              l.code AS "locationCode", l.name AS "locationName",
              j.job_number AS "jobNumber", j.name AS "jobName",
              p.plant_number AS "plantNumber",
              gj.journal_number AS "journalNumber", s.posted_at AS "postedAt"
         FROM property.stock_issue s
         JOIN property.stock_location l ON l.id = s.location_id
         LEFT JOIN property.job j ON j.id = s.job_id
         LEFT JOIN property.plant p ON p.id = s.plant_id
         LEFT JOIN property.gl_journal gj ON gj.id = s.gl_journal_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY s.issue_date DESC, s.created_at DESC LIMIT 300`, params);
  }

  async getIssue(council: string, id: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT s.id, s.issue_number AS "issueNumber", s.issue_date AS "issueDate", s.state,
              s.location_id AS "locationId", l.code AS "locationCode", l.name AS "locationName",
              s.job_id AS "jobId", j.job_number AS "jobNumber", j.name AS "jobName",
              s.taken_by AS "takenBy", s.employee_id AS "employeeId",
              s.plant_id AS "plantId", p.plant_number AS "plantNumber",
              s.line_count AS "lineCount", s.total_value AS "totalValue",
              s.is_held AS "isHeld", s.held_reason AS "heldReason",
              gj.journal_number AS "journalNumber", s.posted_at AS "postedAt", s.note
         FROM property.stock_issue s
         JOIN property.stock_location l ON l.id = s.location_id
         LEFT JOIN property.job j ON j.id = s.job_id
         LEFT JOIN property.plant p ON p.id = s.plant_id
         LEFT JOIN property.gl_journal gj ON gj.id = s.gl_journal_id
        WHERE s.id=$1`, [id]);
    if (!s) throw new NotFoundException('That stock issue is not there.');
    /* THE LINES CARRY WHAT THEY WOULD COST AND WHAT IS ON HAND, because a
       point-of-sale screen that cannot tell a storeman he is about to issue more
       cold mix than the depot holds is a screen that produces a refusal at the
       end of a batch of forty lines. */
    const lines = await this.tenant.query<any>(council,
      `SELECT sl.id, sl.line_no AS "lineNo", sl.stock_item_id AS "stockItemId",
              i.item_number AS "itemNumber", i.name AS "itemName", u.code AS "unitCode", u.decimals,
              sl.quantity, sl.unit_cost AS "unitCost", sl.taken_by AS "takenBy", sl.note,
              sl.job_id AS "jobId", lj.job_number AS "lineJobNumber",
              sl.returns_movement_id AS "returnsMovementId",
              COALESCE(sl.unit_cost, il.average_cost, 0) AS "effectiveUnitCost",
              round(sl.quantity * COALESCE(sl.unit_cost, il.average_cost, 0), 2) AS value,
              COALESCE(il.on_hand, 0) AS "onHand", i.allow_negative AS "allowNegative"
         FROM property.stock_issue_line sl
         JOIN property.stock_item i ON i.id = sl.stock_item_id
         JOIN property.stock_unit u ON u.id = i.unit_id
         LEFT JOIN property.job lj ON lj.id = sl.job_id
         LEFT JOIN property.stock_item_location il
                ON il.stock_item_id = sl.stock_item_id AND il.location_id = $2
        WHERE sl.issue_id=$1 ORDER BY sl.line_no`, [id, s.locationId]);
    const refusals = lines
      .filter((l) => num(l.quantity) < 0 && !l.allowNegative && num(l.onHand) + num(l.quantity) < -0.0001)
      .map((l) => `${l.itemNumber} ${l.itemName}: ${l.onHand} on hand at ${s.locationCode}, ${Math.abs(num(l.quantity))} being issued`);
    return {
      ...s, lines,
      total: round2(lines.reduce((t, l) => t + num(l.value), 0)),
      /* Said BEFORE the press, which is the whole reason the lines carry the
         on-hand figure: the refusal belongs where the officer can act on it. */
      refusals,
    };
  }

  async saveIssue(council: string, user: string | null, dto: any) {
    if (!dto?.locationId) throw new BadRequestException('Which store is the stock coming out of?');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const [cur] = (await c.query<any>(`SELECT state FROM property.stock_issue WHERE id=$1`, [dto.id])).rows;
        if (!cur) throw new NotFoundException('That stock issue is not there.');
        if (cur.state !== 'open') throw new BadRequestException('A posted issue is the record of stock that left the store and is not edited.');
        await c.query(
          `UPDATE property.stock_issue
              SET location_id=$2, issue_date=$3, job_id=$4, taken_by=$5, employee_id=$6, plant_id=$7,
                  is_held=$8, held_reason=$9, note=$10, updated_by=$11
            WHERE id=$1`,
          [dto.id, dto.locationId, dto.issueDate || null, dto.jobId || null, dto.takenBy || null,
            dto.employeeId || null, dto.plantId || null, dto.isHeld === true, dto.heldReason || null,
            dto.note || null, user]);
        return { id: dto.id };
      }
      /* WP12.07: AN ISSUE RAISED FROM A TIMESHEET LINE takes the line's date,
         its job (the line's own, else the job its hours are costed to), the
         employee, and the machine its hours were costed with, so the store does
         not key the job again. */
      if (dto.timesheetEntryId) {
        const [ln] = (await c.query<any>(
          `SELECT e.work_date::text AS d, e.job_id, t.employee_id, emp.first_name || ' ' || emp.last_name AS who,
                  (SELECT tc.job_id FROM property.timesheet_cost tc WHERE tc.timesheet_entry_id=e.id AND tc.job_id IS NOT NULL LIMIT 1) AS cost_job,
                  (SELECT tc.plant_id FROM property.timesheet_cost tc WHERE tc.timesheet_entry_id=e.id AND tc.plant_id IS NOT NULL LIMIT 1) AS cost_plant
             FROM property.timesheet_entry e JOIN property.timesheet t ON t.id=e.timesheet_id LEFT JOIN property.employee emp ON emp.id=t.employee_id
            WHERE e.id=$1`, [dto.timesheetEntryId])).rows;
        if (!ln) throw new NotFoundException('That timesheet line is not there.');
        dto = { ...dto, issueDate: dto.issueDate || ln.d, jobId: dto.jobId || ln.job_id || ln.cost_job || null, employeeId: dto.employeeId || ln.employee_id,
                takenBy: dto.takenBy || ln.who || null, plantId: dto.plantId || ln.cost_plant || null };
        if (!dto.jobId) throw new BadRequestException('The timesheet line has no job, so there is nothing to issue the stock to. Put the job on the line first.');
      }
      const number = (await c.query<any>(`SELECT meta.next_sequence_value('STOCK_ISSUE_NUMBER') AS v`)).rows[0].v;
      const r = await c.query<any>(
        `INSERT INTO property.stock_issue
           (issue_number, location_id, issue_date, job_id, taken_by, employee_id, plant_id,
            is_held, held_reason, note, created_by, updated_by, timesheet_entry_id)
         VALUES ($1,$2,COALESCE($3::date, current_date),$4,$5,$6,$7,$8,$9,$10,$11,$11,$12) RETURNING id`,
        [number, dto.locationId, dto.issueDate || null, dto.jobId || null, dto.takenBy || null,
          dto.employeeId || null, dto.plantId || null, dto.isHeld === true, dto.heldReason || null,
          dto.note || null, user, dto.timesheetEntryId || null]);
      return { id: r.rows[0].id, issueNumber: number, jobId: dto.jobId || null };
    });
  }

  /**
   * One line of an issue, WRITTEN AS IT IS ENTERED (F256, N59).
   *
   * This is the method the requirement is about: "the system must automatically
   * save individual line items progressively as they are added to an open stock
   * issue batch, preventing complete batch loss in the event of a timeout or
   * crash". A screen that held forty lines in a browser and lost them to a
   * timeout is what this shape exists to prevent, so the line is a row the
   * moment it is entered and posting is a separate act.
   *
   * A NEGATIVE quantity is a RETURN (F258). Where it names the movement it is
   * returning, the original issue's price is used, which is what the requirement
   * means by "automatically match the original issue price to ensure accurate
   * budget crediting": crediting a job at today's average for stock it was
   * charged for last quarter at a different price leaves the job wrong by the
   * difference.
   */
  async saveIssueLine(council: string, user: string | null, dto: any) {
    if (!dto?.issueId) throw new BadRequestException('Which issue batch?');
    if (!dto?.stockItemId) throw new BadRequestException('Which stock item?');
    const quantity = num(dto?.quantity);
    if (!(Math.abs(quantity) > 0)) {
      throw new BadRequestException('How many? A line of nothing issues nothing, and a RETURN is a negative quantity on an ordinary line.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [iss] = (await c.query<any>(
        `SELECT id, state, location_id, job_id, taken_by FROM property.stock_issue WHERE id=$1`, [dto.issueId])).rows;
      if (!iss) throw new NotFoundException('That issue batch is not there.');
      if (iss.state !== 'open') throw new BadRequestException('That batch has been posted.');

      /* The returned movement's price, where one is named (F258). */
      let unitCost = dto?.unitCost == null || dto.unitCost === '' ? null : round4(dto.unitCost);
      if (unitCost == null && dto?.returnsMovementId) {
        const [orig] = (await c.query<any>(
          `SELECT unit_cost, stock_item_id FROM property.stock_movement WHERE id=$1`, [dto.returnsMovementId])).rows;
        if (!orig) throw new NotFoundException('The movement this is a return of is not there.');
        if (orig.stock_item_id !== dto.stockItemId) {
          throw new BadRequestException('That movement is for a different stock item, so its price is not this line\'s price.');
        }
        unitCost = round4(orig.unit_cost);
      }
      if (dto?.id) {
        await c.query(
          `UPDATE property.stock_issue_line
              SET stock_item_id=$2, quantity=$3, unit_cost=$4, job_id=$5, account_id=$6,
                  taken_by=$7, returns_movement_id=$8, note=$9
            WHERE id=$1`,
          [dto.id, dto.stockItemId, round3(quantity), unitCost, dto.jobId || null, dto.accountId || null,
            dto.takenBy || null, dto.returnsMovementId || null, dto.note || null]);
      } else {
        const [{ seq }] = (await c.query<any>(
          `SELECT COALESCE(max(line_no),0)+1 AS seq FROM property.stock_issue_line WHERE issue_id=$1`, [dto.issueId])).rows;
        await c.query(
          `INSERT INTO property.stock_issue_line
             (issue_id, line_no, stock_item_id, quantity, unit_cost, job_id, account_id, taken_by,
              returns_movement_id, note, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [dto.issueId, seq, dto.stockItemId, round3(quantity), unitCost, dto.jobId || null,
            dto.accountId || null, dto.takenBy || null, dto.returnsMovementId || null, dto.note || null, user]);
      }
      return this.refreshIssueTotals(c, dto.issueId);
    });
  }

  async deleteIssueLine(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const [l] = (await c.query<any>(
        `SELECT sl.issue_id, s.state FROM property.stock_issue_line sl
           JOIN property.stock_issue s ON s.id = sl.issue_id WHERE sl.id=$1`, [id])).rows;
      if (!l) throw new NotFoundException('That line is not there.');
      if (l.state !== 'open') {
        throw new BadRequestException(
          'A posted issue is not edited: the stock has left the store and the job has been charged. Reverse the '
          + 'issue, or put the stock back with a return.');
      }
      await c.query(`DELETE FROM property.stock_issue_line WHERE id=$1`, [id]);
      return this.refreshIssueTotals(c, l.issue_id);
    });
  }

  private async refreshIssueTotals(c: PoolClient, issueId: string) {
    const [t] = (await c.query<any>(
      `SELECT count(*)::int AS n,
              COALESCE(sum(sl.quantity * COALESCE(sl.unit_cost, il.average_cost, 0)), 0) AS v
         FROM property.stock_issue_line sl
         JOIN property.stock_issue s ON s.id = sl.issue_id
         LEFT JOIN property.stock_item_location il
                ON il.stock_item_id = sl.stock_item_id AND il.location_id = s.location_id
        WHERE sl.issue_id=$1`, [issueId])).rows;
    await c.query(`UPDATE property.stock_issue SET line_count=$2, total_value=$3 WHERE id=$1`,
      [issueId, num(t.n), round2(t.v)]);
    return { issueId, lineCount: num(t.n), totalValue: round2(t.v) };
  }

  /**
   * Post the batch: a movement per line, and ONE journal.
   *
   * Dr the job's expense account (or the item's, or the category's), Cr the
   * stores inventory account. THIS is where a stores cost reaches a works job,
   * and the journal's source is `stores`, which is what makes the job report
   * class it as a material cost rather than as "other".
   */
  async postIssue(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [iss] = (await c.query<any>(
        `SELECT s.*, l.code AS location_code FROM property.stock_issue s
           JOIN property.stock_location l ON l.id = s.location_id WHERE s.id=$1 FOR UPDATE`, [id])).rows;
      if (!iss) throw new NotFoundException('That stock issue is not there.');
      if (iss.state !== 'open') throw new BadRequestException(`That batch is already ${iss.state}.`);
      const lines = (await c.query<any>(
        `SELECT sl.*, i.item_number, i.name AS item_name
           FROM property.stock_issue_line sl
           JOIN property.stock_item i ON i.id = sl.stock_item_id
          WHERE sl.issue_id=$1 ORDER BY sl.line_no`, [id])).rows;
      if (!lines.length) throw new BadRequestException('There is nothing on this batch to post.');

      const s = await this.settings(c);
      if (!s.inventory_account_id) {
        throw new BadRequestException(
          'The stores inventory account is not set, so an issue has nowhere to take the value from. It is set once '
          + 'in Stores and Inventory settings.');
      }

      /* The movements FIRST, because they are what refuses: a line that would
         take the store negative stops the whole batch before a journal exists.
         The alternative order leaves a journal posted for stock that never
         moved. */
      const moved: any[] = [];
      const debits = new Map<string, { amount: number; jobId: string | null; costCentreId: string | null }>();
      for (const l of lines) {
        const jobId = l.job_id || iss.job_id || null;
        const account = await this.expenseAccountFor(c, { lineAccountId: l.account_id, itemId: l.stock_item_id, jobId });
        if (!account) {
          throw new BadRequestException(
            `Line ${l.line_no} (${l.item_number} ${l.item_name}) has nowhere to be charged: the job names no `
            + 'expense account, and neither does the item or its category. Code the job, the item or the line.');
        }
        const r = await this.move(c, user, {
          itemId: l.stock_item_id, locationId: iss.location_id,
          kind: num(l.quantity) > 0 ? 'return' : 'issue',
          quantity: num(l.quantity), unitCost: l.unit_cost == null ? null : num(l.unit_cost),
          date: String(iss.issue_date).slice(0, 10), source: 'stores', issueId: id,
          jobId, accountId: account, takenBy: l.taken_by || iss.taken_by || null,
          employeeId: iss.employee_id, plantId: iss.plant_id, note: l.note || null,
        });
        moved.push({ ...r, lineNo: l.line_no, account, jobId });
        /* Grouped by account AND job, so two lines on one account for two jobs
           are two ledger lines rather than one with the wrong dimension. */
        const key = `${account}|${jobId || ''}`;
        const at = debits.get(key);
        debits.set(key, {
          amount: round2((at?.amount || 0) + -r.value), jobId, costCentreId: null,
        });
      }
      const total = round2([...debits.values()].reduce((t, d) => t + d.amount, 0));
      if (round2(total) === 0) {
        throw new BadRequestException('This batch is worth nothing: every line values at zero, so there is nothing to charge.');
      }
      const glLines: any[] = [
        /* The key is `accountId|jobId`, so the account comes back off the front
           of it. An account id never contains a pipe, which is why the pair is
           joined with one. */
        ...[...debits.entries()].map(([key, d]) => ({
          accountId: key.slice(0, key.indexOf('|')),
          debit: d.amount > 0 ? d.amount : 0,
          credit: d.amount < 0 ? -d.amount : 0,
          jobId: d.jobId, narration: `Stores issue ${iss.issue_number}`,
        })),
        { accountId: s.inventory_account_id, debit: total < 0 ? -total : 0, credit: total > 0 ? total : 0,
          narration: `Stock issued from ${iss.location_code}` },
      ];
      const journal = await this.finance.postSubledgerJournal(c, user, {
        date: String(iss.issue_date).slice(0, 10),
        narration: `Stores issue ${iss.issue_number} from ${iss.location_code}`,
        source: 'stores',
        lines: glLines,
      });
      await c.query(`UPDATE property.stock_movement SET gl_journal_id=$2 WHERE issue_id=$1 AND gl_journal_id IS NULL`, [id, journal.id]);
      await c.query(
        `UPDATE property.stock_issue
            SET state='posted', gl_journal_id=$2, posted_at=now(), posted_by=$3, total_value=$4, line_count=$5,
                is_held = COALESCE($6, is_held), held_reason = COALESCE($7, held_reason)
          WHERE id=$1`,
        [id, journal.id, user, total, lines.length,
          dto?.isHeld == null ? null : dto.isHeld === true, dto?.heldReason || null]);
      return {
        id, journalNumber: journal.journalNumber, lines: lines.length, totalValue: total,
        isHeld: dto?.isHeld === true || iss.is_held === true,
      };
    });
  }

  /** Cancel an OPEN batch. A posted one is reversed, which is a different act. */
  async cancelIssue(council: string, user: string | null, id: string, dto: any = {}) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('A cancelled batch needs a reason.');
    return this.tenant.withUser(council, user, async (c) => {
      const [iss] = (await c.query<any>(`SELECT state, issue_number FROM property.stock_issue WHERE id=$1`, [id])).rows;
      if (!iss) throw new NotFoundException('That stock issue is not there.');
      if (iss.state === 'posted') {
        throw new BadRequestException(
          `${iss.issue_number} has been posted: the stock has left the store and a job has been charged. Reverse it `
          + 'instead, which puts the stock back and takes the charge off the job.');
      }
      if (iss.state === 'cancelled') throw new BadRequestException('That batch is already cancelled.');
      await c.query(
        `UPDATE property.stock_issue SET state='cancelled', note = COALESCE(note || ' | ','') || $2, updated_by=$3 WHERE id=$1`,
        [id, `Cancelled: ${reason}`, user]);
      return { id, cancelled: true };
    });
  }

  /**
   * Reverse a POSTED issue: the stock goes back, the job's charge comes off, and
   * the journal is reversed rather than deleted.
   */
  async reverseIssue(council: string, user: string | null, id: string, dto: any = {}) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('A reversal needs a reason. "Who put it back and why" is the question a stocktake asks.');
    return this.tenant.withUser(council, user, async (c) => {
      const [iss] = (await c.query<any>(
        `SELECT id, issue_number, state, gl_journal_id, location_id, issue_date FROM property.stock_issue WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!iss) throw new NotFoundException('That stock issue is not there.');
      if (iss.state !== 'posted') throw new BadRequestException('Only a posted issue is reversed. An open one is cancelled.');
      const movements = (await c.query<any>(
        `SELECT * FROM property.stock_movement WHERE issue_id=$1 AND reverses_movement_id IS NULL`, [id])).rows;
      const alreadyReversed = (await c.query<any>(
        `SELECT count(*)::int AS n FROM property.stock_movement
          WHERE reverses_movement_id = ANY($1::uuid[])`, [movements.map((m) => m.id)])).rows[0];
      if (num(alreadyReversed?.n) > 0) throw new BadRequestException('That issue has already been reversed.');

      const reversal = await this.finance.reverseJournalOn(c, user, iss.gl_journal_id);
      for (const m of movements) {
        await this.move(c, user, {
          itemId: m.stock_item_id, locationId: m.location_id,
          kind: num(m.quantity) < 0 ? 'return' : 'issue',
          quantity: -num(m.quantity), unitCost: num(m.unit_cost),
          source: 'reversal', issueId: id, jobId: m.job_id, accountId: m.account_id,
          journalId: reversal?.id || null, reversesMovementId: m.id,
          note: `Reversal of ${iss.issue_number}: ${reason}`,
        });
      }
      await c.query(
        `UPDATE property.stock_issue SET note = COALESCE(note || ' | ','') || $2, updated_by=$3 WHERE id=$1`,
        [id, `Reversed: ${reason}`, user]);
      return { id, reversed: true, movements: movements.length, reversalJournal: reversal?.journalNumber || null };
    });
  }

  /** The held issues (F259): stock out of the store, waiting on an invoice. */
  async heldIssues(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT held_issue_days FROM property.stock_settings WHERE id=1`);
    const days = Math.max(0, Number(s?.held_issue_days ?? 30));
    const rows = await this.tenant.query<any>(council,
      `SELECT s.id, s.issue_number AS "issueNumber", s.issue_date AS "issueDate", s.total_value AS "totalValue",
              s.held_reason AS "heldReason", l.code AS "locationCode",
              j.job_number AS "jobNumber", j.name AS "jobName",
              (current_date - s.issue_date) AS "daysHeld"
         FROM property.stock_issue s
         JOIN property.stock_location l ON l.id = s.location_id
         LEFT JOIN property.job j ON j.id = s.job_id
        WHERE s.is_held AND s.state = 'posted'
        ORDER BY s.issue_date`);
    return {
      afterDays: days,
      held: rows,
      overdue: rows.filter((r) => num(r.daysHeld) > days),
    };
  }

  /** Release a held issue, with the final cost where the invoice has changed it. */
  async releaseHeldIssue(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [iss] = (await c.query<any>(
        `SELECT id, issue_number, state, is_held FROM property.stock_issue WHERE id=$1`, [id])).rows;
      if (!iss) throw new NotFoundException('That stock issue is not there.');
      if (!iss.is_held) throw new BadRequestException(`${iss.issue_number} is not being held.`);
      await c.query(
        `UPDATE property.stock_issue
            SET is_held=false, note = COALESCE(note || ' | ','') || $2, updated_by=$3 WHERE id=$1`,
        [id, `Released${dto?.note ? `: ${dto.note}` : ''}`, user]);
      return { id, released: true };
    });
  }

  /* =========================================================================
   * 6. STOCKTAKES (F260, F261, F262)
   * ===================================================================== */

  listStocktakes(council: string, opts: { state?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.state) { params.push(opts.state); where.push(`st.state = $${params.length}`); }
    return this.tenant.query<any>(council,
      `SELECT st.id, st.stocktake_number AS "stocktakeNumber", st.name, st.count_date AS "countDate",
              st.state, st.line_count AS "lineCount", st.counted_lines AS "countedLines",
              st.variance_value AS "varianceValue", st.bin_filter AS "binFilter",
              l.code AS "locationCode", cat.code AS "categoryCode",
              gj.journal_number AS "journalNumber", st.posted_at AS "postedAt"
         FROM property.stocktake st
         LEFT JOIN property.stock_location l ON l.id = st.location_id
         LEFT JOIN property.stock_category cat ON cat.id = st.category_id
         LEFT JOIN property.gl_journal gj ON gj.id = st.gl_journal_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY st.count_date DESC, st.created_at DESC LIMIT 200`, params);
  }

  /**
   * Generate the sheet (F260): every active item matching the filters, with the
   * quantity as it stands AT THIS MOMENT captured on the line.
   *
   * The snapshot is the whole point. Comparing a count taken on Tuesday with the
   * quantity on Thursday measures the issues in between, not the discrepancy,
   * and a stocktake that "finds" a variance of exactly the week's issues is how
   * a store loses confidence in its own figures.
   */
  async createStocktake(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const number = (await c.query<any>(`SELECT meta.next_sequence_value('STOCKTAKE_NUMBER') AS v`)).rows[0].v;
      const r = await c.query<any>(
        `INSERT INTO property.stocktake
           (stocktake_number, name, location_id, category_id, bin_filter, count_date, note, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,COALESCE($6::date, current_date),$7,$8,$8) RETURNING id`,
        [number, dto?.name || null, dto?.locationId || null, dto?.categoryId || null,
          dto?.binFilter || null, dto?.countDate || null, dto?.note || null, user]);
      const id = r.rows[0].id as string;
      const made = await c.query<any>(
        `INSERT INTO property.stocktake_line
           (stocktake_id, stock_item_id, location_id, bin, expected_quantity, unit_cost)
         SELECT $1, il.stock_item_id, il.location_id, il.bin, il.on_hand, il.average_cost
           FROM property.stock_item_location il
           JOIN property.stock_item i ON i.id = il.stock_item_id
          WHERE i.archived_at IS NULL AND i.is_active
            AND ($2::uuid IS NULL OR il.location_id = $2)
            AND ($3::uuid IS NULL OR i.category_id = $3)
            AND ($4::text IS NULL OR il.bin ILIKE '%' || $4 || '%')
         RETURNING id`,
        [id, dto?.locationId || null, dto?.categoryId || null, dto?.binFilter || null]);
      await c.query(`UPDATE property.stocktake SET line_count=$2 WHERE id=$1`, [id, made.rowCount || 0]);
      if (!made.rowCount) {
        throw new BadRequestException(
          'Nothing matches those filters, so there is no sheet to count. An item appears on a stocktake once it has '
          + 'a bin or a balance at the location: receive it, or set its bin on the item, first.');
      }
      return { id, stocktakeNumber: number, lines: made.rowCount };
    });
  }

  async getStocktake(council: string, id: string) {
    const [st] = await this.tenant.query<any>(council,
      `SELECT st.id, st.stocktake_number AS "stocktakeNumber", st.name, st.count_date AS "countDate", st.state,
              st.location_id AS "locationId", l.code AS "locationCode",
              st.category_id AS "categoryId", cat.code AS "categoryCode", st.bin_filter AS "binFilter",
              st.line_count AS "lineCount", st.counted_lines AS "countedLines",
              st.variance_value AS "varianceValue",
              gj.journal_number AS "journalNumber", st.posted_at AS "postedAt", st.note
         FROM property.stocktake st
         LEFT JOIN property.stock_location l ON l.id = st.location_id
         LEFT JOIN property.stock_category cat ON cat.id = st.category_id
         LEFT JOIN property.gl_journal gj ON gj.id = st.gl_journal_id
        WHERE st.id=$1`, [id]);
    if (!st) throw new NotFoundException('That stocktake is not there.');
    const lines = await this.tenant.query<any>(council,
      `SELECT sl.id, sl.stock_item_id AS "stockItemId", i.item_number AS "itemNumber", i.name AS "itemName",
              u.code AS "unitCode", u.decimals, sl.location_id AS "locationId", l.code AS "locationCode", sl.bin,
              sl.expected_quantity AS "expectedQuantity", sl.unit_cost AS "unitCost",
              sl.counted_quantity AS "countedQuantity", sl.counted_raw AS "countedRaw",
              sl.counted_in_unit_id AS "countedInUnitId", cu.code AS "countedInUnitCode",
              sl.counted_by AS "countedBy", sl.counted_at AS "countedAt",
              sl.variance_quantity AS "varianceQuantity", sl.variance_value AS "varianceValue", sl.note,
              COALESCE((SELECT json_agg(json_build_object('unitId', cv.from_unit_id, 'unitCode', fu.code, 'factor', cv.factor))
                          FROM property.stock_unit_conversion cv
                          JOIN property.stock_unit fu ON fu.id = cv.from_unit_id
                         WHERE cv.stock_item_id = sl.stock_item_id), '[]'::json) AS conversions
         FROM property.stocktake_line sl
         JOIN property.stock_item i ON i.id = sl.stock_item_id
         JOIN property.stock_unit u ON u.id = i.unit_id
         JOIN property.stock_location l ON l.id = sl.location_id
         LEFT JOIN property.stock_unit cu ON cu.id = sl.counted_in_unit_id
        WHERE sl.stocktake_id=$1 ORDER BY i.item_number`, [id]);
    return {
      ...st, lines,
      counted: lines.filter((l) => l.countedQuantity != null).length,
      uncounted: lines.filter((l) => l.countedQuantity == null).length,
      varianceTotal: round2(lines.reduce((t, l) => t + num(l.varianceValue), 0)),
    };
  }

  /**
   * Record a count (F262).
   *
   * `countedInUnitId` is the alternative unit the counter used: they weighed
   * 12.4 kg of bolts and the item is tracked in each. BOTH figures are kept, and
   * that is deliberate: a variance nobody can check against the sheet the
   * counter wrote on is a variance nobody will accept.
   */
  async recordCount(council: string, user: string | null, dto: any) {
    if (!dto?.id) throw new BadRequestException('Which line of the sheet?');
    const countedBy = String(dto?.countedBy || '').trim();
    if (!countedBy) {
      throw new BadRequestException(
        'Who counted it? A stocktake adjustment posts a write-off to the general ledger, and one with nobody\'s '
        + 'name on it is not an adjustment anybody can stand behind.');
    }
    const raw = dto?.countedQuantity;
    if (raw == null || raw === '') throw new BadRequestException('What was counted? Leave the line alone if it has not been counted yet.');
    const counted = num(raw);
    if (counted < 0) throw new BadRequestException('A count cannot be negative. Nothing is less than nothing on a shelf.');
    return this.tenant.withUser(council, user, async (c) => {
      const [line] = (await c.query<any>(
        `SELECT sl.*, st.state, i.unit_id FROM property.stocktake_line sl
           JOIN property.stocktake st ON st.id = sl.stocktake_id
           JOIN property.stock_item i ON i.id = sl.stock_item_id
          WHERE sl.id=$1`, [dto.id])).rows;
      if (!line) throw new NotFoundException('That stocktake line is not there.');
      if (!['open', 'counted'].includes(line.state)) {
        throw new BadRequestException('That stocktake has been posted. A count recorded afterwards would not change the adjustment it made.');
      }
      /* The conversion, where a different unit was used. */
      let inUnit: string | null = dto?.countedInUnitId || null;
      let converted = counted;
      if (inUnit && inUnit !== line.unit_id) {
        const [cv] = (await c.query<any>(
          `SELECT factor FROM property.stock_unit_conversion WHERE stock_item_id=$1 AND from_unit_id=$2`,
          [line.stock_item_id, inUnit])).rows;
        if (!cv) {
          const [u] = (await c.query<any>(`SELECT code FROM property.stock_unit WHERE id=$1`, [inUnit])).rows;
          throw new BadRequestException(
            `This item has no conversion from ${u?.code || 'that unit'}, so a count in it cannot be turned into a `
            + 'quantity. Set the conversion on the item first, which is one number: how many of the item\'s own '
            + 'unit one of these makes.');
        }
        converted = round3(counted * num(cv.factor));
      } else {
        inUnit = null;
      }
      const varianceQty = round3(converted - num(line.expected_quantity));
      const varianceValue = round2(varianceQty * num(line.unit_cost));
      await c.query(
        `UPDATE property.stocktake_line
            SET counted_quantity=$2, counted_raw=$3, counted_in_unit_id=$4, counted_by=$5, counted_at=now(),
                variance_quantity=$6, variance_value=$7, note = COALESCE($8, note)
          WHERE id=$1`,
        [dto.id, converted, counted, inUnit, countedBy, varianceQty, varianceValue, dto?.note || null]);
      const [t] = (await c.query<any>(
        `SELECT count(*)::int AS counted, COALESCE(sum(variance_value),0) AS variance
           FROM property.stocktake_line WHERE stocktake_id=$1 AND counted_quantity IS NOT NULL`, [line.stocktake_id])).rows;
      await c.query(
        `UPDATE property.stocktake SET counted_lines=$2, variance_value=$3,
                state = CASE WHEN state='open' THEN 'counted' ELSE state END
          WHERE id=$1`, [line.stocktake_id, num(t.counted), round2(t.variance)]);
      return {
        id: dto.id, countedQuantity: converted, countedRaw: counted,
        varianceQuantity: varianceQty, varianceValue,
      };
    });
  }

  /**
   * Post the stocktake (F261): an adjustment movement per counted line that
   * differs, and ONE journal to the stores write-off account.
   *
   * Lines that were NOT counted are left alone rather than treated as zero,
   * which is the difference between a stocktake and a disaster: a sheet somebody
   * got half way through would otherwise write off the rest of the store.
   */
  async postStocktake(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [st] = (await c.query<any>(`SELECT * FROM property.stocktake WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!st) throw new NotFoundException('That stocktake is not there.');
      if (st.state === 'posted') throw new BadRequestException('That stocktake has already been posted.');
      if (st.state === 'cancelled') throw new BadRequestException('That stocktake was cancelled.');
      const lines = (await c.query<any>(
        `SELECT sl.*, i.item_number, i.name AS item_name
           FROM property.stocktake_line sl JOIN property.stock_item i ON i.id = sl.stock_item_id
          WHERE sl.stocktake_id=$1 AND sl.counted_quantity IS NOT NULL
            AND sl.variance_quantity IS NOT NULL AND sl.variance_quantity <> 0
          ORDER BY i.item_number`, [id])).rows;
      const [{ uncounted }] = (await c.query<any>(
        `SELECT count(*)::int AS uncounted FROM property.stocktake_line
          WHERE stocktake_id=$1 AND counted_quantity IS NULL`, [id])).rows;
      if (!lines.length) {
        throw new BadRequestException(
          num(uncounted) > 0
            ? `Every counted line agrees with the system, and ${uncounted} line(s) have not been counted yet. There `
              + 'is no adjustment to post. An uncounted line is left alone rather than written off, which is what '
              + 'stops a half-finished sheet emptying the store.'
            : 'Every line agrees with the system, so there is no adjustment to post. That is the result a council wants.');
      }
      const s = await this.settings(c);
      if (!s.inventory_account_id || !s.write_off_account_id) {
        throw new BadRequestException(
          'The stores inventory account and the write-off account are both needed before a variance can be posted. '
          + 'They are set once in Stores and Inventory settings, and the write-off account is deliberately its own '
          + 'account so a council can see what its stores discrepancy was for the year.');
      }
      let net = 0;
      for (const l of lines) net = round2(net + num(l.variance_value));

      const glLines: any[] = [
        { accountId: s.inventory_account_id, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0,
          narration: `Stocktake ${st.stocktake_number} adjustment` },
        { accountId: s.write_off_account_id, debit: net < 0 ? -net : 0, credit: net > 0 ? net : 0,
          narration: `Stocktake ${st.stocktake_number} variance` },
      ];
      const journal = await this.finance.postSubledgerJournal(c, user, {
        date: String(st.count_date).slice(0, 10),
        narration: `Stocktake ${st.stocktake_number}${st.name ? `, ${st.name}` : ''}`,
        source: 'stocktake',
        lines: glLines,
      });
      for (const l of lines) {
        await this.move(c, user, {
          itemId: l.stock_item_id, locationId: l.location_id, kind: 'adjustment',
          quantity: num(l.variance_quantity), unitCost: num(l.unit_cost),
          date: String(st.count_date).slice(0, 10), source: 'stocktake', stocktakeId: id,
          accountId: s.write_off_account_id, journalId: journal.id,
          note: `Counted ${l.counted_quantity} by ${l.counted_by || 'nobody named'}, expected ${l.expected_quantity}`,
        });
      }
      /* "LAST COUNTED" IS STAMPED ON EVERY COUNTED LINE, not only on the ones
         that disagreed. The loop above runs over the variances, and stamping
         inside it was a real defect: a shelf counted and found exactly right is
         the best outcome a stocktake has, and it was the one case left reading
         "never counted" on the item. That is the figure a council uses to decide
         which part of the store has not been checked this year, so it would have
         sent somebody back to count the aisles that were already done. */
      await c.query(
        `UPDATE property.stock_item_location il
            SET last_counted_at = now()
          WHERE EXISTS (SELECT 1 FROM property.stocktake_line sl
                         WHERE sl.stocktake_id = $1
                           AND sl.stock_item_id = il.stock_item_id
                           AND sl.location_id = il.location_id
                           AND sl.counted_quantity IS NOT NULL)`, [id]);
      await c.query(
        `UPDATE property.stocktake
            SET state='posted', gl_journal_id=$2, posted_at=now(), posted_by=$3, variance_value=$4 WHERE id=$1`,
        [id, journal.id, user, net]);
      return {
        id, journalNumber: journal.journalNumber, adjusted: lines.length,
        uncounted: num(uncounted), varianceValue: net,
      };
    });
  }

  /** The sheet as a file (F251): one row per line, nothing merged. */
  async stocktakeCsv(council: string, id: string): Promise<string> {
    const st = await this.getStocktake(council, id);
    const header = ['Stocktake', 'Item', 'Description', 'Location', 'Bin', 'Unit', 'Expected',
      'Counted', 'Counted in', 'Counted raw', 'Counted by', 'Variance', 'Unit cost', 'Variance value'];
    const rows = [header.map(csvCell).join(',')];
    for (const l of st.lines) {
      rows.push([
        st.stocktakeNumber, l.itemNumber, l.itemName, l.locationCode, l.bin || '', l.unitCode,
        num(l.expectedQuantity), l.countedQuantity ?? '', l.countedInUnitCode || '', l.countedRaw ?? '',
        l.countedBy || '', l.varianceQuantity ?? '', num(l.unitCost), l.varianceValue ?? '',
      ].map(csvCell).join(','));
    }
    rows.push(['', '', '', '', '', '', '', '', '', '', 'Total variance', '', '', st.varianceTotal].map(csvCell).join(','));
    return rows.join('\n') + '\n';
  }

  /* =========================================================================
   * 7. TRANSFERS (F268)
   * ===================================================================== */

  listTransfers(council: string, opts: { itemId?: string; from?: string; to?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.itemId) { params.push(opts.itemId); where.push(`t.stock_item_id = $${params.length}`); }
    if (opts.from) { params.push(opts.from); where.push(`t.transfer_date >= $${params.length}::date`); }
    if (opts.to) { params.push(opts.to); where.push(`t.transfer_date <= $${params.length}::date`); }
    return this.tenant.query<any>(council,
      `SELECT t.id, t.transfer_number AS "transferNumber", t.transfer_date AS "transferDate",
              t.quantity, t.unit_cost AS "unitCost", t.value, t.moved_by AS "movedBy", t.note,
              i.item_number AS "itemNumber", i.name AS "itemName", u.code AS "unitCode",
              fl.code AS "fromCode", fl.name AS "fromName", tl.code AS "toCode", tl.name AS "toName"
         FROM property.stock_transfer t
         JOIN property.stock_item i ON i.id = t.stock_item_id
         JOIN property.stock_unit u ON u.id = i.unit_id
         JOIN property.stock_location fl ON fl.id = t.from_location_id
         JOIN property.stock_location tl ON tl.id = t.to_location_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY t.transfer_date DESC, t.created_at DESC LIMIT 200`, params);
  }

  /**
   * Move stock between locations IMMEDIATELY, which is what the requirement
   * asks for: bulk fuel going from the depot tank onto a tanker trailer is not a
   * document somebody approves, it is a thing that has happened.
   *
   * NO JOURNAL. The same council owns the same diesel, valued the same way, so
   * there is nothing for the ledger to say. The obvious implementation posts one
   * to itself and leaves a council reconciling a pair of entries that cancel.
   */
  async transfer(council: string, user: string | null, dto: any) {
    if (!dto?.stockItemId) throw new BadRequestException('Which stock item is moving?');
    if (!dto?.fromLocationId || !dto?.toLocationId) throw new BadRequestException('A transfer moves stock from one location to another.');
    if (dto.fromLocationId === dto.toLocationId) throw new BadRequestException('That is the location it is already in.');
    const quantity = num(dto?.quantity);
    if (!(quantity > 0)) throw new BadRequestException('How much is moving?');
    return this.tenant.withUser(council, user, async (c) => {
      /* The cost is the SENDING location's average, which is the only honest
         answer: the diesel on the trailer is the diesel that was in the tank. */
      const [bal] = (await c.query<any>(
        `SELECT average_cost FROM property.stock_item_location WHERE stock_item_id=$1 AND location_id=$2`,
        [dto.stockItemId, dto.fromLocationId])).rows;
      const unitCost = round4(bal?.average_cost);
      const number = (await c.query<any>(`SELECT meta.next_sequence_value('STOCK_TRANSFER_NUMBER') AS v`)).rows[0].v;
      const r = await c.query<any>(
        `INSERT INTO property.stock_transfer
           (transfer_number, from_location_id, to_location_id, transfer_date, stock_item_id,
            quantity, unit_cost, value, moved_by, note, created_by)
         VALUES ($1,$2,$3,COALESCE($4::date, current_date),$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [number, dto.fromLocationId, dto.toLocationId, dto.transferDate || null, dto.stockItemId,
          round3(quantity), unitCost, round2(quantity * unitCost), dto.movedBy || null, dto.note || null, user]);
      const id = r.rows[0].id as string;
      /* OUT FIRST, so a transfer of more than the sending location holds is
         refused before anything has arrived anywhere. */
      const out = await this.move(c, user, {
        itemId: dto.stockItemId, locationId: dto.fromLocationId, kind: 'transfer_out',
        quantity: -round3(quantity), unitCost, date: dto.transferDate, source: 'transfer',
        transferId: id, note: dto.note || null,
      });
      const into = await this.move(c, user, {
        itemId: dto.stockItemId, locationId: dto.toLocationId, kind: 'transfer_in',
        quantity: round3(quantity), unitCost, date: dto.transferDate, source: 'transfer',
        transferId: id, note: dto.note || null,
      });
      return {
        id, transferNumber: number, quantity: round3(quantity), unitCost, value: round2(quantity * unitCost),
        fromOnHand: out.onHandAfter, toOnHand: into.onHandAfter,
      };
    });
  }

  /* =========================================================================
   * 8. THE FUEL IMPORT (F266, F267)
   * ===================================================================== */

  listFuelImports(council: string) {
    return this.tenant.query<any>(council,
      `SELECT f.id, f.import_number AS "importNumber", f.source_system AS "sourceSystem", f.file_name AS "fileName",
              f.state, f.row_count AS "rowCount", f.matched_count AS "matchedCount",
              f.unmatched_count AS "unmatchedCount", f.excluded_count AS "excludedCount",
              f.posted_count AS "postedCount", f.total_litres AS "totalLitres", f.total_value AS "totalValue",
              l.code AS "locationCode", i.item_number AS "itemNumber", i.name AS "itemName",
              gj.journal_number AS "journalNumber", f.posted_at AS "postedAt", f.created_at AS "createdAt"
         FROM property.fuel_import f
         JOIN property.stock_location l ON l.id = f.location_id
         JOIN property.stock_item i ON i.id = f.stock_item_id
         LEFT JOIN property.gl_journal gj ON gj.id = f.gl_journal_id
        ORDER BY f.created_at DESC LIMIT 100`);
  }

  async getFuelImport(council: string, id: string) {
    const [f] = await this.tenant.query<any>(council,
      `SELECT f.id, f.import_number AS "importNumber", f.source_system AS "sourceSystem", f.file_name AS "fileName",
              f.state, f.row_count AS "rowCount", f.matched_count AS "matchedCount",
              f.unmatched_count AS "unmatchedCount", f.excluded_count AS "excludedCount",
              f.posted_count AS "postedCount", f.total_litres AS "totalLitres", f.total_value AS "totalValue",
              f.location_id AS "locationId", l.code AS "locationCode",
              f.stock_item_id AS "stockItemId", i.item_number AS "itemNumber", i.name AS "itemName",
              gj.journal_number AS "journalNumber", f.posted_at AS "postedAt", f.note
         FROM property.fuel_import f
         JOIN property.stock_location l ON l.id = f.location_id
         JOIN property.stock_item i ON i.id = f.stock_item_id
         LEFT JOIN property.gl_journal gj ON gj.id = f.gl_journal_id
        WHERE f.id=$1`, [id]);
    if (!f) throw new NotFoundException('That fuel import is not there.');
    const rows = await this.tenant.query<any>(council,
      `SELECT fr.id, fr.row_no AS "rowNo", fr.raw_plant_ref AS "rawPlantRef", fr.raw_date AS "rawDate",
              fr.raw_litres AS "rawLitres", fr.raw_odometer AS "rawOdometer", fr.raw_docket AS "rawDocket",
              fr.plant_id AS "plantId", p.plant_number AS "plantNumber", p.name AS "plantName",
              fr.issue_date AS "issueDate", fr.litres, fr.odometer, fr.state, fr.refusal,
              fr.movement_id AS "movementId"
         FROM property.fuel_import_row fr
         LEFT JOIN property.plant p ON p.id = fr.plant_id
        WHERE fr.import_id=$1 ORDER BY fr.row_no`, [id]);
    return {
      ...f, rows,
      unmatched: rows.filter((r) => r.state === 'unmatched'),
      blockers: rows.filter((r) => r.state === 'unmatched').length
        ? [`${rows.filter((r) => r.state === 'unmatched').length} row(s) name a plant reference this council does not recognise. `
           + 'Map each one to a machine, correct it, or exclude it. Nothing is guessed and nothing is dropped.']
        : [],
    };
  }

  /**
   * Validate a fuel file (F266, F267) and write nothing but the batch.
   *
   * The whole file is parsed, every row is kept exactly as it arrived, and each
   * is resolved to a machine by plant number, by registration, or by a mapping a
   * council has made before. What cannot be resolved is NAMED, and the batch
   * cannot be posted until a person has dealt with each one.
   */
  async validateFuelImport(council: string, user: string | null, dto: any) {
    const text = String(dto?.text || '');
    if (!text.trim()) throw new BadRequestException('There is nothing in that file.');
    if (!dto?.locationId) throw new BadRequestException('Which location is the fuel coming out of? Usually the depot tank.');
    if (!dto?.stockItemId) throw new BadRequestException('Which stock item is being issued? Usually bulk diesel.');
    const parsed = parseDelimited(text);
    if (!parsed.rows.length) throw new BadRequestException('That file has a header and no rows.');

    /* The columns, found by NAME rather than by position, because every fuel
       system exports them in a different order and a council should not have to
       rearrange a file to load it. */
    const headers = parsed.headers.map((h) => String(h || '').trim().toLowerCase());
    const find = (...names: string[]) => {
      for (const n of names) {
        const at = headers.findIndex((h) => h === n || h.replace(/[^a-z]/g, '') === n.replace(/[^a-z]/g, ''));
        if (at >= 0) return at;
      }
      return -1;
    };
    const cPlant = find('plant', 'plantno', 'plantnumber', 'vehicle', 'unit', 'asset', 'fob', 'fobid', 'fobnumber', 'tag');
    const cDate = find('date', 'transactiondate', 'issuedate', 'datetime');
    const cLitres = find('litres', 'quantity', 'qty', 'volume', 'litres_issued');
    const cOdo = find('odometer', 'odo', 'hours', 'meter', 'hourmeter');
    const cDocket = find('docket', 'reference', 'ref', 'transaction', 'receipt');
    const missing = [
      cPlant < 0 ? 'the plant reference' : null,
      cDate < 0 ? 'the date' : null,
      cLitres < 0 ? 'the litres' : null,
    ].filter(Boolean);
    if (missing.length) {
      throw new BadRequestException(
        `That file has no column for ${missing.join(', ')}. The columns are found by name rather than by position, `
        + `so the header can be in any order, but those three have to be there. The header read: `
        + `${parsed.headers.join(', ')}.`);
    }

    return this.tenant.withUser(council, user, async (c) => {
      const number = (await c.query<any>(`SELECT meta.next_sequence_value('FUEL_IMPORT_NUMBER') AS v`)).rows[0].v;
      const imp = await c.query<any>(
        `INSERT INTO property.fuel_import
           (import_number, source_system, file_name, location_id, stock_item_id, state, note, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,'validating',$6,$7,$7) RETURNING id`,
        [number, dto?.sourceSystem || null, dto?.fileName || null, dto.locationId, dto.stockItemId,
          dto?.note || null, user]);
      const id = imp.rows[0].id as string;

      let matched = 0; let unmatched = 0; let litres = 0;
      let rowNo = 0;
      for (const row of parsed.rows) {
        rowNo++;
        const rawPlant = String(row[cPlant] ?? '').trim();
        const rawDate = String(row[cDate] ?? '').trim();
        const rawLitres = String(row[cLitres] ?? '').trim();
        const rawOdo = cOdo >= 0 ? String(row[cOdo] ?? '').trim() : '';
        const rawDocket = cDocket >= 0 ? String(row[cDocket] ?? '').trim() : '';

        const [p] = (await c.query<any>(
          `SELECT p.id FROM property.plant p
            WHERE lower(p.plant_number) = lower($1) OR lower(COALESCE(p.registration,'')) = lower($1)
            UNION
           SELECT m.plant_id FROM property.plant_ref_map m WHERE lower(m.external_ref) = lower($1)
            LIMIT 1`, [rawPlant])).rows;
        const iso = /^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : toIsoDate(rawDate, 'DMY');
        const l = toNumber(rawLitres);
        const odo = rawOdo ? toNumber(rawOdo) : null;

        const refusals = [
          !rawPlant ? 'the row names no plant at all' : null,
          rawPlant && !p ? `"${rawPlant}" is not a plant number, a registration or a mapping this council recognises` : null,
          !iso ? `"${rawDate}" is not a date this product can read` : null,
          l == null || !(l > 0) ? `"${rawLitres}" is not a number of litres` : null,
        ].filter(Boolean);
        const state = refusals.length ? 'unmatched' : 'matched';
        if (state === 'matched') { matched++; litres = round3(litres + num(l)); } else unmatched++;
        await c.query(
          `INSERT INTO property.fuel_import_row
             (import_id, row_no, raw_plant_ref, raw_date, raw_litres, raw_odometer, raw_docket, raw_line,
              plant_id, issue_date, litres, odometer, state, refusal)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [id, rowNo, rawPlant || null, rawDate || null, rawLitres || null, rawOdo || null, rawDocket || null,
            row.join(','), p?.id || null, iso || null, l == null ? null : round3(l),
            odo == null ? null : round3(odo), state, refusals.length ? refusals.join('; ') : null]);
      }
      await c.query(
        `UPDATE property.fuel_import
            SET row_count=$2, matched_count=$3, unmatched_count=$4, total_litres=$5,
                state = CASE WHEN $4 = 0 THEN 'ready' ELSE 'validating' END
          WHERE id=$1`,
        [id, rowNo, matched, unmatched, litres]);
      return { id, importNumber: number, rows: rowNo, matched, unmatched, totalLitres: litres };
    });
  }

  /** Map, correct or exclude one row (F267). */
  async resolveFuelRow(council: string, user: string | null, id: string, dto: any) {
    const action = String(dto?.action || '').trim();
    if (!['map', 'correct', 'exclude', 'include'].includes(action)) {
      throw new BadRequestException('A row is mapped to a machine, corrected, excluded, or put back in.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [row] = (await c.query<any>(
        `SELECT fr.*, f.state AS import_state, f.source_system
           FROM property.fuel_import_row fr JOIN property.fuel_import f ON f.id = fr.import_id
          WHERE fr.id=$1`, [id])).rows;
      if (!row) throw new NotFoundException('That import row is not there.');
      if (['posted', 'cancelled'].includes(row.import_state)) {
        throw new BadRequestException('That import has been posted. A row changed afterwards would not change what was posted.');
      }
      if (row.state === 'posted') throw new BadRequestException('That row has already been posted.');

      if (action === 'exclude') {
        await c.query(`UPDATE property.fuel_import_row SET state='excluded', refusal=$2 WHERE id=$1`,
          [id, String(dto?.reason || 'Excluded by an officer.').slice(0, 300)]);
      } else if (action === 'include') {
        await c.query(
          `UPDATE property.fuel_import_row
              SET state = CASE WHEN plant_id IS NOT NULL AND issue_date IS NOT NULL AND litres > 0
                               THEN 'mapped' ELSE 'unmatched' END
            WHERE id=$1`, [id]);
      } else if (action === 'map') {
        if (!dto?.plantId) throw new BadRequestException('Which machine is this row about?');
        await c.query(
          `UPDATE property.fuel_import_row
              SET plant_id=$2, refusal=NULL,
                  state = CASE WHEN issue_date IS NOT NULL AND litres > 0 THEN 'mapped' ELSE 'unmatched' END
            WHERE id=$1`, [id, dto.plantId]);
        /* AND REMEMBERED, where the officer asked for it. Mapping the same
           reference every month is the thing that makes an import feel broken
           even when it works. */
        if (dto?.remember !== false && row.raw_plant_ref) {
          await c.query(
            `INSERT INTO property.plant_ref_map (source_system, external_ref, plant_id, created_by)
             VALUES ($1,$2,$3,$4)
             ON CONFLICT (COALESCE(lower(source_system), ''), lower(external_ref))
             DO UPDATE SET plant_id = EXCLUDED.plant_id`,
            [row.source_system || null, row.raw_plant_ref, dto.plantId, user]);
        }
      } else {
        const iso = dto?.issueDate ? String(dto.issueDate).slice(0, 10) : row.issue_date;
        const l = dto?.litres == null ? row.litres : num(dto.litres);
        if (!iso) throw new BadRequestException('What date was the fuel issued?');
        if (!(num(l) > 0)) throw new BadRequestException('How many litres?');
        await c.query(
          `UPDATE property.fuel_import_row
              SET issue_date=$2, litres=$3, odometer = COALESCE($4, odometer), refusal=NULL,
                  state = CASE WHEN plant_id IS NOT NULL THEN 'mapped' ELSE 'unmatched' END
            WHERE id=$1`,
          [id, iso, round3(l), dto?.odometer == null ? null : round3(dto.odometer)]);
      }
      return this.refreshFuelImportCounts(c, row.import_id);
    });
  }

  private async refreshFuelImportCounts(c: PoolClient, importId: string) {
    const [t] = (await c.query<any>(
      `SELECT count(*)::int AS rows,
              COALESCE(sum(CASE WHEN state IN ('matched','mapped') THEN 1 ELSE 0 END),0)::int AS matched,
              COALESCE(sum(CASE WHEN state = 'unmatched' THEN 1 ELSE 0 END),0)::int AS unmatched,
              COALESCE(sum(CASE WHEN state = 'excluded' THEN 1 ELSE 0 END),0)::int AS excluded,
              COALESCE(sum(CASE WHEN state IN ('matched','mapped') THEN litres ELSE 0 END),0) AS litres
         FROM property.fuel_import_row WHERE import_id=$1`, [importId])).rows;
    await c.query(
      `UPDATE property.fuel_import
          SET row_count=$2, matched_count=$3, unmatched_count=$4, excluded_count=$5, total_litres=$6,
              state = CASE WHEN state IN ('posted','cancelled') THEN state
                           WHEN $4 = 0 THEN 'ready' ELSE 'validating' END
        WHERE id=$1`,
      [importId, num(t.rows), num(t.matched), num(t.unmatched), num(t.excluded), round3(t.litres)]);
    return {
      importId, rows: num(t.rows), matched: num(t.matched), unmatched: num(t.unmatched),
      excluded: num(t.excluded), totalLitres: round3(t.litres),
      ready: num(t.unmatched) === 0,
    };
  }

  /**
   * Post the import: one issue movement per row, a `plant_fuel` row per row so
   * the fuel tax credit sees it, and ONE journal.
   *
   * It refuses while any row is still unrecognised (F267), which is the point of
   * the whole batch shape: a council that posted the rows it understood and
   * dropped the rest would have a fuel figure that is short by whatever the
   * mapping could not resolve, and nothing on screen saying so.
   */
  async postFuelImport(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [imp] = (await c.query<any>(
        `SELECT f.*, l.code AS location_code FROM property.fuel_import f
           JOIN property.stock_location l ON l.id = f.location_id WHERE f.id=$1 FOR UPDATE`, [id])).rows;
      if (!imp) throw new NotFoundException('That fuel import is not there.');
      if (imp.state === 'posted') throw new BadRequestException('That import has already been posted.');
      if (imp.state === 'cancelled') throw new BadRequestException('That import was cancelled.');
      const [{ unmatched }] = (await c.query<any>(
        `SELECT count(*)::int AS unmatched FROM property.fuel_import_row WHERE import_id=$1 AND state='unmatched'`, [id])).rows;
      if (num(unmatched) > 0) {
        throw new BadRequestException(
          `${unmatched} row(s) still name a plant reference this council does not recognise. Map each one to a `
          + 'machine, correct it, or exclude it: posting the rows that matched and dropping the rest would leave the '
          + 'fuel figure short by whatever the mapping could not resolve, with nothing on screen saying so.');
      }
      const rows = (await c.query<any>(
        `SELECT fr.*, p.maintenance_job_id, p.ftc_code_id, p.fuel_type, p.plant_number,
                j.account_id AS job_account_id, j.cost_centre_id AS job_cost_centre_id
           FROM property.fuel_import_row fr
           JOIN property.plant p ON p.id = fr.plant_id
           LEFT JOIN property.job j ON j.id = p.maintenance_job_id
          WHERE fr.import_id=$1 AND fr.state IN ('matched','mapped')
          ORDER BY fr.row_no`, [id])).rows;
      if (!rows.length) throw new BadRequestException('Every row on this import is excluded, so there is nothing to post.');

      const s = await this.settings(c);
      if (!s.inventory_account_id) throw new BadRequestException('The stores inventory account is not set.');

      /* The cost is the TANK'S average at the moment of posting, which is the
         honest figure: the diesel that went into the grader is the diesel that
         was in the tank. */
      const [bal] = (await c.query<any>(
        `SELECT average_cost FROM property.stock_item_location WHERE stock_item_id=$1 AND location_id=$2`,
        [imp.stock_item_id, imp.location_id])).rows;
      const unitCost = round4(bal?.average_cost);

      const debits = new Map<string, { amount: number; jobId: string | null }>();
      const skipped: Array<{ what: string; why: string }> = [];
      const postable: any[] = [];
      for (const r of rows) {
        const account = r.job_account_id
          || await this.expenseAccountFor(c, { itemId: imp.stock_item_id, jobId: r.maintenance_job_id });
        if (!account) {
          skipped.push({ what: `${r.plant_number}, row ${r.row_no}`, why: 'the machine\'s maintenance job names no expense account' });
          continue;
        }
        postable.push({ ...r, account });
        const key = `${account}|${r.maintenance_job_id || ''}`;
        const at = debits.get(key);
        debits.set(key, {
          amount: round2((at?.amount || 0) + round2(num(r.litres) * unitCost)),
          jobId: r.maintenance_job_id || null,
        });
      }
      if (!postable.length) {
        throw new BadRequestException(
          `None of these rows can be posted. ${skipped.map((x) => `${x.what}: ${x.why}`).join('; ')}.`);
      }
      const total = round2([...debits.values()].reduce((t, d) => t + d.amount, 0));
      const glLines: any[] = [
        ...[...debits.entries()].map(([key, d]) => ({
          accountId: key.split('|')[0], debit: d.amount, credit: 0, jobId: d.jobId,
          narration: `Fuel issued, import ${imp.import_number}`,
        })),
        { accountId: s.inventory_account_id, debit: 0, credit: total,
          narration: `Fuel issued from ${imp.location_code}` },
      ];
      const journal = await this.finance.postSubledgerJournal(c, user, {
        date: dto?.date || String(rows[rows.length - 1].issue_date).slice(0, 10),
        narration: `Fuel usage import ${imp.import_number}`,
        source: 'stores',
        lines: glLines,
      });

      let posted = 0;
      for (const r of postable) {
        const mv = await this.move(c, user, {
          itemId: imp.stock_item_id, locationId: imp.location_id, kind: 'issue',
          quantity: -round3(r.litres), unitCost, date: String(r.issue_date).slice(0, 10),
          source: 'fuel_import', fuelImportId: id, jobId: r.maintenance_job_id,
          accountId: r.account, plantId: r.plant_id, journalId: journal.id,
          note: `Fuel to ${r.plant_number}${r.raw_docket ? `, docket ${r.raw_docket}` : ''}`,
        });
        /* AND THE PLANT MODULE'S OWN FUEL RECORD, so the fuel tax credit claim
           and the litres-per-hour figure see it. The litres live in two places
           on purpose and the two are written together here: `stock_movement` is
           the store's account of what left the tank, and `plant_fuel` is the
           machine's account of what went into it. */
        const pf = await c.query<any>(
          `INSERT INTO property.plant_fuel
             (plant_id, issue_date, litres, fuel_type, cost_amount, source, docket_ref, meter_reading,
              ftc_code_id, note, created_by)
           VALUES ($1,$2,$3,$4,$5,'card',$6,$7,$8,$9,$10) RETURNING id`,
          [r.plant_id, String(r.issue_date).slice(0, 10), round3(r.litres), r.fuel_type || null,
            round2(num(r.litres) * unitCost), r.raw_docket || null,
            r.odometer == null ? null : round3(r.odometer), r.ftc_code_id || null,
            `Imported from ${imp.source_system || 'a fuel file'}, import ${imp.import_number}`, user]);
        await c.query(
          `UPDATE property.fuel_import_row SET state='posted', movement_id=$2, plant_fuel_id=$3 WHERE id=$1`,
          [r.id, mv.id, pf.rows[0].id]);
        posted++;
      }
      await c.query(
        `UPDATE property.fuel_import
            SET state='posted', gl_journal_id=$2, posted_at=now(), posted_by=$3,
                posted_count=$4, total_value=$5 WHERE id=$1`,
        [id, journal.id, user, posted, total]);
      return { id, journalNumber: journal.journalNumber, posted, totalValue: total, unitCost, skipped };
    });
  }

  /**
   * The file a fleet system wants back (F269).
   *
   * One row per posted fuel issue, with the plant number, the date, the litres
   * and the meter reading, which is the shape AusFleet and the rest ask for. A
   * CSV rather than an API call, for the reason the agency claim is a CSV: what
   * a portal wants uploaded changes, and a file a council can check in a
   * spreadsheet before it goes does not.
   */
  async fleetExportCsv(council: string, opts: { from?: string; to?: string } = {}): Promise<string> {
    const rows = await this.tenant.query<any>(council,
      `SELECT p.plant_number, p.registration, f.issue_date, f.litres, f.meter_reading, f.docket_ref,
              f.cost_amount, p.charging_basis
         FROM property.plant_fuel f
         JOIN property.plant p ON p.id = f.plant_id
        WHERE ($1::date IS NULL OR f.issue_date >= $1::date)
          AND ($2::date IS NULL OR f.issue_date <= $2::date)
        ORDER BY f.issue_date, p.plant_number`,
      [opts.from || null, opts.to || null]);
    const header = ['Plant', 'Registration', 'Date', 'Litres', 'Meter', 'Meter unit', 'Docket', 'Value'];
    const out = [header.map(csvCell).join(',')];
    for (const r of rows) {
      out.push([
        r.plant_number, r.registration || '', String(r.issue_date).slice(0, 10), num(r.litres),
        r.meter_reading ?? '', r.charging_basis === 'kilometres' ? 'km' : 'hours',
        r.docket_ref || '', round2(r.cost_amount),
      ].map(csvCell).join(','));
    }
    return out.join('\n') + '\n';
  }

  /* =========================================================================
   * 9. VALUATION, RECONCILIATION AND THE STOCK COST FILE (F263, F264, F265)
   * ===================================================================== */

  /**
   * The valuation, and whether it agrees with the general ledger.
   *
   * Three figures from three places, which is the only arrangement in which the
   * answer means anything: the CACHE every screen reads, the MOVEMENT LEDGER it
   * is derived from, and the general ledger ACCOUNT the journals posted to. Two
   * of them agreeing proves nothing; all three agreeing is what F263 asks for.
   */
  async valuation(council: string, opts: { locationId?: string; categoryId?: string } = {}) {
    const byLocation = await this.tenant.query<any>(council,
      `SELECT l.id, l.code, l.name, l.kind,
              count(*) FILTER (WHERE il.on_hand <> 0)::int AS items,
              COALESCE(sum(il.on_hand), 0) AS units,
              COALESCE(sum(il.value_on_hand), 0) AS value
         FROM property.stock_location l
         LEFT JOIN property.stock_item_location il ON il.location_id = l.id
        GROUP BY l.id, l.code, l.name, l.kind, l.sort_order
        ORDER BY l.sort_order, l.code`);
    const byCategory = await this.tenant.query<any>(council,
      `SELECT COALESCE(cat.code, 'NONE') AS code, COALESCE(cat.name, 'No category') AS name,
              count(DISTINCT i.id)::int AS items,
              COALESCE(sum(il.value_on_hand), 0) AS value
         FROM property.stock_item i
         LEFT JOIN property.stock_category cat ON cat.id = i.category_id
         LEFT JOIN property.stock_item_location il ON il.stock_item_id = i.id
        WHERE i.archived_at IS NULL
        GROUP BY 1, 2 ORDER BY 1`);
    const [cache] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(value_on_hand),0) AS v FROM property.stock_item_location`);
    const [ledger] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(value),0) AS v FROM property.stock_movement`);
    const [gl] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.debit - e.credit),0) AS v
         FROM property.gl_entry e
         JOIN property.gl_journal j ON j.id = e.journal_id
        WHERE j.status <> 'draft'
          AND e.account_id = (SELECT inventory_account_id FROM property.stock_settings WHERE id=1)`);
    const cacheValue = round2(cache?.v);
    const movementValue = round2(ledger?.v);
    const glValue = round2(gl?.v);
    return {
      byLocation, byCategory,
      cacheValue, movementValue, glValue,
      /* Both differences, named separately, because they mean different things:
         the first is the cache having drifted from its own ledger (a defect in
         this module), the second is the ledger and the general ledger disagreeing
         (a journal posted or reversed outside this module). */
      cacheVersusMovements: round2(cacheValue - movementValue),
      movementsVersusLedger: round2(movementValue - glValue),
      reconciled: Math.abs(cacheValue - movementValue) < 0.01 && Math.abs(movementValue - glValue) < 0.01,
    };
  }

  /**
   * THE STOCK COST FILE (F264): where what was receipted and what was invoiced
   * disagree.
   *
   * The requirement calls it a "distinct stock cost file report identifying
   * variances between receipted values and invoiced values, supporting clear
   * end-of-month reconciliations", and that is exactly what it is: a receipt put
   * a value on the balance sheet at the price on the docket, the invoice arrived
   * at a different price, and the difference is sitting in the accrual account
   * until somebody clears it.
   */
  async stockCostFile(council: string, opts: { from?: string; to?: string } = {}) {
    const [s] = await this.tenant.query<any>(council, `SELECT variance_warn_percent FROM property.stock_settings WHERE id=1`);
    const warnAt = num(s?.variance_warn_percent ?? 5);
    const rows = await this.tenant.query<any>(council,
      `SELECT rl.id, r.receipt_number AS "receiptNumber", r.receipt_date AS "receiptDate",
              i.item_number AS "itemNumber", i.name AS "itemName", u.code AS "unitCode",
              rl.quantity, rl.unit_cost AS "receiptedUnitCost", rl.invoiced_unit_cost AS "invoicedUnitCost",
              rl.invoiced_at AS "invoicedAt", inv.bill_number AS "billNumber",
              cr.name AS supplier, l.code AS "locationCode"
         FROM property.stock_receipt_line rl
         JOIN property.stock_receipt r ON r.id = rl.receipt_id
         JOIN property.stock_item i ON i.id = rl.stock_item_id
         JOIN property.stock_unit u ON u.id = i.unit_id
         JOIN property.stock_location l ON l.id = r.location_id
         LEFT JOIN property.ap_invoice inv ON inv.id = rl.ap_invoice_id
         LEFT JOIN property.ap_creditor cr ON cr.id = r.creditor_id
        WHERE r.state = 'posted'
          AND ($1::date IS NULL OR r.receipt_date >= $1::date)
          AND ($2::date IS NULL OR r.receipt_date <= $2::date)
        ORDER BY r.receipt_date DESC, i.item_number`,
      [opts.from || null, opts.to || null]);
    const lines = rows.map((r) => {
      const receipted = round2(num(r.quantity) * num(r.receiptedUnitCost));
      const invoiced = r.invoicedUnitCost == null ? null : round2(num(r.quantity) * num(r.invoicedUnitCost));
      const variance = invoiced == null ? null : round2(invoiced - receipted);
      const percent = invoiced == null || receipted === 0 ? null : round2((Number(variance) / receipted) * 100);
      return {
        ...r, receiptedValue: receipted, invoicedValue: invoiced, variance, variancePercent: percent,
        /* Three states, not two. "No invoice yet" is the ordinary state of a
           receipt taken yesterday and is not a variance; it only becomes one
           when it has been sitting there. */
        state: invoiced == null ? 'awaiting_invoice' : (variance === 0 ? 'agreed' : 'variance'),
        material: percent != null && Math.abs(percent) >= warnAt,
      };
    });
    return {
      warnAtPercent: warnAt, lines,
      awaitingInvoice: lines.filter((l) => l.state === 'awaiting_invoice'),
      variances: lines.filter((l) => l.state === 'variance'),
      material: lines.filter((l) => l.material),
      totalReceipted: round2(lines.reduce((t, l) => t + l.receiptedValue, 0)),
      totalInvoiced: round2(lines.reduce((t, l) => t + num(l.invoicedValue), 0)),
      totalVariance: round2(lines.reduce((t, l) => t + num(l.variance), 0)),
    };
  }

  /** Record what the invoice said, which is what the stock cost file compares. */
  async recordInvoicedCost(council: string, user: string | null, dto: any) {
    if (!dto?.receiptLineId) throw new BadRequestException('Which receipt line?');
    const cost = num(dto?.invoicedUnitCost);
    if (!(cost >= 0)) throw new BadRequestException('What did the invoice charge per unit?');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.stock_receipt_line
            SET invoiced_unit_cost=$2, invoiced_at=now(), ap_invoice_id=$3 WHERE id=$1`,
        [dto.receiptLineId, round4(cost), dto?.apInvoiceId || null]);
      if (!r.rowCount) throw new NotFoundException('That receipt line is not there.');
      return { id: dto.receiptLineId, invoicedUnitCost: round4(cost) };
    });
  }

  /**
   * A ZERO-QUANTITY VALUE ADJUSTMENT (F265).
   *
   * The requirement is about clearing rounding anomalies in the stock cost file,
   * and it is the one movement in this module that changes a value without
   * changing a quantity. It needs a reason, it is audited, and it posts a journal
   * like every other value change: an adjustment that moved the valuation without
   * telling the general ledger would break the one thing F263 asks for.
   */
  async revalue(council: string, user: string | null, dto: any) {
    if (!dto?.stockItemId || !dto?.locationId) throw new BadRequestException('Which item, at which location?');
    const amount = round2(dto?.amount);
    if (!(Math.abs(amount) > 0)) {
      throw new BadRequestException('A revaluation of nothing changes nothing. How much is the value out by?');
    }
    const reason = String(dto?.reason || '').trim();
    if (!reason) {
      throw new BadRequestException(
        'A value adjustment needs a reason. It changes the balance sheet without anything physically moving, which '
        + 'is exactly the kind of entry an auditor asks about.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const s = await this.settings(c);
      if (!s.inventory_account_id || !s.write_off_account_id) {
        throw new BadRequestException('The stores inventory and write-off accounts are both needed before a value can be adjusted.');
      }
      const journal = await this.finance.postSubledgerJournal(c, user, {
        date: dto?.date || new Date().toISOString().slice(0, 10),
        narration: `Stores value adjustment: ${reason}`.slice(0, 200),
        source: 'stocktake',
        lines: [
          { accountId: s.inventory_account_id, debit: amount > 0 ? amount : 0, credit: amount < 0 ? -amount : 0, narration: reason.slice(0, 200) },
          { accountId: s.write_off_account_id, debit: amount < 0 ? -amount : 0, credit: amount > 0 ? amount : 0, narration: reason.slice(0, 200) },
        ],
      });
      const mv = await this.move(c, user, {
        itemId: dto.stockItemId, locationId: dto.locationId, kind: 'revalue',
        quantity: 0, unitCost: 0, valueOverride: amount, date: dto?.date,
        source: 'manual', accountId: s.write_off_account_id, journalId: journal.id, note: reason,
      });
      return { id: mv.id, amount, journalNumber: journal.journalNumber };
    });
  }

  /* =========================================================================
   * 10. THE REGISTERS, THE EXPORTS AND THE DASHBOARD
   * ===================================================================== */

  listMovements(council: string, opts: {
    itemId?: string; locationId?: string; jobId?: string; kind?: string; from?: string; to?: string;
  } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.itemId) { params.push(opts.itemId); where.push(`m.stock_item_id = $${params.length}`); }
    if (opts.locationId) { params.push(opts.locationId); where.push(`m.location_id = $${params.length}`); }
    if (opts.jobId) { params.push(opts.jobId); where.push(`m.job_id = $${params.length}`); }
    if (opts.kind) { params.push(opts.kind); where.push(`m.kind = $${params.length}`); }
    if (opts.from) { params.push(opts.from); where.push(`m.movement_date >= $${params.length}::date`); }
    if (opts.to) { params.push(opts.to); where.push(`m.movement_date <= $${params.length}::date`); }
    return this.tenant.query<any>(council,
      `SELECT m.id, m.movement_date AS "movementDate", m.kind, m.quantity, m.unit_cost AS "unitCost", m.value,
              m.source, m.taken_by AS "takenBy", m.note,
              i.item_number AS "itemNumber", i.name AS "itemName", u.code AS "unitCode",
              l.code AS "locationCode", j.job_number AS "jobNumber", j.name AS "jobName",
              ga.code AS "accountCode", gj.journal_number AS "journalNumber",
              p.plant_number AS "plantNumber",
              (SELECT u2.display_name FROM platform.app_user u2 WHERE u2.id = m.created_by) AS "enteredBy"
         FROM property.stock_movement m
         JOIN property.stock_item i ON i.id = m.stock_item_id
         JOIN property.stock_unit u ON u.id = i.unit_id
         JOIN property.stock_location l ON l.id = m.location_id
         LEFT JOIN property.job j ON j.id = m.job_id
         LEFT JOIN property.gl_account ga ON ga.id = m.account_id
         LEFT JOIN property.gl_journal gj ON gj.id = m.gl_journal_id
         LEFT JOIN property.plant p ON p.id = m.plant_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY m.movement_date DESC, m.created_at DESC LIMIT 1000`, params);
  }

  /** The reorder report (F255): what is below a level, and what to order. */
  async reorderReport(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT i.id, i.item_number AS "itemNumber", i.code, i.name, u.code AS "unitCode",
              cat.code AS "categoryCode", i.min_level AS "minLevel", i.safe_level AS "safeLevel",
              i.reorder_quantity AS "reorderQuantity", cr.name AS supplier, i.supplier_code AS "supplierCode",
              COALESCE(sum(il.on_hand), 0) AS "onHand",
              COALESCE(sum(il.value_on_hand), 0) AS "valueOnHand"
         FROM property.stock_item i
         JOIN property.stock_unit u ON u.id = i.unit_id
         LEFT JOIN property.stock_category cat ON cat.id = i.category_id
         LEFT JOIN property.ap_creditor cr ON cr.id = i.creditor_id
         LEFT JOIN property.stock_item_location il ON il.stock_item_id = i.id
        WHERE i.archived_at IS NULL AND i.is_active
          AND (i.min_level IS NOT NULL OR i.safe_level IS NOT NULL)
        GROUP BY i.id, i.item_number, i.code, i.name, u.code, cat.code, i.min_level, i.safe_level,
                 i.reorder_quantity, cr.name, i.supplier_code
        ORDER BY i.item_number`);
    const marked = rows.map((r) => {
      const onHand = num(r.onHand);
      const belowMinimum = r.minLevel != null && onHand < num(r.minLevel);
      const belowSafe = r.safeLevel != null && onHand < num(r.safeLevel);
      return {
        ...r, onHand: round3(onHand), belowMinimum, belowSafe,
        shortfall: belowMinimum ? round3(num(r.minLevel) - onHand) : (belowSafe ? round3(num(r.safeLevel) - onHand) : 0),
        suggestedOrder: r.reorderQuantity != null ? round3(r.reorderQuantity)
          : (belowMinimum ? round3(num(r.minLevel) - onHand) : 0),
      };
    });
    return {
      belowMinimum: marked.filter((r) => r.belowMinimum),
      belowSafe: marked.filter((r) => r.belowSafe && !r.belowMinimum),
      watched: marked.length,
    };
  }

  /** The valuation as a file (F251). One row per item per location, nothing merged. */
  async valuationCsv(council: string): Promise<string> {
    const rows = await this.tenant.query<any>(council,
      `SELECT i.item_number, i.code, i.name, COALESCE(cat.code, '') AS category, u.code AS unit,
              l.code AS location, COALESCE(il.bin, '') AS bin,
              il.on_hand, il.average_cost, il.value_on_hand, i.valuation_method,
              il.last_counted_at
         FROM property.stock_item_location il
         JOIN property.stock_item i ON i.id = il.stock_item_id
         JOIN property.stock_unit u ON u.id = i.unit_id
         JOIN property.stock_location l ON l.id = il.location_id
         LEFT JOIN property.stock_category cat ON cat.id = i.category_id
        WHERE i.archived_at IS NULL
        ORDER BY i.item_number, l.code`);
    const header = ['Item', 'Code', 'Description', 'Category', 'Unit', 'Location', 'Bin',
      'On hand', 'Average cost', 'Value', 'Valuation method', 'Last counted'];
    const out = [header.map(csvCell).join(',')];
    let total = 0;
    for (const r of rows) {
      total = round2(total + num(r.value_on_hand));
      out.push([
        r.item_number, r.code || '', r.name, r.category, r.unit, r.location, r.bin,
        num(r.on_hand), round4(r.average_cost), round2(r.value_on_hand), r.valuation_method,
        r.last_counted_at ? String(r.last_counted_at).slice(0, 10) : '',
      ].map(csvCell).join(','));
    }
    out.push(['', '', '', '', '', '', 'Total', '', '', total, '', ''].map(csvCell).join(','));
    return out.join('\n') + '\n';
  }

  async settingsFor(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT s.inventory_account_id AS "inventoryAccountId", ia.code AS "inventoryAccountCode", ia.name AS "inventoryAccountName",
              s.write_off_account_id AS "writeOffAccountId", wa.code AS "writeOffAccountCode", wa.name AS "writeOffAccountName",
              s.accrual_account_id AS "accrualAccountId", aa.code AS "accrualAccountCode", aa.name AS "accrualAccountName",
              s.held_issue_days AS "heldIssueDays", s.variance_warn_percent AS "varianceWarnPercent",
              s.updated_at AS "updatedAt"
         FROM property.stock_settings s
         LEFT JOIN property.gl_account ia ON ia.id = s.inventory_account_id
         LEFT JOIN property.gl_account wa ON wa.id = s.write_off_account_id
         LEFT JOIN property.gl_account aa ON aa.id = s.accrual_account_id
        WHERE s.id=1`);
    return s || {};
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const warn = dto?.varianceWarnPercent == null ? null : num(dto.varianceWarnPercent);
    if (warn != null && warn < 0) throw new BadRequestException('A variance threshold is a percentage and cannot be negative.');
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.stock_settings
            SET inventory_account_id = COALESCE($1, inventory_account_id),
                write_off_account_id = COALESCE($2, write_off_account_id),
                accrual_account_id   = COALESCE($3, accrual_account_id),
                held_issue_days      = COALESCE($4, held_issue_days),
                variance_warn_percent= COALESCE($5, variance_warn_percent),
                updated_by = $6
          WHERE id = 1`,
        [dto?.inventoryAccountId || null, dto?.writeOffAccountId || null, dto?.accrualAccountId || null,
          dto?.heldIssueDays ?? null, warn, user]);
      /* Read back on the SAME connection: going through the pool reads outside
         this transaction and answers with the row as it was before the save. */
      const [saved] = (await c.query<any>(
        `SELECT s.inventory_account_id AS "inventoryAccountId", ia.code AS "inventoryAccountCode",
                s.write_off_account_id AS "writeOffAccountId", wa.code AS "writeOffAccountCode",
                s.accrual_account_id AS "accrualAccountId", aa.code AS "accrualAccountCode",
                s.held_issue_days AS "heldIssueDays", s.variance_warn_percent AS "varianceWarnPercent",
                s.updated_at AS "updatedAt"
           FROM property.stock_settings s
           LEFT JOIN property.gl_account ia ON ia.id = s.inventory_account_id
           LEFT JOIN property.gl_account wa ON wa.id = s.write_off_account_id
           LEFT JOIN property.gl_account aa ON aa.id = s.accrual_account_id
          WHERE s.id=1`)).rows;
      return saved || {};
    });
  }

  async dashboard(council: string) {
    const [counts] = await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.stock_item WHERE archived_at IS NULL) AS items,
              (SELECT count(*)::int FROM property.stock_item WHERE archived_at IS NOT NULL) AS archived,
              (SELECT count(*)::int FROM property.stock_location WHERE is_active) AS locations,
              (SELECT count(*)::int FROM property.stock_issue WHERE state='open') AS "openIssues",
              (SELECT count(*)::int FROM property.stock_issue WHERE state='posted' AND is_held) AS "heldIssues",
              (SELECT count(*)::int FROM property.stock_receipt WHERE state='open') AS "openReceipts",
              (SELECT count(*)::int FROM property.stocktake WHERE state IN ('open','counted')) AS "openStocktakes",
              (SELECT count(*)::int FROM property.fuel_import WHERE state <> 'posted' AND state <> 'cancelled') AS "openImports",
              (SELECT count(*)::int FROM property.fuel_import_row WHERE state='unmatched') AS "unmatchedFuelRows",
              (SELECT COALESCE(sum(value_on_hand),0) FROM property.stock_item_location) AS "stockValue"`);
    const reorder = await this.reorderReport(council);
    const val = await this.valuation(council);
    const recent = await this.tenant.query<any>(council,
      `SELECT m.kind, m.movement_date AS "movementDate", m.quantity, m.value,
              i.item_number AS "itemNumber", i.name AS "itemName", l.code AS "locationCode",
              j.job_number AS "jobNumber"
         FROM property.stock_movement m
         JOIN property.stock_item i ON i.id = m.stock_item_id
         JOIN property.stock_location l ON l.id = m.location_id
         LEFT JOIN property.job j ON j.id = m.job_id
        ORDER BY m.created_at DESC LIMIT 12`);
    const [issued] = await this.tenant.query<any>(council,
      `SELECT COALESCE(-sum(m.value),0) AS "issuedYearToDate"
         FROM property.stock_movement m
         JOIN property.gl_journal j ON j.id = m.gl_journal_id
        WHERE m.kind IN ('issue','return')
          AND j.financial_year_id = (SELECT id FROM property.financial_year WHERE is_current LIMIT 1)`);
    return {
      ...counts, stockValue: round2(counts?.stockValue),
      issuedYearToDate: round2(issued?.issuedYearToDate),
      belowMinimum: reorder.belowMinimum.length,
      belowSafe: reorder.belowSafe.length,
      lowItems: reorder.belowMinimum.slice(0, 10),
      reconciled: val.reconciled,
      cacheVersusMovements: val.cacheVersusMovements,
      movementsVersusLedger: val.movementsVersusLedger,
      recent,
    };
  }

  /* ---- The pickers the screens need, served by this module ------------------
     For the reason job costing serves its own: a council can have stores on with
     fees or finance off, and a dropdown that 403s is stock nobody can issue. */

  accounts(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, code, name, account_type AS "accountType" FROM property.gl_account
        WHERE is_active AND NOT is_control ORDER BY account_type, sort_order, code`);
  }

  creditors(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, creditor_number AS "creditorNumber", name FROM property.ap_creditor
        WHERE is_active ORDER BY name LIMIT 500`);
  }

  plantForIssue(council: string) {
    return this.tenant.query<any>(council,
      `SELECT p.id, p.plant_number AS "plantNumber", p.name, p.registration,
              p.maintenance_job_id AS "maintenanceJobId"
         FROM property.plant p WHERE p.status NOT IN ('disposed') ORDER BY p.plant_number`);
  }

  /**
   * The jobs an issue can be charged to, served HERE rather than read from the
   * job costing routes.
   *
   * A storeman needs this list and routinely has no job costing permission at
   * all: his job is to hand stock over the counter and code it, not to open a
   * budget. A picker that borrowed the job register's own route would 403 for
   * exactly the person who has to use it, which reads to him as a store that
   * cannot issue anything.
   *
   * Cancelled and completed jobs are left out, because stock cannot be issued
   * to work that is finished, and a planning job is kept IN: a council orders
   * the materials for a job before it starts.
   */
  jobsForIssue(council: string, opts: { q?: string } = {}) {
    const params: any[] = [];
    let filter = '';
    if (opts.q) {
      params.push(`%${opts.q}%`);
      filter = `AND (j.job_number ILIKE $${params.length} OR j.name ILIKE $${params.length} OR COALESCE(j.code,'') ILIKE $${params.length})`;
    }
    return this.tenant.query<any>(council,
      `SELECT j.id, j.job_number AS "jobNumber", j.code, j.name, j.level, j.status,
              ga.code AS "accountCode"
         FROM property.job j
         LEFT JOIN property.gl_account ga ON ga.id = j.account_id
        WHERE j.status IN ('planning','open','on_hold') AND j.archived_at IS NULL ${filter}
        ORDER BY j.job_number LIMIT 500`, params);
  }

  /* ===================== WP11.01 AND WP11.02 =====================
   * A stock receipt raised by a supplier bill line coded to a designated
   * inventory account, inside the bill's own transaction; the designations
   * themselves; and the stock trial balance as at a date. */
  async receiveFromInvoice(c: PoolClient, user: string | null, m: { itemId: string; locationId: string; quantity: number; unitCost: number; date: string; apInvoiceId: string; note?: string }) {
    return this.move(c, user, { itemId: m.itemId, locationId: m.locationId, kind: 'receipt', quantity: m.quantity, unitCost: m.unitCost, date: m.date, source: 'purchase', apInvoiceId: m.apInvoiceId, note: m.note });
  }
  accountRules(council: string) {
    return this.tenant.query(council,
      `SELECT r.id, a.code AS "accountCode", a.name AS "accountName", i.item_number AS "itemNumber", i.name AS "itemName", l.code AS "locationCode", l.name AS "locationName", r.note
         FROM property.inventory_account_rule r JOIN property.gl_account a ON a.id=r.account_id JOIN property.stock_item i ON i.id=r.stock_item_id JOIN property.stock_location l ON l.id=r.location_id ORDER BY a.code`);
  }
  async saveAccountRule(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const acct = (await c.query(`SELECT id FROM property.gl_account WHERE code=$1`, [dto.accountCode])).rows[0];
      if (!acct) throw new BadRequestException('There is no such account.');
      if (!dto.stockItemId || !dto.locationId) throw new BadRequestException('Choose the stock item and the location the account holds.');
      const r = await c.query(`INSERT INTO property.inventory_account_rule (account_id, stock_item_id, location_id, note, created_by) VALUES ($1,$2,$3,$4,$5)
                               ON CONFLICT (account_id) DO UPDATE SET stock_item_id=EXCLUDED.stock_item_id, location_id=EXCLUDED.location_id, note=EXCLUDED.note RETURNING id`,
        [acct.id, dto.stockItemId, dto.locationId, dto.note || null, user]);
      return { id: r.rows[0].id };
    });
  }
  async removeAccountRule(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.inventory_account_rule WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('There is no such designation.');
      return { ok: true };
    });
  }
  /** WP11.02: quantity and value of every item at every location as at a date,
   *  from the movement ledger, with the inventory account's balance beside. */
  async trialBalance(council: string, asAt?: string) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(asAt || '') ? asAt! : new Date().toISOString().slice(0, 10);
    const rows = await this.tenant.query<any>(council,
      `SELECT i.id, i.item_number AS "itemNumber", i.name, l.code AS location, sum(m.quantity) AS quantity, sum(m.value) AS value
         FROM property.stock_movement m JOIN property.stock_item i ON i.id=m.stock_item_id JOIN property.stock_location l ON l.id=m.location_id
        WHERE m.movement_date <= $1 GROUP BY i.id, i.item_number, i.name, l.code HAVING sum(m.quantity) <> 0 OR sum(m.value) <> 0 ORDER BY i.item_number, l.code`, [d]);
    const out = rows.map((r) => ({ ...r, quantity: round3(r.quantity), value: round2(r.value), averageCost: num(r.quantity) ? round4(num(r.value) / num(r.quantity)) : null }));
    const total = round2(out.reduce((t, r) => t + r.value, 0));
    const [gl] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.debit - e.credit),0) AS bal FROM property.gl_entry e JOIN property.gl_journal j ON j.id=e.journal_id
        WHERE e.account_id=(SELECT inventory_account_id FROM property.stock_settings WHERE id=1) AND j.status <> 'draft' AND j.journal_date <= $1`, [d]).catch(() => [{ bal: null }] as any[]);
    const glBalance = gl?.bal == null ? null : round2(gl.bal);
    return { asAt: d, rows: out, total, inventoryAccountBalance: glBalance, difference: glBalance == null ? null : round2(total - glBalance) };
  }
}

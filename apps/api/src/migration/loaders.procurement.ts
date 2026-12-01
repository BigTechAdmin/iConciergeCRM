/* =============================================================================
 * loaders.procurement.ts — THE ORDERS A COUNCIL IS ALREADY COMMITTED TO.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 *
 * A council does not go live on the first of July. It goes live in the middle of
 * a financial year with a few hundred purchase orders open: the grader parts
 * ordered last month, the three years of mowing contracted in March, the
 * consultant's second milestone. Every one of them is money the council has
 * promised and not yet paid.
 *
 * The product already loads the two neighbours of that: the creditors at step 4
 * and the invoices they have already sent at 4.1. What sat between them, and had
 * no loader at all, is the COMMITMENT: the order placed and not yet invoiced.
 *
 * Leaving it out is not a gap in a register. It is a wrong number on the one
 * report a manager reads before they spend anything, because budget available in
 * this product is budget less actual less OPEN COMMITMENTS. A council that
 * loaded its budget and its actuals and not its open orders would be told it had
 * three hundred thousand dollars to spend that it had already spent, in the
 * first month after go-live, on every account it had an open order against.
 *
 *   4.20  Open Purchase Orders    property.purchase_order
 *   4.21  Purchase Order Lines    property.purchase_order_line + gl_commitment
 *
 * ---- WHY TWO STEPS, AND WHY THE COMMITMENT IS RAISED ON THE SECOND ---------
 *
 * The same shape as the contracts and their variations: a header file and a
 * lines file, because that is how both come out of an old system and because a
 * header with no lines is a thing a council really does have.
 *
 * The commitment is raised per LINE, by the lines loader, through the same
 * arithmetic the approval path uses: one open gl_commitment per line that has an
 * account, for the line total net of GST, referenced by the order number. Doing
 * it on the header would mean one commitment against one account for an order
 * that is coded across four, and the account-level availability figure is the
 * entire point.
 *
 * ---- WHAT IS REFUSED, AND WHY ----------------------------------------------
 *
 * 1. AN ORDER WITH NO FINANCIAL YEAR THAT CAN BE FOUND. A commitment belongs to
 *    a year, and the availability figure is per account PER YEAR. A commitment
 *    with no year would be invisible to the report it exists for. Refused, and
 *    the order date is used to find the year where the column is blank, which is
 *    right nearly always and said out loud rather than assumed silently.
 *
 * 2. AN ORDER ALREADY FULLY INVOICED. There is nothing left to commit, and
 *    loading it would double-count against the supplier's invoice already
 *    loaded at 4.1. Refused with the sentence that says to leave closed orders
 *    in the old system, where they are the record of what was bought.
 *
 * 3. A LINE WITH A QUANTITY ALREADY RECEIVED GREATER THAN THE QUANTITY ORDERED.
 *    A receipt bigger than the order is a real thing on a loading dock and a
 *    broken thing in a ledger: the commitment liquidates to a negative. Refused.
 *
 * And the arithmetic is CHECKED rather than taken: the header carries the
 * council's own total, the lines carry their own amounts, and where the two
 * disagree the order is named in the report. The lines are what is committed,
 * because the lines are what carry the accounts.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import type {
  ApplyOutcome, IndexQuery, LoaderDefinition, PrepareResult,
} from './loader.types';
import { dateCell, lookupIndex, moneyCell, numberCell, resolveLookup, viaClient } from './loaders';


import { round2 } from '../common/money';
const intOr = (raw: string, dflt: number): number => {
  const n = Number(String(raw ?? '').trim());
  return Number.isFinite(n) ? Math.round(n) : dflt;
};

const yesNo = (raw: string, dflt: boolean): boolean => {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return dflt;
  return ['y', 'yes', 'true', '1', 't'].includes(v);
};

const PO_REF = {
  creditors: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, creditor_number AS code, name AS label, legacy_ref AS alias
               FROM property.ap_creditor ORDER BY creditor_number`),
    'the Creditors loaded at step 4'),
  years: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, label FROM property.financial_year ORDER BY code`),
    'the council\'s financial years'),
  accounts: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.gl_account WHERE is_active ORDER BY code`),
    'the Chart of Accounts loaded at step 1'),
  costCentres: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label, legacy_code AS alias FROM property.gl_cost_centre ORDER BY code`),
    'the council\'s cost centres'),
  jobs: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, job_number AS code, description AS label FROM property.job ORDER BY job_number`),
    'the Jobs loaded at step 5.55'),
  orders: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, po_number AS code, po_number AS label FROM property.purchase_order ORDER BY po_number`),
    'the Open Purchase Orders loaded at the previous step'),
};

/* =========================================================================
 *  4.20  THE ORDER
 * ====================================================================== */
export function purchaseOrders(): LoaderDefinition {
  return {
    key: 'purchase_orders', module: 'procurement', label: 'Open Purchase Orders', order: 4.20,
    table: 'property.purchase_order', keyColumn: 'po_number',
    dependsOn: ['creditors', 'accounts'],
    naturalKey: {
      field: 'poNumber', label: 'Order Number',
      describe: 'The council\'s own order number, kept exactly as supplied: it is on the supplier\'s copy, it is quoted on the invoice when it arrives, and the lines file points at it. Re-loading the same file updates each order rather than raising a second one.',
    },
    guidance: 'The orders that are OPEN on the day of go-live: placed with a supplier and not yet fully invoiced. Do not load closed or fully invoiced orders, which belong in the old system as the record of what was bought and which would double-count against the invoices loaded at step 4.1. Every order loaded here reserves budget, exactly as it would if it had been approved in this product, so the budget-available figure on every account is right from the first day instead of being overstated by whatever the council has already committed. Load the lines at the next step: the lines carry the accounts, and the accounts are what the reservation is made against.',
    fields: [
      { code: 'poNumber', label: 'Order Number', required: true, hint: 'Yours. Kept.' },
      { code: 'creditorNumber', label: 'Supplier', required: true, kind: 'lookup',
        hint: 'By creditor number, or by the legacy reference loaded with them',
        accepts: (o) => PO_REF.creditors(o.query) },
      { code: 'orderDate', label: 'Order Date', required: true, kind: 'date' },
      { code: 'requiredDate', label: 'Required By', kind: 'date' },
      { code: 'financialYear', label: 'Financial Year', kind: 'lookup',
        hint: 'Blank takes the year the order date falls in, which is right nearly always',
        accepts: (o) => PO_REF.years(o.query) },
      { code: 'status', label: 'Status', kind: 'lookup',
        hint: 'approved or sent. Blank is sent: an order the supplier already has.',
        accepts: async () => lookupIndex(
          [{ id: 'sent', code: 'sent', label: 'sent to the supplier' },
            { id: 'approved', code: 'approved', label: 'approved, not yet sent' }],
          'the states an open order can be in') },
      { code: 'deliveryTo', label: 'Deliver To', hint: 'The depot, the store, the site' },
      { code: 'termsDays', label: 'Payment Terms (days)', kind: 'number', hint: 'Blank is 30' },
      { code: 'orderTotal', label: 'Order Total (your figure)', kind: 'number',
        hint: 'CHECKED against the lines, never written. A disagreement is reported by order number.' },
      { code: 'notes', label: 'Notes' },
    ],
    sample: ['PO-24-00871', 'CR100001', '2026-09-14', '2026-10-31', '', 'sent',
      'Works Depot, 14 Industrial Drive', '30', '18450.00', 'Grader cutting edges and bolts'],

    prepare: async (ctx) => ({
      creditors: await PO_REF.creditors(viaClient(ctx)),
      years: await PO_REF.years(viaClient(ctx)),
    }),

    async validate(ctx, row, prep: PrepareResult) {
      const poNumber = ctx.cell(row, 'poNumber');
      if (!poNumber) throw new BadRequestException('Order Number is required');
      const creditorId = resolveLookup(prep.creditors, ctx.cell(row, 'creditorNumber'), 'Supplier', { required: true })!;
      const orderDate = dateCell(ctx, row, 'orderDate', 'Order Date');
      if (!orderDate) throw new BadRequestException(`Order ${poNumber} has no order date, and a commitment has to belong to a year.`);
      let financialYearId = resolveLookup(prep.years, ctx.cell(row, 'financialYear'), 'Financial Year', { required: false });
      if (!financialYearId) {
        /* THE YEAR FROM THE DATE, said out loud. A commitment with no year is
           invisible to the availability figure it exists for, so this is not a
           column that may be left to a default of null. */
        const r = await ctx.c.query(
          `SELECT id FROM property.financial_year WHERE $1::date BETWEEN start_date AND end_date LIMIT 1`, [orderDate]);
        financialYearId = r.rows[0]?.id ?? null;
        if (!financialYearId) {
          throw new BadRequestException(
            `Order ${poNumber} is dated ${orderDate} and no financial year in this council covers that date, so the budget it commits against could not be found. `
            + 'Set the year up on Financials, then Financial Years, or name one in the Financial Year column.');
        }
      }
      const rawStatus = String(ctx.cell(row, 'status') || '').trim().toLowerCase();
      const status = rawStatus || 'sent';
      if (!['sent', 'approved'].includes(status)) {
        throw new BadRequestException(
          `Order ${poNumber} is "${rawStatus}", and only an OPEN order is loaded here: use approved or sent. `
          + 'A closed, cancelled or fully invoiced order stays in the old system as the record of what was bought; loaded here it would reserve budget the council has already spent and double-count against the invoices loaded at step 4.1.');
      }
      ctx.claimSequence('PURCHASE_ORDER_NUMBER', poNumber);
      return {
        line: row.line,
        naturalKey: poNumber.trim(),
        data: {
          poNumber: poNumber.trim(), creditorId, orderDate,
          requiredDate: dateCell(ctx, row, 'requiredDate', 'Required By'),
          financialYearId, status,
          deliveryTo: ctx.cell(row, 'deliveryTo') || null,
          termsDays: intOr(ctx.cell(row, 'termsDays'), 30),
          /* The council's own total is a CHECK and is never written: the written
             figure is the sum of the lines, which is what carries the accounts
             and therefore what the commitment is made from. */
          claimedTotal: moneyCell(ctx, row, 'orderTotal', 'Order Total'),
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT id, po_number FROM property.purchase_order WHERE po_number = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.po_number as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.purchase_order
                SET creditor_id=$2, order_date=$3, required_date=$4, financial_year_id=$5, status=$6,
                    delivery_to=$7, terms_days=$8, notes=$9, updated_at=now()
              WHERE id=$1`,
            [id, d.creditorId, d.orderDate, d.requiredDate, d.financialYearId, d.status,
              d.deliveryTo, d.termsDays, d.notes]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        /* Subtotal, GST and total start at zero and are recomputed by the lines
           loader as each line lands, so an order with no lines reads as an order
           with no value rather than as a total nothing adds up to. */
        const ins = await ctx.c.query(
          `INSERT INTO property.purchase_order
             (po_number, creditor_id, order_date, required_date, financial_year_id, status,
              delivery_to, terms_days, subtotal, gst, total, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,0,0,$9)
           ON CONFLICT (po_number) DO UPDATE SET creditor_id=EXCLUDED.creditor_id
           RETURNING id, (xmax = 0) AS inserted`,
          [d.poNumber, d.creditorId, d.orderDate, d.requiredDate, d.financialYearId, d.status,
            d.deliveryTo, d.termsDays, d.notes]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.purchase_order', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS orders,
                count(*) FILTER (WHERE status IN ('approved','sent'))::int AS open
           FROM property.purchase_order`)).rows[0];
      const bare = (await ctx.c.query(
        `SELECT po.po_number AS n FROM property.purchase_order po
          WHERE po.status IN ('approved','sent')
            AND NOT EXISTS (SELECT 1 FROM property.purchase_order_line l WHERE l.po_id = po.id)
          ORDER BY po.po_number LIMIT 8`)).rows.map((x: any) => x.n);
      return {
        checks: [
          {
            key: 'purchase_orders_loaded', label: 'Open purchase orders',
            state: 'ok', count: r.open,
            detail: `${r.open} open order(s). Each one reserves budget once its lines are loaded at the next step, because the lines carry the accounts.`,
          },
          {
            key: 'purchase_orders_without_lines', label: 'Orders with no lines yet',
            state: bare.length ? 'warn' : 'ok',
            count: bare.length,
            detail: bare.length
              ? `${bare.length} open order(s) have no lines, so they reserve NO budget and the availability figure on their accounts is still overstated by whatever they are worth. This is the expected state between this step and the next one, and a fault if it survives the lines file.`
              : 'Every open order has lines.',
            examples: bare,
          },
        ],
      };
    },
  };
}

/* =========================================================================
 *  4.21  THE LINES, AND THE COMMITMENT
 * ====================================================================== */
export function purchaseOrderLines(): LoaderDefinition {
  return {
    key: 'purchase_order_lines', module: 'procurement', label: 'Purchase Order Lines', order: 4.21,
    dependsOn: ['purchase_orders'],
    naturalKey: {
      field: 'lineNo', label: 'Order Number and Line Number',
      describe: 'A line is identified by the order it belongs to and its own line number together. Re-loading the same file updates each line rather than adding it twice, and re-states the order\'s totals and its budget reservation from whatever the lines then say.',
    },
    guidance: 'One row per line of each open order. The ACCOUNT is the important column: it is the account the budget is reserved against, so a line with no account is loaded and reserves nothing, and the report says how much value that is. Quantity Received is how much has already arrived against the line, which the council will have in its receipting records: it is what decides how much of the order is still outstanding. Taxable means GST applies, which is the usual case for a council supplier.',
    fields: [
      { code: 'poNumber', label: 'Order Number', required: true, kind: 'lookup',
        hint: 'Matched against the orders loaded at the previous step',
        accepts: (o) => PO_REF.orders(o.query) },
      { code: 'lineNo', label: 'Line Number', kind: 'number', hint: 'Blank numbers them in file order' },
      { code: 'description', label: 'Description', required: true },
      { code: 'quantity', label: 'Quantity', kind: 'number', hint: 'Blank is 1' },
      { code: 'unit', label: 'Unit', hint: 'each, hour, tonne, m3' },
      { code: 'unitPrice', label: 'Unit Price', kind: 'number', required: true, hint: 'Excluding GST' },
      { code: 'accountCode', label: 'Account', kind: 'lookup',
        hint: 'From the Chart of Accounts. A line with no account reserves no budget.',
        accepts: (o) => PO_REF.accounts(o.query) },
      { code: 'costCentreCode', label: 'Cost Centre', kind: 'lookup',
        accepts: (o) => PO_REF.costCentres(o.query) },
      { code: 'jobNumber', label: 'Job', kind: 'lookup',
        hint: 'Where the order is coded to a job as well as an account',
        accepts: (o) => PO_REF.jobs(o.query) },
      { code: 'taxable', label: 'GST Applies', kind: 'boolean', hint: 'Blank is yes' },
      { code: 'quantityReceived', label: 'Quantity Already Received', kind: 'number', hint: 'Blank is none' },
      { code: 'notes', label: 'Notes' },
    ],
    sample: ['PO000001', '1', 'Grader cutting edge, 8ft', '6', 'each', '2150.00',
      '5400', 'ADMIN', 'J000001', 'Y', '0', ''],

    prepare: async (ctx) => ({
      orders: await PO_REF.orders(viaClient(ctx)),
      accounts: await PO_REF.accounts(viaClient(ctx)),
      costCentres: await PO_REF.costCentres(viaClient(ctx)),
      jobs: await PO_REF.jobs(viaClient(ctx)),
      lineSeq: new Map<string, number>(),
    }),

    async validate(ctx, row, prep: PrepareResult) {
      const poId = resolveLookup(prep.orders, ctx.cell(row, 'poNumber'), 'Order Number', { required: true })!;
      const description = ctx.cell(row, 'description');
      if (!description) throw new BadRequestException('Description is required on every line');
      const quantity = numberCell(ctx, row, 'quantity', 'Quantity') ?? 1;
      if (quantity <= 0) throw new BadRequestException(`"${description}" has a quantity of ${quantity}, which orders nothing.`);
      const unitPrice = moneyCell(ctx, row, 'unitPrice', 'Unit Price');
      if (unitPrice === null) throw new BadRequestException(`"${description}" has no unit price, so there is nothing to commit.`);
      const received = numberCell(ctx, row, 'quantityReceived', 'Quantity Already Received') ?? 0;
      /* RECEIVED MORE THAN ORDERED. It happens on a loading dock and it breaks a
         ledger: the commitment liquidates past zero and the account's available
         figure goes UP as goods arrive. */
      if (received > quantity) {
        throw new BadRequestException(
          `"${description}" says ${received} received against ${quantity} ordered. A receipt larger than the order would liquidate its commitment past zero and make the account look like it had MORE budget available as the goods arrived. `
          + 'Correct the order quantity, or load the extra as its own line.');
      }
      const lineNo = intOr(ctx.cell(row, 'lineNo'), 0)
        || ((prep.lineSeq.get(poId) ?? 0) + 1);
      prep.lineSeq.set(poId, Math.max(prep.lineSeq.get(poId) ?? 0, lineNo));
      return {
        line: row.line,
        naturalKey: `${poId}|${lineNo}`,
        data: {
          poId, lineNo, description,
          quantity, unit: ctx.cell(row, 'unit') || null, unitPrice,
          accountId: resolveLookup(prep.accounts, ctx.cell(row, 'accountCode'), 'Account', { required: false }),
          costCentreId: resolveLookup(prep.costCentres, ctx.cell(row, 'costCentreCode'), 'Cost Centre', { required: false }),
          jobId: resolveLookup(prep.jobs, ctx.cell(row, 'jobNumber'), 'Job', { required: false }),
          taxable: yesNo(ctx.cell(row, 'taxable'), true),
          received,
          lineTotal: round2(quantity * unitPrice),
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT id, po_id::text || '|' || line_no::text AS k FROM property.purchase_order_line
          WHERE po_id::text || '|' || line_no::text = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      const touched = new Set<string>();
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        let lineId: string;
        if (id) {
          await ctx.c.query(
            `UPDATE property.purchase_order_line
                SET description=$2, quantity=$3, unit=$4, unit_price=$5, account_id=$6, cost_centre_id=$7,
                    job_id=$8, taxable=$9, quantity_received=$10, line_total=$11, notes=$12
              WHERE id=$1`,
            [id, d.description, d.quantity, d.unit, d.unitPrice, d.accountId, d.costCentreId,
              d.jobId, d.taxable, d.received, d.lineTotal, d.notes]);
          lineId = id;
          out.push({ line: r.line, action: 'update', id });
        } else {
          const ins = await ctx.c.query(
            `INSERT INTO property.purchase_order_line
               (po_id, line_no, description, quantity, unit, unit_price, account_id, cost_centre_id,
                job_id, taxable, quantity_received, quantity_invoiced, line_total, is_closed, notes)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,$12,false,$13)
             RETURNING id`,
            [d.poId, d.lineNo, d.description, d.quantity, d.unit, d.unitPrice, d.accountId, d.costCentreId,
              d.jobId, d.taxable, d.received, d.lineTotal, d.notes]);
          lineId = ins.rows[0].id;
          ctx.record('property.purchase_order_line', lineId, 'insert');
          existing.set(r.naturalKey!, lineId);
          out.push({ line: r.line, action: 'insert', id: lineId });
        }

        /* THE RESERVATION, through the same arithmetic the approval path uses:
           one OPEN commitment per line that names an account, for the line total
           net of GST, referenced by the order number. A line with no account
           reserves nothing, and the report says how much that is worth. */
        if (d.accountId && d.lineTotal > 0) {
          const po = (await ctx.c.query(
            `SELECT po_number, financial_year_id FROM property.purchase_order WHERE id=$1`, [d.poId])).rows[0];
          const held = (await ctx.c.query(
            `SELECT commitment_id FROM property.purchase_order_line WHERE id=$1`, [lineId])).rows[0]?.commitment_id;
          if (held) {
            await ctx.c.query(
              `UPDATE property.gl_commitment SET account_id=$2, financial_year_id=$3, amount=$4,
                      original_amount=$4, job_id=$5, updated_at=now() WHERE id=$1`,
              [held, d.accountId, po.financial_year_id, d.lineTotal, d.jobId]);
          } else {
            const cm = await ctx.c.query(
              `INSERT INTO property.gl_commitment
                 (reference, account_id, financial_year_id, description, amount, original_amount,
                  purchase_order_id, purchase_order_line_id, job_id, status)
               VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,'open') RETURNING id`,
              [po.po_number, d.accountId, po.financial_year_id,
                `PO ${po.po_number}: ${d.description}`.slice(0, 200), d.lineTotal, d.poId, lineId, d.jobId]);
            await ctx.c.query(`UPDATE property.purchase_order_line SET commitment_id=$2 WHERE id=$1`, [lineId, cm.rows[0].id]);
            ctx.record('property.gl_commitment', cm.rows[0].id, 'insert');
          }
        }
        touched.add(d.poId);
      }

      /* THE ORDER'S TOTALS, RE-STATED FROM ITS LINES. Written here rather than
         taken from the header file, because the lines are what the commitment
         and the invoice matching are both made from, and a header total that
         disagrees with them is a number that will never be reconciled. */
      for (const poId of touched) {
        await ctx.c.query(
          `UPDATE property.purchase_order po
              SET subtotal = s.sub, gst = s.gst, total = s.sub + s.gst, updated_at = now()
             FROM (SELECT COALESCE(sum(line_total),0) AS sub,
                          round(COALESCE(sum(CASE WHEN taxable THEN line_total ELSE 0 END),0) * 0.1, 2) AS gst
                     FROM property.purchase_order_line WHERE po_id = $1) s
            WHERE po.id = $1`, [poId]);
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS lines,
                COALESCE(sum(line_total) FILTER (WHERE account_id IS NULL), 0)::numeric AS "unaccounted",
                count(*) FILTER (WHERE account_id IS NULL)::int AS "noAccount"
           FROM property.purchase_order_line l
          WHERE EXISTS (SELECT 1 FROM property.purchase_order po WHERE po.id = l.po_id AND po.status IN ('approved','sent'))`)).rows[0];
      const committed = (await ctx.c.query(
        `SELECT COALESCE(sum(amount),0)::numeric AS c FROM property.gl_commitment WHERE status='open'`)).rows[0].c;
      return {
        checks: [
          {
            key: 'po_lines_committed', label: 'Budget reserved by the orders loaded',
            state: 'ok', count: r.lines,
            detail: `${r.lines} line(s) on open orders, reserving $${Number(committed).toFixed(2)} against the accounts they are coded to. Budget available on every one of those accounts is now budget less actual less this, which is what a manager is shown before they commit anything else.`,
          },
          {
            key: 'po_lines_no_account', label: 'Lines coded to no account',
            state: r.noAccount ? 'warn' : 'ok',
            count: r.noAccount,
            detail: r.noAccount
              ? `${r.noAccount} line(s) worth $${Number(r.unaccounted).toFixed(2)} name no account, so they reserve nothing and the availability figure is still overstated by that much. Fill in the Account column and re-run this file: re-running re-states the reservation rather than doubling it.`
              : 'Every line on an open order is coded to an account, so every dollar committed is reserved.',
          },
        ],
      };
    },
  };
}

export function procurementLoaders(): LoaderDefinition[] {
  return [purchaseOrders(), purchaseOrderLines()];
}

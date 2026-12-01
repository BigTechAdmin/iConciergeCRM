import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';
import { InventoryService } from '../inventory/inventory.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * COUNCIL ENTERPRISE SALES FROM STOCK (build 20a): the bonded liquor store and
 * the treated timber plant.
 *
 * The stock is held in Stores and Inventory, which already receives it from
 * suppliers, counts it and values it. This module sells it: each outlet names
 * the store its stock is in, the council sets and confirms a selling price for
 * each item, and a sale issues the stock out of the store through Stores and
 * Inventory (so the stock on hand, its value and the ledger all move the way
 * any issue moves them) and charges the customer.
 *
 * THE RULES THIS HOLDS TO
 *   - Prices are set before GST; a sale's total is what Accounts Receivable
 *     charges for it, GST included where the item is taxable.
 *   - Nothing is sold at a price the council has not confirmed, and nothing is
 *     sold that the store does not hold (Stores and Inventory refuses a sale
 *     that would take the store below nothing).
 *   - A trade account at the bonded liquor store names the business's current
 *     liquor licence (build 19a). A sale on it is refused while the licence is
 *     not current. Items marked trade only are sold only on a trade account.
 *   - A sale on a trade account waits for the monthly statement, which charges
 *     everything unbilled up to the end of the month on one invoice. A sale
 *     with no account is charged straight away. A credit limit, where the
 *     council sets one, is not passed.
 *   - An order placed for collection is priced when it is made up, and charged
 *     when it is collected. A cancelled order says why.
 *   - A resident sees their own trade accounts, their own sales and statements
 *     and their own orders. The catalogue shows whether an item is in stock,
 *     never how many.
 * ===========================================================================*/

const trim = (v: any, max = 200): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asYmd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? ymd(v) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const monthEnd = (m: string) => { const [y, mm] = m.split('-').map(Number); return ymd(new Date(y, mm, 0)); };
const num = (v: any) => (v == null ? null : Number(v));
const GST_RATE = 0.10;
/** A line's total as Accounts Receivable will charge it: the price before GST, plus GST where taxable. */
const lineTotal = (q: number, price: number, taxable: boolean) => { const amount = r2(q * r2(price)); return r2(amount + (taxable ? r2(amount * GST_RATE) : 0)); };

@Injectable()
export class EnterpriseSalesService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService, private readonly stores: InventoryService) {}

  // ---- outlets and prices -----------------------------------------------------
  async outlets(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT o.code, o.label, o.stock_location_id AS "stockLocationId", l.name AS "storeName", o.needs_liquor_licence AS "needsLiquorLicence",
              o.takes_orders AS "takesOrders", o.statement_terms_days AS "statementTermsDays", o.is_active AS "isActive"
         FROM property.ent_outlet o LEFT JOIN property.stock_location l ON l.id=o.stock_location_id ORDER BY o.label`);
    return rows;
  }
  private async outlet(council: string, code: string) {
    const o = (await this.outlets(council)).find((x: any) => x.code === code);
    if (!o) throw new NotFoundException('That is not one of the council’s enterprises.');
    return o;
  }
  async saveOutlet(council: string, user: string | null, code: string, dto: any) {
    await this.outlet(council, code);
    if (dto?.stockLocationId && !(await this.tenant.query<any>(council, `SELECT 1 FROM property.stock_location WHERE id=$1`, [dto.stockLocationId]))[0]) throw new BadRequestException('That store is not in Stores and Inventory.');
    const terms = dto?.statementTermsDays === '' || dto?.statementTermsDays == null ? null : Math.round(Number(dto.statementTermsDays));
    if (terms != null && (terms < 1 || terms > 120)) throw new BadRequestException('Statement terms are 1 to 120 days.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ent_outlet SET stock_location_id=$2, statement_terms_days=$3, updated_at=now() WHERE code=$1`, [code, dto?.stockLocationId || null, terms]));
    return this.outlet(council, code);
  }
  /** The items held in the outlet's store, with their selling prices. */
  async prices(council: string, code: string) {
    const o = await this.outlet(council, code);
    if (!o.stockLocationId) return [];
    const rows = await this.tenant.query<any>(council,
      `SELECT i.id AS "stockItemId", i.item_number AS "itemNumber", i.name, u.code AS unit, sil.on_hand AS "onHand",
              p.unit_price AS "unitPrice", coalesce(p.taxable, true) AS taxable, coalesce(p.trade_only, false) AS "tradeOnly", p.confirmed_at AS "confirmedAt", coalesce(p.is_active, true) AS "priceActive"
         FROM property.stock_item_location sil JOIN property.stock_item i ON i.id=sil.stock_item_id JOIN property.stock_unit u ON u.id=i.unit_id
         LEFT JOIN property.ent_price p ON p.stock_item_id=i.id AND p.outlet_code=$1
        WHERE sil.location_id=$2 AND i.archived_at IS NULL ORDER BY i.name`, [code, o.stockLocationId]);
    return rows.map((r) => ({ ...r, onHand: Number(r.onHand), unitPrice: num(r.unitPrice), confirmed: !!r.confirmedAt }));
  }
  async savePrice(council: string, user: string | null, code: string, stockItemId: string, dto: any) {
    await this.outlet(council, code);
    const price = dto?.unitPrice === '' || dto?.unitPrice == null ? null : Number(dto.unitPrice);
    if (price != null && (!Number.isFinite(price) || price < 0)) throw new BadRequestException('A price is $0 or more.');
    if (!(await this.tenant.query<any>(council, `SELECT 1 FROM property.stock_item WHERE id=$1`, [stockItemId]))[0]) throw new NotFoundException('That stock item is not in Stores and Inventory.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.ent_price (outlet_code, stock_item_id, unit_price, taxable, trade_only, is_active) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (outlet_code, stock_item_id) DO UPDATE SET unit_price=EXCLUDED.unit_price, taxable=EXCLUDED.taxable, trade_only=EXCLUDED.trade_only, is_active=EXCLUDED.is_active,
         confirmed_at = CASE WHEN property.ent_price.unit_price IS DISTINCT FROM EXCLUDED.unit_price OR property.ent_price.taxable <> EXCLUDED.taxable THEN NULL ELSE property.ent_price.confirmed_at END,
         confirmed_by = CASE WHEN property.ent_price.unit_price IS DISTINCT FROM EXCLUDED.unit_price OR property.ent_price.taxable <> EXCLUDED.taxable THEN NULL ELSE property.ent_price.confirmed_by END, updated_at=now()`,
      [code, stockItemId, price, dto?.taxable !== false, dto?.tradeOnly === true, dto?.isActive !== false]));
    return this.prices(council, code);
  }
  async confirmPrice(council: string, user: string | null, code: string, stockItemId: string) {
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ent_price SET confirmed_at=now(), confirmed_by=$3, updated_at=now() WHERE outlet_code=$1 AND stock_item_id=$2 AND unit_price IS NOT NULL RETURNING id`, [code, stockItemId, user]));
    if (!r.rowCount) throw new BadRequestException('Set the price before confirming it.');
    return this.prices(council, code);
  }

  // ---- trade accounts ---------------------------------------------------------
  private static accCols = `a.id, a.account_number AS "accountNumber", a.outlet_code AS "outletCode", o.label AS outlet, a.customer_id AS "customerId", a.business_name AS "businessName",
    a.liq_licence_id AS "liqLicenceId", l.licence_number AS "licenceNumber", l.status AS "licenceStatus", a.credit_limit AS "creditLimit", a.status, a.status_note AS "statusNote",
    a.applied_in_app AS "appliedInApp", a.opened_on AS "openedOn",
    (SELECT coalesce(sum(s.total),0) FROM property.ent_sale s WHERE s.trade_account_id=a.id AND s.invoice_id IS NULL) AS unbilled`;
  private static accShape(r: any) { return { ...r, creditLimit: num(r.creditLimit), unbilled: Number(r.unbilled), openedOn: asYmd(r.openedOn) }; }
  async listAccounts(council: string, outlet?: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ${EnterpriseSalesService.accCols} FROM property.ent_trade_account a JOIN property.ent_outlet o ON o.code=a.outlet_code LEFT JOIN property.liq_licence l ON l.id=a.liq_licence_id
        WHERE ($1::text IS NULL OR a.outlet_code=$1::text) ORDER BY (a.status='pending') DESC, a.business_name LIMIT 2000`, [outlet || null]);
    return rows.map(EnterpriseSalesService.accShape);
  }
  async getAccount(council: string, id: string) {
    const a = (await this.tenant.query<any>(council, `SELECT ${EnterpriseSalesService.accCols} FROM property.ent_trade_account a JOIN property.ent_outlet o ON o.code=a.outlet_code LEFT JOIN property.liq_licence l ON l.id=a.liq_licence_id WHERE a.id=$1`, [id]))[0];
    if (!a) throw new NotFoundException('That trade account is not there.');
    const sales = await this.tenant.query<any>(council,
      `SELECT s.id, s.sale_number AS "saleNumber", s.sale_date AS "saleDate", s.total, s.statement_month AS "statementMonth", i.invoice_number AS "invoiceNumber"
         FROM property.ent_sale s LEFT JOIN property.ar_invoice i ON i.id=s.invoice_id WHERE s.trade_account_id=$1 ORDER BY s.sale_date DESC, s.created_at DESC LIMIT 500`, [id]);
    return { ...EnterpriseSalesService.accShape(a), sales: sales.map((s: any) => ({ ...s, saleDate: asYmd(s.saleDate), total: Number(s.total), billed: !!s.statementMonth })) };
  }
  /** Open a trade account at the counter, or apply for one from the app (an officer decides). */
  async openAccount(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const o = await this.outlet(council, String(dto?.outletCode || ''));
    const customerId = opts.residentCustomerId || dto?.customerId || null;
    let name = trim(dto?.businessName, 160);
    if (!name && customerId) name = (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [customerId]))[0]?.full_name || null;
    if (!name) throw new BadRequestException('Name the business the account is for.');
    let licenceId: string | null = null;
    if (o.needsLiquorLicence) {
      const lic = (await this.tenant.query<any>(council, `SELECT id, customer_id, status, licence_number FROM property.liq_licence WHERE id::text=$1`, [String(dto?.liqLicenceId || '')]))[0];
      if (!lic) throw new BadRequestException('A trade account at the bonded store names the business’s liquor licence.');
      if (opts.residentCustomerId && lic.customer_id !== opts.residentCustomerId) throw new ForbiddenException('That liquor licence is not one you hold.');
      if (lic.status !== 'current') throw new BadRequestException(`Liquor licence ${lic.licence_number} is ${lic.status}, so it cannot carry a trade account.`);
      licenceId = lic.id;
    }
    const limit = dto?.creditLimit === '' || dto?.creditLimit == null || opts.residentCustomerId ? null : Number(dto.creditLimit);
    if (limit != null && (!Number.isFinite(limit) || limit < 0)) throw new BadRequestException('A credit limit is $0 or more, or blank for none.');
    const openNow = !opts.residentCustomerId;
    const id = await this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(`SELECT meta.next_sequence_value('ENT_ACCOUNT') AS v`)).rows[0].v;
      return (await c.query(`INSERT INTO property.ent_trade_account (account_number, outlet_code, customer_id, business_name, liq_licence_id, credit_limit, status, applied_in_app, opened_on, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [n, o.code, customerId, name, licenceId, limit, openNow ? 'open' : 'pending', !openNow, openNow ? ymd(new Date()) : null, user]).catch((e: any) => {
        if (String(e?.code) === '23505') throw new BadRequestException(`There is already a trade account at the ${o.label.toLowerCase()} for this customer.`);
        throw e;
      })).rows[0].id;
    });
    return this.getAccount(council, id);
  }
  async setAccountStatus(council: string, user: string | null, id: string, dto: any) {
    const a = await this.getAccount(council, id);
    const status = ['open', 'suspended', 'closed', 'refused'].includes(dto?.status) ? dto.status : null;
    if (!status) throw new BadRequestException('Choose open, suspended, closed or refused.');
    if (status === 'refused' && a.status !== 'pending') throw new BadRequestException('Only an application is refused.');
    if (status === 'closed' && a.unbilled > 0) throw new BadRequestException('There are sales on this account not yet on a statement. Run the statement first.');
    const note = trim(dto?.note, 500);
    if (status !== 'open' && !note) throw new BadRequestException('Give the reason. The account holder is told.');
    const limit = dto?.creditLimit === undefined ? a.creditLimit : dto.creditLimit === '' || dto.creditLimit == null ? null : Number(dto.creditLimit);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ent_trade_account SET status=$2, status_note=$3, credit_limit=$4, opened_on = coalesce(opened_on, CASE WHEN $2='open' THEN current_date END), updated_at=now() WHERE id=$1`,
      [id, status, status === 'open' ? null : note, limit]));
    return this.getAccount(council, id);
  }

  // ---- sales ------------------------------------------------------------------
  /** Price lines against the outlet's confirmed price list. */
  private async priceLines(council: string, o: any, lines: any[], onAccount: boolean) {
    if (!Array.isArray(lines) || !lines.length) throw new BadRequestException('Add at least one item.');
    const prices = await this.prices(council, o.code);
    const out: any[] = [];
    for (const l of lines) {
      const q = Number(l?.quantity);
      if (!Number.isFinite(q) || q <= 0) throw new BadRequestException('Each quantity is more than nothing.');
      const p = prices.find((x: any) => x.stockItemId === l?.stockItemId);
      if (!p) throw new BadRequestException(`That item is not held at the ${o.label.toLowerCase()}.`);
      if (!p.priceActive || p.unitPrice == null || !p.confirmed) throw new BadRequestException(`The council has not confirmed a price for ${p.name} yet.`);
      if (p.tradeOnly && !onAccount) throw new BadRequestException(`${p.name} is sold only on a trade account.`);
      out.push({ stockItemId: p.stockItemId, name: p.name, quantity: Math.round(q * 1000) / 1000, unitPrice: p.unitPrice, taxable: p.taxable, lineTotal: lineTotal(Math.round(q * 1000) / 1000, p.unitPrice, p.taxable) });
    }
    return out;
  }
  private async accountForSale(council: string, accountId: string, adding: number) {
    const a = await this.getAccount(council, accountId);
    if (a.status !== 'open') throw new BadRequestException(`Trade account ${a.accountNumber} is ${a.status}${a.statusNote ? `: ${a.statusNote}` : ''}.`);
    if (a.liqLicenceId && a.licenceStatus !== 'current') throw new BadRequestException(`The liquor licence on trade account ${a.accountNumber} is ${a.licenceStatus}, so nothing is sold on it.`);
    if (a.creditLimit != null && a.unbilled + adding > a.creditLimit + 0.005) throw new BadRequestException(`This sale would take trade account ${a.accountNumber} past its credit limit of $${a.creditLimit.toFixed(2)} ($${a.unbilled.toFixed(2)} is already waiting for the statement).`);
    return a;
  }
  /** Take the stock out of the store through Stores and Inventory. */
  private async issueStock(council: string, user: string | null, o: any, lines: any[], ref: string) {
    if (!o.stockLocationId) throw new BadRequestException(`The ${o.label.toLowerCase()} has no store set in Stores and Inventory yet.`);
    const iss: any = await this.stores.saveIssue(council, user, { locationId: o.stockLocationId, takenBy: ref, note: `Sold: ${ref}` });
    for (const l of lines) await this.stores.saveIssueLine(council, user, { issueId: iss.id, stockItemId: l.stockItemId, quantity: -l.quantity, note: ref });
    try { await this.stores.postIssue(council, user, iss.id, {}); }
    catch (e) { await this.tenant.withUser(council, user, (c) => c.query(`DELETE FROM property.stock_issue_line WHERE issue_id=$1`, [iss.id]).then(() => c.query(`DELETE FROM property.stock_issue WHERE id=$1 AND state='open'`, [iss.id]))).catch(() => undefined); throw e; }
    return iss.id as string;
  }
  private async debtorFor(council: string, user: string | null, customerId: string, name: string) {
    let debtor = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [customerId]))[0]?.id;
    if (!debtor) {
      const cust = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]))[0];
      debtor = (await this.ar.saveDebtor(council, user, { name: cust?.full_name || name, email: cust?.email || null, phone: cust?.phone || null, customerId })).id;
    }
    return debtor as string;
  }
  async sell(council: string, user: string | null, outletCode: string, dto: any) {
    const o = await this.outlet(council, outletCode);
    const onAccount = !!dto?.tradeAccountId;
    const lines = await this.priceLines(council, o, dto?.lines, onAccount);
    const total = r2(lines.reduce((t, l) => t + l.lineTotal, 0));
    let acc: any = null, customerId: string | null = null, name: string | null = null;
    if (onAccount) { acc = await this.accountForSale(council, dto.tradeAccountId, total); if (acc.outletCode !== o.code) throw new BadRequestException('That trade account is with another enterprise.'); customerId = acc.customerId; name = acc.businessName; }
    else {
      customerId = dto?.customerId || null;
      if (!customerId) throw new BadRequestException('Choose the customer to charge, or a trade account.');
      name = (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [customerId]))[0]?.full_name || null;
      if (!name) throw new BadRequestException('That customer is not on record.');
    }
    return this.recordSale(council, user, o, lines, total, { acc, customerId, name: name!, orderId: dto?.orderId || null });
  }
  private async recordSale(council: string, user: string | null, o: any, lines: any[], total: number, who: { acc: any; customerId: string | null; name: string; orderId: string | null }) {
    const number = (await this.tenant.query<any>(council, `SELECT meta.next_sequence_value('ENT_SALE') AS v`))[0].v as string;
    const issueId = await this.issueStock(council, user, o, lines, `${o.label} sale ${number}`);
    let invoiceId: string | null = null;
    if (!who.acc && who.customerId && total > 0.005) {
      const debtor = await this.debtorFor(council, user, who.customerId, who.name);
      const inv = await this.ar.createInvoice(council, user, { debtorId: debtor, description: `${o.label} sale ${number}`, lines: lines.map((l) => ({ description: `${l.name} x ${l.quantity}`, quantity: l.quantity, unitPrice: l.unitPrice, taxable: l.taxable })) });
      invoiceId = inv.id;
    }
    const id = await this.tenant.withUser(council, user, async (c) => {
      const s = (await c.query(`INSERT INTO property.ent_sale (sale_number, outlet_code, trade_account_id, customer_id, customer_name, stock_issue_id, total, invoice_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [number, o.code, who.acc?.id || null, who.customerId, who.name, issueId, total, invoiceId, user])).rows[0].id;
      for (const l of lines) await c.query(`INSERT INTO property.ent_sale_line (sale_id, stock_item_id, quantity, unit_price, taxable, line_total) VALUES ($1,$2,$3,$4,$5,$6)`, [s, l.stockItemId, l.quantity, l.unitPrice, l.taxable, l.lineTotal]);
      if (who.orderId) await c.query(`UPDATE property.ent_order SET status='collected', sale_id=$2, updated_at=now() WHERE id=$1`, [who.orderId, s]);
      return s;
    });
    return this.getSale(council, id);
  }
  async listSales(council: string, outlet?: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT s.id, s.sale_number AS "saleNumber", s.outlet_code AS "outletCode", s.customer_name AS "customerName", a.account_number AS "accountNumber", s.sale_date AS "saleDate", s.total,
              s.statement_month AS "statementMonth", (s.invoice_id IS NOT NULL) AS charged
         FROM property.ent_sale s LEFT JOIN property.ent_trade_account a ON a.id=s.trade_account_id WHERE ($1::text IS NULL OR s.outlet_code=$1::text) ORDER BY s.sale_date DESC, s.created_at DESC LIMIT 2000`, [outlet || null]);
    return rows.map((r) => ({ ...r, saleDate: asYmd(r.saleDate), total: Number(r.total) }));
  }
  async getSale(council: string, id: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT s.id, s.sale_number AS "saleNumber", s.outlet_code AS "outletCode", s.trade_account_id AS "tradeAccountId", s.customer_id AS "customerId", s.customer_name AS "customerName",
              s.sale_date AS "saleDate", s.total, s.statement_month AS "statementMonth", s.stock_issue_id AS "stockIssueId", i.invoice_number AS "invoiceNumber", st.issue_number AS "issueNumber"
         FROM property.ent_sale s LEFT JOIN property.ar_invoice i ON i.id=s.invoice_id LEFT JOIN property.stock_issue st ON st.id=s.stock_issue_id WHERE s.id=$1`, [id]))[0];
    if (!s) throw new NotFoundException('That sale is not there.');
    const lines = await this.tenant.query<any>(council, `SELECT l.stock_item_id AS "stockItemId", i.name, l.quantity, l.unit_price AS "unitPrice", l.line_total AS "lineTotal" FROM property.ent_sale_line l JOIN property.stock_item i ON i.id=l.stock_item_id WHERE l.sale_id=$1 ORDER BY i.name`, [id]);
    return { ...s, saleDate: asYmd(s.saleDate), total: Number(s.total), lines: lines.map((l: any) => ({ ...l, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), lineTotal: Number(l.lineTotal) })) };
  }
  /** The monthly statement: everything unbilled on each account up to the month's end, on one invoice. */
  async runStatements(council: string, user: string | null, month: string) {
    if (!/^\d{4}-\d{2}$/.test(String(month || ''))) throw new BadRequestException('Give the month, like 2026-11.');
    const end = monthEnd(month);
    if (end > ymd(new Date()) && month !== ymd(new Date()).slice(0, 7)) throw new BadRequestException('A statement is not run for a month still to come.');
    const accs = await this.tenant.query<any>(council,
      `SELECT DISTINCT a.id FROM property.ent_trade_account a JOIN property.ent_sale s ON s.trade_account_id=a.id AND s.invoice_id IS NULL AND s.sale_date <= $1 ORDER BY a.id`, [end]);
    let invoiced = 0, total = 0;
    for (const { id } of accs) {
      const a = await this.getAccount(council, id);
      const o = await this.outlet(council, a.outletCode);
      const sales = await this.tenant.query<any>(council, `SELECT id, sale_number, sale_date, total FROM property.ent_sale WHERE trade_account_id=$1 AND invoice_id IS NULL AND sale_date <= $2 ORDER BY sale_date, sale_number`, [id, end]);
      const lines = await this.tenant.query<any>(council, `SELECT l.sale_id, l.taxable, l.unit_price, l.quantity, i.name FROM property.ent_sale_line l JOIN property.stock_item i ON i.id=l.stock_item_id WHERE l.sale_id = ANY($1::uuid[])`, [sales.map((s: any) => s.id)]);
      if (!a.customerId) continue;
      const debtor = await this.debtorFor(council, user, a.customerId, a.businessName);
      const dueDate = o.statementTermsDays ? (() => { const [y, m, d] = end.split('-').map(Number); return ymd(new Date(y, m - 1, d + Number(o.statementTermsDays))); })() : undefined;
      const inv = await this.ar.createInvoice(council, user, { debtorId: debtor, description: `${o.label} statement ${month}, trade account ${a.accountNumber}`, dueDate,
        lines: sales.flatMap((s: any) => lines.filter((l: any) => l.sale_id === s.id).map((l: any) => ({ description: `${s.sale_number} ${asYmd(s.sale_date)}: ${l.name} x ${Number(l.quantity)}`, quantity: Number(l.quantity), unitPrice: Number(l.unit_price), taxable: l.taxable }))) });
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ent_sale SET invoice_id=$2, statement_month=$3, updated_at=now() WHERE id = ANY($1::uuid[])`, [sales.map((s: any) => s.id), inv.id, month]));
      invoiced++; total = r2(total + sales.reduce((t: number, s: any) => t + Number(s.total), 0));
    }
    return { month, statements: invoiced, total };
  }

  // ---- orders for collection --------------------------------------------------
  private static ordCols = `o.id, o.order_number AS "orderNumber", o.outlet_code AS "outletCode", t.label AS outlet, o.customer_id AS "customerId", o.trade_account_id AS "tradeAccountId",
    o.customer_name AS "customerName", o.wanted_by AS "wantedBy", o.note, o.status, o.status_note AS "statusNote", o.placed_in_app AS "placedInApp", o.sale_id AS "saleId", o.created_at AS "placedAt"`;
  async listOrders(council: string, status?: string) {
    const rows = await this.tenant.query<any>(council, `SELECT ${EnterpriseSalesService.ordCols} FROM property.ent_order o JOIN property.ent_outlet t ON t.code=o.outlet_code
      WHERE ($1::text IS NULL OR o.status=$1::text) ORDER BY (o.status='placed') DESC, (o.status='ready') DESC, o.wanted_by NULLS LAST, o.created_at LIMIT 2000`, [status && ['placed', 'ready', 'collected', 'cancelled'].includes(status) ? status : null]);
    return rows.map((r) => ({ ...r, wantedBy: asYmd(r.wantedBy) }));
  }
  async getOrder(council: string, id: string) {
    const o = (await this.tenant.query<any>(council, `SELECT ${EnterpriseSalesService.ordCols} FROM property.ent_order o JOIN property.ent_outlet t ON t.code=o.outlet_code WHERE o.id=$1`, [id]))[0];
    if (!o) throw new NotFoundException('That order is not there.');
    const lines = await this.tenant.query<any>(council, `SELECT l.stock_item_id AS "stockItemId", i.name, u.code AS unit, l.quantity, l.unit_price AS "unitPrice", l.line_total AS "lineTotal" FROM property.ent_sale_line l JOIN property.stock_item i ON i.id=l.stock_item_id JOIN property.stock_unit u ON u.id=i.unit_id WHERE l.order_id=$1 ORDER BY i.name`, [id]);
    const ls = lines.map((l: any) => ({ ...l, quantity: Number(l.quantity), unitPrice: num(l.unitPrice), lineTotal: num(l.lineTotal) }));
    return { ...o, wantedBy: asYmd(o.wantedBy), lines: ls, estimate: r2(ls.reduce((t: number, l: any) => t + (l.lineTotal || 0), 0)) };
  }
  async placeOrder(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const o = await this.outlet(council, String(dto?.outletCode || ''));
    if (!o.takesOrders) throw new BadRequestException(`The ${o.label.toLowerCase()} does not take orders for collection.`);
    let acc: any = null;
    if (dto?.tradeAccountId) {
      acc = await this.getAccount(council, dto.tradeAccountId);
      if (opts.residentCustomerId && acc.customerId !== opts.residentCustomerId) throw new ForbiddenException('That trade account is not yours.');
      if (acc.outletCode !== o.code || acc.status !== 'open') throw new BadRequestException('That trade account cannot take this order.');
    }
    const lines = await this.priceLines(council, o, dto?.lines, !!acc);
    const customerId = opts.residentCustomerId || acc?.customerId || dto?.customerId || null;
    let name = acc?.businessName || (opts.residentCustomerId ? null : trim(dto?.customerName, 160));
    if (!name && customerId) name = (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [customerId]))[0]?.full_name || null;
    if (!name || !customerId) throw new BadRequestException('Choose the customer the order is for.');
    const wanted = asYmd(dto?.wantedBy);
    if (wanted && wanted < ymd(new Date())) throw new BadRequestException('The date wanted is today or later.');
    const id = await this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(`SELECT meta.next_sequence_value('ENT_ORDER') AS v`)).rows[0].v;
      const r = (await c.query(`INSERT INTO property.ent_order (order_number, outlet_code, customer_id, trade_account_id, customer_name, wanted_by, note, placed_in_app, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [n, o.code, customerId, acc?.id || null, name, wanted, trim(dto?.note, 1000), !!opts.residentCustomerId, user])).rows[0].id;
      for (const l of lines) await c.query(`INSERT INTO property.ent_sale_line (order_id, stock_item_id, quantity, unit_price, taxable, line_total) VALUES ($1,$2,$3,$4,$5,$6)`, [r, l.stockItemId, l.quantity, l.unitPrice, l.taxable, l.lineTotal]);
      return r;
    });
    return this.getOrder(council, id);
  }
  async orderReady(council: string, user: string | null, id: string, dto: any) {
    const o = await this.getOrder(council, id);
    if (o.status !== 'placed') throw new BadRequestException(`This order is ${o.status}.`);
    const prices = await this.prices(council, o.outletCode);
    for (const l of o.lines) {
      const p = prices.find((x: any) => x.stockItemId === l.stockItemId);
      if (!p || p.onHand < l.quantity) throw new BadRequestException(`The store does not hold ${l.quantity} ${l.unit} of ${l.name}.`);
    }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ent_order SET status='ready', status_note=$2, updated_at=now() WHERE id=$1`, [id, trim(dto?.note, 500)]));
    return this.getOrder(council, id);
  }
  /** Collected: the stock is issued and the order charged at today's confirmed prices. */
  async collect(council: string, user: string | null, id: string) {
    const ord = await this.getOrder(council, id);
    if (ord.status !== 'ready') throw new BadRequestException('Only an order that is ready is collected.');
    const o = await this.outlet(council, ord.outletCode);
    const lines = await this.priceLines(council, o, ord.lines.map((l: any) => ({ stockItemId: l.stockItemId, quantity: l.quantity })), !!ord.tradeAccountId);
    const total = r2(lines.reduce((t, l) => t + l.lineTotal, 0));
    const acc = ord.tradeAccountId ? await this.accountForSale(council, ord.tradeAccountId, total) : null;
    await this.recordSale(council, user, o, lines, total, { acc, customerId: ord.customerId, name: ord.customerName, orderId: id });
    return this.getOrder(council, id);
  }
  async cancelOrder(council: string, user: string | null, id: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const o = await this.getOrder(council, id);
    if (opts.residentCustomerId && o.customerId !== opts.residentCustomerId) throw new ForbiddenException('That order is not yours.');
    if (!['placed', 'ready'].includes(o.status)) throw new BadRequestException(`A ${o.status} order is not cancelled.`);
    if (opts.residentCustomerId && o.status !== 'placed') throw new BadRequestException('The order has been made up. Please call the council to cancel it.');
    const note = opts.residentCustomerId ? 'Cancelled by the customer in the app' : trim(dto?.note, 500);
    if (!note) throw new BadRequestException('Say why the order is cancelled. The customer is told.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ent_order SET status='cancelled', status_note=$2, updated_at=now() WHERE id=$1`, [id, note]));
    return this.getOrder(council, id);
  }

  async dashboard(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.ent_trade_account WHERE status='open') AS accounts,
              (SELECT count(*)::int FROM property.ent_trade_account WHERE status='pending') AS "accountsWaiting",
              (SELECT count(*)::int FROM property.ent_order WHERE status='placed') AS "ordersPlaced",
              (SELECT count(*)::int FROM property.ent_order WHERE status='ready') AS "ordersReady",
              (SELECT coalesce(sum(total),0)::float FROM property.ent_sale WHERE invoice_id IS NULL AND trade_account_id IS NOT NULL) AS unbilled,
              (SELECT count(*)::int FROM property.ent_price WHERE confirmed_at IS NULL AND is_active) AS "unconfirmedPrices",
              (SELECT count(*)::int FROM property.ent_outlet WHERE stock_location_id IS NULL AND is_active) AS "outletsWithoutStore"`))[0];
  }

  // ---- the resident's side ----------------------------------------------------
  /** What an outlet sells to residents: confirmed prices, and whether in stock (never how many). */
  async residentCatalogue(council: string, outletCode: string, customerId: string) {
    const o = await this.outlet(council, outletCode);
    const hasAccount = !!(await this.tenant.query<any>(council, `SELECT 1 FROM property.ent_trade_account WHERE outlet_code=$1 AND customer_id=$2 AND status='open'`, [o.code, customerId]))[0];
    const items = (await this.prices(council, o.code)).filter((p: any) => p.confirmed && p.priceActive && p.unitPrice != null && (!p.tradeOnly || hasAccount));
    return { outlet: { code: o.code, label: o.label, takesOrders: o.takesOrders }, items: items.map((p: any) => ({ stockItemId: p.stockItemId, name: p.name, unit: p.unit, unitPrice: lineTotal(1, p.unitPrice, p.taxable), inStock: p.onHand > 0 })) };
  }
  async residentMine(council: string, customerId: string) {
    const accIds = await this.tenant.query<any>(council, `SELECT id FROM property.ent_trade_account WHERE customer_id=$1 ORDER BY created_at`, [customerId]);
    const accounts: any[] = [];
    for (const { id } of accIds) {
      const a = await this.getAccount(council, id);
      accounts.push({ id: a.id, accountNumber: a.accountNumber, outlet: a.outlet, outletCode: a.outletCode, businessName: a.businessName, licenceNumber: a.licenceNumber, status: a.status,
        statusNote: ['refused', 'suspended', 'closed'].includes(a.status) ? a.statusNote : null, creditLimit: a.creditLimit, unbilled: a.unbilled,
        sales: a.sales.slice(0, 50).map((s: any) => ({ saleNumber: s.saleNumber, saleDate: s.saleDate, total: s.total, statementMonth: s.statementMonth, invoiceNumber: s.invoiceNumber })) });
    }
    const ordIds = await this.tenant.query<any>(council, `SELECT id FROM property.ent_order WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 50`, [customerId]);
    const orders: any[] = [];
    for (const { id } of ordIds) {
      const o = await this.getOrder(council, id);
      orders.push({ id: o.id, orderNumber: o.orderNumber, outlet: o.outlet, status: o.status, statusNote: o.status === 'cancelled' || o.status === 'ready' ? o.statusNote : null, wantedBy: o.wantedBy, estimate: o.estimate,
        lines: o.lines.map((l: any) => ({ name: l.name, unit: l.unit, quantity: l.quantity, lineTotal: l.lineTotal })) });
    }
    const licences = await this.tenant.query<any>(council, `SELECT id, licence_number AS "licenceNumber", premises FROM property.liq_licence WHERE customer_id=$1 AND status='current' ORDER BY licence_number`, [customerId]);
    return { accounts, orders, licences };
  }
}

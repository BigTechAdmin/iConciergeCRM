import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ApService } from '../ap/ap.service';
import { FinanceService } from '../finance/finance.service';
import { buildXlsx } from '../common/xlsx';

/* =============================================================================
 * THE TRUST REGISTER (WP14.01, WP14.05; migration 0345)
 *
 * Money the council holds for somebody else, each holding linked to the person
 * or organisation it belongs to on the name and address register. A holding is
 * held until it is released back, forfeited to the council or transferred, and
 * closing one records how much, when, why and by whom. The database refuses a
 * holding closed without those.
 * ========================================================================== */
const KINDS = ['bond', 'deposit', 'retention', 'security', 'unclaimed', 'other'];
const CLOSE = ['released', 'forfeited', 'transferred'];

@Injectable()
export class TrustService {
  constructor(private readonly tenant: TenantService, private readonly ap: ApService, private readonly finance: FinanceService) {}

  async list(council: string, q: { status?: string; customerId?: string; propertyId?: string }) {
    const st = q.status && ['held', 'released', 'forfeited', 'transferred', 'all'].includes(q.status) ? q.status : 'held';
    const rows = await this.tenant.query<any>(council,
      `SELECT t.id, t.reference, t.kind, t.description, t.amount, t.received_date AS "receivedDate", t.status, t.source,
              t.closed_date AS "closedDate", t.closed_amount AS "closedAmount", t.closed_note AS "closedNote", t.gl_reference AS "glReference",
              t.customer_id AS "customerId", COALESCE(c.full_name, t.holder_name) AS holder, c.customer_number AS "customerRef",
              t.property_id AS "propertyId", p.formatted_address AS address,
              tc.code AS "categoryCode", tc.name AS category, ty.name AS type, t.is_historical AS "isHistorical", t.receipt_reference AS "receiptReference",
              t.refunded_amount AS "refundedAmount", t.interest_amount AS "interestAmount",
              CASE WHEN t.status='held' THEN t.amount + t.interest_amount - t.refunded_amount ELSE 0 END AS balance
         FROM property.trust_holding t
         LEFT JOIN property.trust_category tc ON tc.id=t.category_id LEFT JOIN property.trust_type ty ON ty.id=t.type_id
         LEFT JOIN property.customer c ON c.id=t.customer_id
         LEFT JOIN property.property p ON p.id=t.property_id
        WHERE ($1='all' OR t.status=$1)
          AND ($2::uuid IS NULL OR t.customer_id=$2) AND ($3::uuid IS NULL OR t.property_id=$3)
        ORDER BY t.received_date DESC, t.reference DESC LIMIT 5000`, [st, q.customerId || null, q.propertyId || null]);
    const [tot] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(amount + interest_amount - refunded_amount) FILTER (WHERE status='held'),0) AS held, count(*) FILTER (WHERE status='held')::int AS n FROM property.trust_holding`);
    return { rows, heldTotal: Number(tot.held), heldCount: tot.n };
  }

  async create(council: string, user: string | null, dto: any) {
    const kind = String(dto.kind || 'bond');
    if (!KINDS.includes(kind)) throw new BadRequestException('A holding is a bond, deposit, retention, security, unclaimed money or other.');
    const amount = Number(dto.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Give the amount held.');
    const description = String(dto.description || '').trim();
    if (description.length < 3) throw new BadRequestException('Say what the money is held for.');
    if (!dto.customerId && !String(dto.holderName || '').trim()) throw new BadRequestException('Say whose money it is: pick them from the register, or give a name.');
    if (!dto.receivedDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(dto.receivedDate))) throw new BadRequestException('Give the date the money was received.');
    if (!dto.typeId && !dto.typeCode) throw new BadRequestException('Choose the trust category and type.');
    if (!dto.receiptReference && dto.receiptNow !== true && dto.historical !== true) throw new BadRequestException('Link the receipt that brought the money in, or receipt it here.');
    return this.tenant.withUser(council, user, async (c) => {
      const ty = (await c.query(
        `SELECT ty.id, ty.archived, ty.category_id, tc.archived AS cat_archived, tc.liability_account_code AS liab, tc.name AS cat
           FROM property.trust_type ty JOIN property.trust_category tc ON tc.id=ty.category_id
          WHERE ${dto.typeId ? 'ty.id=$1' : 'ty.code=$1'} ORDER BY tc.archived, ty.archived LIMIT 1`, [dto.typeId || String(dto.typeCode)])).rows[0];
      if (!ty) throw new BadRequestException('There is no such trust type.');
      if (ty.archived || ty.cat_archived) throw new BadRequestException('That trust category or type is archived and takes no new holdings.');
      if (dto.customerId) {
        const [cu] = (await c.query(`SELECT merged_into_id FROM property.customer WHERE id=$1`, [dto.customerId])).rows;
        if (!cu) throw new NotFoundException('That person or organisation is not on the register.');
        if (cu.merged_into_id) throw new BadRequestException('That record was merged into another. Use the one it was merged into.');
      }
      const amt = Math.round(amount * 100) / 100;
      let journalId: string | null = null;
      if (dto.receiptNow === true && dto.historical !== true) {
        const jr = await this.finance.postSubledgerJournal(c, user, { date: dto.receivedDate, narration: `Trust receipt: ${description.slice(0, 80)}`, source: 'trust',
          lines: [{ accountCode: '1100', debit: amt, credit: 0, narration: 'Trust money received' }, { accountCode: ty.liab, debit: 0, credit: amt, narration: `${ty.cat} held in trust` }] });
        journalId = jr.id;
      }
      const r = await c.query(
        `INSERT INTO property.trust_holding (reference, kind, customer_id, holder_name, property_id, description, amount, received_date, gl_reference, created_by,
                                             category_id, type_id, receipt_reference, receipt_journal_id, is_historical, source)
         VALUES ('TR' || lpad(nextval('property.trust_holding_seq')::text, 6, '0'), $1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11,$12,$13,$14,$15)
         RETURNING id, reference`,
        [kind, dto.customerId || null, dto.customerId ? null : String(dto.holderName).trim().slice(0, 200), dto.propertyId || null,
         description.slice(0, 1000), amt, dto.receivedDate, dto.glReference || null, user,
         ty.category_id, ty.id, dto.receiptReference || null, journalId, dto.historical === true, dto.historical === true ? 'historical' : 'manual']);
      return { ...r.rows[0], receiptJournalId: journalId };
    });
  }

  async close(council: string, user: string | null, id: string, dto: any) {
    const status = String(dto.status || '');
    if (!CLOSE.includes(status)) throw new BadRequestException('A holding is released, forfeited or transferred.');
    const note = String(dto.note || '').trim();
    if (note.length < 3) throw new BadRequestException('Say why, so the record shows what became of the money.');
    return this.tenant.withUser(council, user, async (c) => {
      const [t] = (await c.query(`SELECT amount, interest_amount, refunded_amount, status FROM property.trust_holding WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!t) throw new NotFoundException('That holding is not on the trust register.');
      if (t.status !== 'held') throw new BadRequestException('That holding has already been closed.');
      const left = Number(t.amount) + Number(t.interest_amount) - Number(t.refunded_amount);
      if ((await c.query(`SELECT 1 FROM property.trust_refund WHERE holding_id=$1 AND status IN ('requested','confirmed')`, [id])).rowCount) throw new BadRequestException('A refund of this holding is waiting for approval. Approve or decline it first.');
      const amt = dto.amount === undefined || dto.amount === '' ? left : Number(dto.amount);
      if (!Number.isFinite(amt) || amt < 0 || amt > left + 0.001) throw new BadRequestException(`The amount is between nothing and the ${left.toFixed(2)} held.`);
      await c.query(
        `UPDATE property.trust_holding SET status=$2, closed_date=COALESCE($3::date,current_date), closed_amount=$4, closed_note=$5,
                closed_by=$6, updated_at=now() WHERE id=$1`,
        [id, status, dto.date || null, Math.round(amt * 100) / 100, note.slice(0, 1000), user]);
      return { id, status };
    });
  }

  async sync(council: string, user: string | null) {
    return this.tenant.withUser(council, user, async (c) => {
      const [r] = (await c.query(`SELECT property.sync_trust_holdings() AS n`)).rows;
      return { added: Number(r.n) };
    });
  }

  /* ---- Categories and types (WP02.04, WP02.07, WP02.15) --------------------- */
  async categories(council: string) {
    return this.tenant.query(council,
      `SELECT c.id, c.code, c.name, c.liability_account_code AS "liabilityAccountCode", c.interest_account_code AS "interestAccountCode",
              c.held_outside_trust AS "heldOutsideTrust", c.archived,
              COALESCE((SELECT json_agg(json_build_object('id', t.id, 'code', t.code, 'name', t.name, 'archived', t.archived) ORDER BY t.archived, t.name) FROM property.trust_type t WHERE t.category_id=c.id), '[]') AS types,
              (SELECT count(*) FROM property.trust_holding h WHERE h.category_id=c.id)::int AS holdings
         FROM property.trust_category c ORDER BY c.archived, c.name`);
  }

  async saveCategory(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim().toUpperCase(), name = String(dto.name || '').trim();
    if (!code || !name) throw new BadRequestException('A category needs a code and a name.');
    return this.tenant.withUser(council, user, async (c) => {
      for (const k of ['liabilityAccountCode', 'interestAccountCode']) if (dto[k] && !(await c.query(`SELECT 1 FROM property.gl_account WHERE code=$1`, [String(dto[k])])).rowCount) throw new BadRequestException(`There is no account ${dto[k]}.`);
      const archived = dto.archived === true;
      const vals = [code, name, dto.liabilityAccountCode || '2500', dto.interestAccountCode || '5600', !!dto.heldOutsideTrust, archived];
      if (dto.id) {
        const r = await c.query(`UPDATE property.trust_category SET code=$2, name=$3, liability_account_code=$4, interest_account_code=$5, held_outside_trust=$6, archived=$7, archived_at=CASE WHEN $7 THEN COALESCE(archived_at, now()) END WHERE id=$1 RETURNING id`, [dto.id, ...vals]);
        if (!r.rowCount) throw new NotFoundException('There is no such category.');
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.trust_category (code, name, liability_account_code, interest_account_code, held_outside_trust, archived) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (code) DO NOTHING RETURNING id`, vals);
      if (!r.rowCount) throw new BadRequestException(`There is already a category ${code}.`);
      return { id: r.rows[0].id };
    });
  }

  async saveType(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim().toUpperCase(), name = String(dto.name || '').trim();
    if (!dto.categoryId || !code || !name) throw new BadRequestException('A type needs its category, a code and a name.');
    return this.tenant.withUser(council, user, async (c) => {
      const archived = dto.archived === true;
      if (dto.id) {
        const r = await c.query(`UPDATE property.trust_type SET code=$2, name=$3, archived=$4, archived_at=CASE WHEN $4 THEN COALESCE(archived_at, now()) END WHERE id=$1 RETURNING id`, [dto.id, code, name, archived]);
        if (!r.rowCount) throw new NotFoundException('There is no such type.');
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.trust_type (category_id, code, name, archived) VALUES ($1,$2,$3,$4) ON CONFLICT (category_id, code) DO NOTHING RETURNING id`, [dto.categoryId, code, name, archived]);
      if (!r.rowCount) throw new BadRequestException(`That category already has a type ${code}.`);
      return { id: r.rows[0].id };
    });
  }

  /* ---- Historical trust monies (WP02.04, WP02.06) ----------------------------- */
  /** Bring in trust money held from before LGERP: one line per holding, with its
   *  original date and reference. No journal; the ledger already has it. */
  async importHistorical(council: string, user: string | null, dto: any) {
    const lines: any[] = Array.isArray(dto.lines) ? dto.lines : [];
    if (!lines.length) throw new BadRequestException('There are no historical holdings to bring in.');
    let added = 0; const problems: string[] = [];
    for (const [i, l] of lines.entries()) {
      try {
        await this.create(council, user, { ...l, historical: true, glReference: l.originalReference || l.glReference || null });
        added++;
      } catch (e: any) { problems.push(`Line ${i + 1}: ${e?.message || e}`); }
    }
    return { added, problems };
  }

  /* ---- Refunds to a creditor (WP02.05, WP02.06, WP02.24) ---------------------- */
  refunds(council: string, holdingId?: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.refund_number AS "refundNumber", r.holding_id AS "holdingId", h.reference AS "holdingReference", r.amount, r.reason, r.status,
              cr.creditor_number AS "creditorNumber", cr.name AS "creditorName", r.bank_confirmed_method AS "bankConfirmedMethod", r.bank_confirmed_at AS "bankConfirmedAt",
              r.approved_at AS "approvedAt", r.bill_number AS "billNumber", r.decline_reason AS "declineReason", r.requested_at AS "requestedAt"
         FROM property.trust_refund r JOIN property.trust_holding h ON h.id=r.holding_id JOIN property.ap_creditor cr ON cr.id=r.creditor_id
        ${holdingId ? 'WHERE r.holding_id=$1' : ''} ORDER BY r.requested_at DESC LIMIT 500`, holdingId ? [holdingId] : []);
  }

  /** The refund form fills itself: whose money, what is left to refund, and the
   *  creditor already linked to that person, if there is one. */
  async refundDefaults(council: string, holdingId: string) {
    const [h] = await this.tenant.query<any>(council,
      `SELECT h.id, h.reference, h.customer_id, COALESCE(c.full_name, h.holder_name) AS holder,
              concat_ws(', ', c.postal_line1, c.postal_suburb, c.postal_state, c.postal_postcode) AS address,
              h.amount + h.interest_amount - h.refunded_amount
                - COALESCE((SELECT sum(amount) FROM property.trust_refund r WHERE r.holding_id=h.id AND r.status IN ('requested','confirmed')),0) AS refundable, h.status
         FROM property.trust_holding h LEFT JOIN property.customer c ON c.id=h.customer_id WHERE h.id=$1`, [holdingId]);
    if (!h) throw new NotFoundException('That holding is not on the trust register.');
    const creditors = h.customer_id ? await this.tenant.query(council, `SELECT id, creditor_number AS "creditorNumber", name, bank_bsb IS NOT NULL AND bank_account IS NOT NULL AS "hasBank" FROM property.ap_creditor WHERE customer_id=$1 ORDER BY creditor_number`, [h.customer_id]) : [];
    return { holdingId: h.id, reference: h.reference, holder: h.holder, address: h.address || null, refundable: Math.max(0, Math.round(Number(h.refundable) * 100) / 100), status: h.status, creditors };
  }

  async requestRefund(council: string, user: string | null, holdingId: string, dto: any) {
    if (!dto.creditorId) throw new BadRequestException('Choose the creditor the refund is paid to. A payee cannot be typed in.');
    const amount = Math.round(Number(dto.amount) * 100) / 100;
    if (!(amount > 0)) throw new BadRequestException('Enter the amount to refund.');
    return this.tenant.withUser(council, user, async (c) => {
      const h = (await c.query(`SELECT * FROM property.trust_holding WHERE id=$1 FOR UPDATE`, [holdingId])).rows[0];
      if (!h) throw new NotFoundException('That holding is not on the trust register.');
      if (h.status !== 'held') throw new BadRequestException('That holding has been closed.');
      const cr = (await c.query(`SELECT id, bank_bsb, bank_account FROM property.ap_creditor WHERE id=$1`, [dto.creditorId])).rows[0];
      if (!cr) throw new BadRequestException('That creditor is not in accounts payable.');
      if (!cr.bank_bsb || !cr.bank_account) throw new BadRequestException('The creditor has no bank account on record. Add it to the creditor first.');
      const open = Number((await c.query(`SELECT COALESCE(sum(amount),0) AS v FROM property.trust_refund WHERE holding_id=$1 AND status IN ('requested','confirmed')`, [holdingId])).rows[0].v);
      const left = Number(h.amount) + Number(h.interest_amount) - Number(h.refunded_amount) - open;
      if (amount > left + 0.001) throw new BadRequestException(`The refund is more than the ${Math.max(0, left).toFixed(2)} left to refund.`);
      const no = (await c.query(`SELECT meta.next_sequence_value('TRUST_REFUND') AS n`)).rows[0].n;
      const id = (await c.query(`INSERT INTO property.trust_refund (refund_number, holding_id, creditor_id, amount, reason, requested_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [no, holdingId, dto.creditorId, amount, dto.reason || null, user])).rows[0].id;
      return { id, refundNumber: no, amount };
    });
  }

  async confirmRefundBank(council: string, user: string | null, id: string, dto: any) {
    if (!['call_back', 'document', 'in_person'].includes(dto.method)) throw new BadRequestException('Say how the creditor\'s bank details were confirmed: a call back, a document, or in person.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.trust_refund SET status='confirmed', bank_confirmed_method=$2, bank_confirmed_note=$3, bank_confirmed_by=$4, bank_confirmed_at=now() WHERE id=$1 AND status='requested' RETURNING id`, [id, dto.method, dto.note || null, user]);
      if (!r.rowCount) throw new BadRequestException('Only a refund waiting for its bank details to be confirmed can be confirmed.');
      return { id, status: 'confirmed' };
    });
  }

  async approveRefund(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT * FROM property.trust_refund WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new NotFoundException('There is no such refund.');
      if (r.status !== 'confirmed') throw new BadRequestException('A refund is approved once the creditor\'s bank details have been confirmed.');
      if (user && r.requested_by === user) throw new ForbiddenException('A trust refund is approved by somebody other than the person who raised it.');
      const h = (await c.query(`SELECT h.*, tc.liability_account_code AS liab, tc.name AS cat FROM property.trust_holding h LEFT JOIN property.trust_category tc ON tc.id=h.category_id WHERE h.id=$1 FOR UPDATE OF h`, [r.holding_id])).rows[0];
      if (h.status !== 'held') throw new BadRequestException('That holding has been closed.');
      const left = Number(h.amount) + Number(h.interest_amount) - Number(h.refunded_amount);
      if (Number(r.amount) > left + 0.001) throw new BadRequestException(`Only ${left.toFixed(2)} is left to refund.`);
      const bill = await this.ap.createInvoiceTx(c, user, {
        creditorId: r.creditor_id, supplierRef: r.refund_number, description: `Trust refund ${r.refund_number}, ${h.reference}`,
        lines: [{ description: `Refund of ${h.cat || 'trust money'} held, ${h.reference}`, amount: Number(r.amount), taxable: false, expenseAccountCode: h.liab || '2500' }],
      });
      const refunded = Math.round((Number(h.refunded_amount) + Number(r.amount)) * 100) / 100;
      const full = refunded >= left + Number(h.refunded_amount) - 0.001;
      if (full) {
        await c.query(`UPDATE property.trust_holding SET refunded_amount=$2, status='released', closed_date=current_date, closed_amount=$2, closed_note=$3, closed_by=$4, updated_at=now() WHERE id=$1`,
          [h.id, refunded, `Refunded in full through accounts payable (${r.refund_number}, bill ${bill.billNumber})`, user]);
      } else {
        await c.query(`UPDATE property.trust_holding SET refunded_amount=$2, updated_at=now() WHERE id=$1`, [h.id, refunded]);
      }
      await c.query(`UPDATE property.trust_refund SET status='approved', approved_by=$2, approved_at=now(), ap_invoice_id=$3, bill_number=$4 WHERE id=$1`, [id, user, bill.id, bill.billNumber]);
      return { id, status: 'approved', billNumber: bill.billNumber, holdingClosed: full, refunded };
    });
  }

  async declineRefund(council: string, user: string | null, id: string, dto: any) {
    const why = String(dto.reason || '').trim();
    if (!why) throw new BadRequestException('Say why the refund is declined.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.trust_refund SET status='declined', declined_by=$2, declined_at=now(), decline_reason=$3 WHERE id=$1 AND status IN ('requested','confirmed') RETURNING id`, [id, user, why]);
      if (!r.rowCount) throw new BadRequestException('Only a refund not yet approved can be declined.');
      return { id, status: 'declined' };
    });
  }

  /* ---- Interest (WP02.16) ----------------------------------------------------- */
  async postInterest(council: string, user: string | null, holdingId: string, dto: any) {
    const amount = Math.round(Number(dto.amount) * 100) / 100;
    if (!(amount > 0)) throw new BadRequestException('Enter the interest to post.');
    return this.tenant.withUser(council, user, async (c) => {
      const h = (await c.query(`SELECT h.*, tc.liability_account_code AS liab, tc.interest_account_code AS intacct FROM property.trust_holding h LEFT JOIN property.trust_category tc ON tc.id=h.category_id WHERE h.id=$1 FOR UPDATE OF h`, [holdingId])).rows[0];
      if (!h) throw new NotFoundException('That holding is not on the trust register.');
      if (h.status !== 'held') throw new BadRequestException('Interest is posted only on a holding still held.');
      const jr = await this.finance.postSubledgerJournal(c, user, { date: dto.date || undefined, narration: `Interest on trust holding ${h.reference}`, source: 'trust',
        lines: [{ accountCode: h.intacct || '5600', debit: amount, credit: 0, narration: `Interest on ${h.reference}` }, { accountCode: h.liab || '2500', debit: 0, credit: amount, narration: `Interest on ${h.reference}` }] });
      await c.query(`INSERT INTO property.trust_interest (holding_id, amount, rate_percent, period_from, period_to, journal_id, posted_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [holdingId, amount, dto.ratePercent ?? null, dto.periodFrom || null, dto.periodTo || null, jr.id, user]);
      await c.query(`UPDATE property.trust_holding SET interest_amount=interest_amount+$2, updated_at=now() WHERE id=$1`, [holdingId, amount]);
      return { holdingId, interest: amount, journalId: jr.id };
    });
  }

  /* ---- The listing and the reconciliation (WP02.09, WP02.10) ------------------ */
  async listing(council: string, q: { categoryId?: string; status?: string }) {
    const rows = await this.tenant.query<any>(council,
      `SELECT h.reference, tc.name AS category, ty.name AS type, tc.held_outside_trust AS outside, COALESCE(c.full_name, h.holder_name) AS holder, h.description,
              h.received_date AS received, h.amount, h.interest_amount AS interest, h.refunded_amount AS refunded, h.status,
              CASE WHEN h.status='held' THEN h.amount + h.interest_amount - h.refunded_amount ELSE 0 END AS balance, h.is_historical AS historical,
              h.receipt_reference AS receipt
         FROM property.trust_holding h LEFT JOIN property.trust_category tc ON tc.id=h.category_id LEFT JOIN property.trust_type ty ON ty.id=h.type_id
         LEFT JOIN property.customer c ON c.id=h.customer_id
        WHERE ($1::uuid IS NULL OR h.category_id=$1) AND ($2::text IS NULL OR $2='all' OR h.status=$2)
        ORDER BY tc.name, ty.name, h.received_date, h.reference`, [q.categoryId || null, q.status || 'all']);
    const sum = (k: string, f: (r: any) => boolean = () => true) => Math.round(rows.filter(f).reduce((t, r) => t + Number(r[k] || 0), 0) * 100) / 100;
    return { rows, totals: { held: sum('balance'), inTrust: sum('balance', (r) => !r.outside), outsideTrust: sum('balance', (r) => r.outside), count: rows.length } };
  }

  async listingXlsx(council: string, q: { categoryId?: string; status?: string }) {
    const l = await this.listing(council, q);
    return buildXlsx([{ name: 'Trust listing', columns: ['Reference', 'Category', 'Type', 'Held outside trust', 'Whose money', 'Description', 'Received', 'Amount', 'Interest', 'Refunded', 'Status', 'Balance held', 'Historical', 'Receipt'].map((h) => ({ header: h })),
      rows: [...l.rows.map((r) => [r.reference, r.category, r.type, r.outside ? 'Yes' : 'No', r.holder, r.description, String(r.received).slice(0, 10), Number(r.amount), Number(r.interest), Number(r.refunded), r.status, Number(r.balance), r.historical ? 'Yes' : 'No', r.receipt]),
        [], ['Total held', null, null, null, null, null, null, null, null, null, null, l.totals.held], ['In trust', null, null, null, null, null, null, null, null, null, null, l.totals.inTrust], ['Restricted, held outside trust', null, null, null, null, null, null, null, null, null, null, l.totals.outsideTrust]] }]);
  }

  /** The trust trial balance: each category's register balance against the
   *  ledger account it is held in. Categories sharing an account are compared
   *  together, because the ledger cannot tell them apart. */
  async reconciliation(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT tc.liability_account_code AS account, string_agg(DISTINCT tc.name, ', ' ORDER BY tc.name) AS categories,
              COALESCE(sum(CASE WHEN h.status='held' THEN h.amount + h.interest_amount - h.refunded_amount END),0) AS register,
              count(h.id) FILTER (WHERE h.status='held')::int AS holdings
         FROM property.trust_category tc LEFT JOIN property.trust_holding h ON h.category_id=tc.id
        GROUP BY tc.liability_account_code ORDER BY tc.liability_account_code`);
    const out: any[] = [];
    for (const r of rows) {
      const [g] = await this.tenant.query<any>(council,
        `SELECT a.name, COALESCE(sum(e.credit),0) - COALESCE(sum(e.debit),0) AS bal FROM property.gl_account a
           LEFT JOIN property.gl_entry e ON e.account_id=a.id LEFT JOIN property.gl_journal j ON j.id=e.journal_id
          WHERE a.code=$1 AND (j.id IS NULL OR j.status <> 'draft') GROUP BY a.name`, [r.account]);
      const ledger = Math.round(Number(g?.bal || 0) * 100) / 100, register = Math.round(Number(r.register) * 100) / 100;
      out.push({ account: r.account, accountName: g?.name || null, categories: r.categories, holdings: r.holdings, register, ledger, difference: Math.round((ledger - register) * 100) / 100 });
    }
    return { accounts: out, reconciled: out.every((x) => x.difference === 0) };
  }
}

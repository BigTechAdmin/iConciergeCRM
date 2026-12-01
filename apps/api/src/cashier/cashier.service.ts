import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RatesService } from '../rates/rates.service';
import { ArService } from '../ar/ar.service';
import { LinklyService } from '../eftpos/linkly.service';

import { round2 } from '../common/money';
/* =============================================================================
 * THE CASHIER (M08 WP07.06, WP07.07, WP07.08; migration 0376)
 *
 * SINGLE SIGN-ON. There is no start of day: the first counter receipt an
 * officer takes, in rates, receivables or the payments register, opens their
 * session at their counter, and every counter receipt they take is tagged to
 * it by the database.
 *
 * SINGLE CLOSE-OFF. One step: the officer enters what they counted for each
 * tender; the session records what the receipts say for each, the difference,
 * and who closed it. The next receipt opens a new session.
 *
 * THE END OF DAY REPORT. A day's receipts by location and by receipting type
 * (rates, receivables, fees and other), with tenders; receipts that arrive by
 * other channels (BPAY, Australia Post, online) are shown as their own line.
 *
 * ONE TRANSACTION, SEVERAL RECEIPTS. A customer paying rates on one
 * assessment and an invoice in the same tender gets one receipt in each
 * module, tied together by a counter transaction reference.
 * ========================================================================== */
const TENDERS = ['cash', 'cheque', 'eftpos', 'card', 'money_order', 'other'];
/* Build 58: the end of day also lists counter receipts taken by receipt type. */

@Injectable()
export class CashierService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService, private readonly ar: ArService, private readonly eftpos: LinklyService) {}

  /** What the receipts in a session say, by tender and by type. */
  private async expected(council: string, sessionId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT 'Rates' AS type, tender_type AS tender, sum(amount) AS amount, count(*)::int AS n FROM property.rate_receipt WHERE cashier_session_id=$1 AND status<>'reversed' AND counter_receipt_id IS NULL GROUP BY tender_type
       UNION ALL
       SELECT 'Receivables', method, sum(-amount), count(*)::int FROM property.ar_transaction WHERE cashier_session_id=$1 AND txn_type='receipt' AND counter_receipt_id IS NULL GROUP BY method
       UNION ALL
       SELECT 'Fees and other', method, sum(amount + CASE WHEN action='payment' THEN COALESCE(surcharge_amount,0) ELSE 0 END), count(*)::int FROM property.payment_transaction WHERE cashier_session_id=$1 AND status='approved' GROUP BY method
       UNION ALL
       /* Build 58: counter receipts by receipt type, by tender, less change given from cash. */
       SELECT 'Counter receipts', t.tender, sum(t.amount), count(DISTINCT cr.id)::int FROM property.counter_receipt_tender t JOIN property.counter_receipt cr ON cr.id=t.receipt_id WHERE cr.cashier_session_id=$1 AND cr.status='issued' GROUP BY t.tender
       UNION ALL
       SELECT 'Counter receipts', 'cash', -sum(change_given), 0 FROM property.counter_receipt WHERE cashier_session_id=$1 AND status='issued' HAVING sum(change_given) > 0`, [sessionId]);
    const byTender: Record<string, number> = {}; const byType: Record<string, number> = {}; let receipts = 0;
    for (const r of rows) { const t = TENDERS.includes(r.tender) ? r.tender : 'other'; byTender[t] = round2((byTender[t] || 0) + Number(r.amount)); byType[r.type] = round2((byType[r.type] || 0) + Number(r.amount)); receipts += r.n; }
    return { byTender, byType, receipts, total: round2(Object.values(byTender).reduce((a, b) => a + b, 0)) };
  }

  async mySession(council: string, user: string | null) {
    if (!user) throw new BadRequestException('Sign in to see your session.');
    const [s] = await this.tenant.query<any>(council,
      `SELECT s.id, s.opened_at AS "openedAt", l.name AS location FROM property.cashier_session s JOIN property.cashier_location l ON l.id=s.location_id WHERE s.user_id=$1 AND s.status='open'`, [user]);
    if (!s) return { open: false };
    return { open: true, ...s, ...(await this.expected(council, s.id)) };
  }

  async close(council: string, user: string | null, dto: any) {
    if (!user) throw new BadRequestException('Sign in to close off.');
    const counted: Record<string, number> = {};
    for (const t of TENDERS) if (dto?.counted?.[t] != null && dto.counted[t] !== '') { const v = Number(dto.counted[t]); if (!(v >= 0)) throw new BadRequestException(`The ${t} counted cannot be negative.`); counted[t] = round2(v); }
    const [s] = await this.tenant.query<any>(council, `SELECT id FROM property.cashier_session WHERE user_id=$1 AND status='open'`, [user]);
    if (!s) throw new BadRequestException('You have no open session to close. A session opens with your first counter receipt.');
    const exp = await this.expected(council, s.id);
    const tenders = new Set([...Object.keys(exp.byTender), ...Object.keys(counted)]);
    const lines = [...tenders].map((t) => ({ tender: t, expected: exp.byTender[t] || 0, counted: counted[t] ?? 0, difference: round2((counted[t] ?? 0) - (exp.byTender[t] || 0)) }));
    const variance = round2(lines.reduce((a, l) => a + l.difference, 0));
    if (Math.abs(variance) > 0.004 && !String(dto?.note || '').trim()) throw new BadRequestException(`The count is ${variance > 0 ? 'over' : 'short'} by ${Math.abs(variance).toFixed(2)}. Say why before closing off.`);
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.cashier_session SET status='closed', closed_at=now(), counted=$2, expected=$3, variance=$4, close_note=$5 WHERE id=$1 AND status='open'`,
      [s.id, JSON.stringify(counted), JSON.stringify(exp.byTender), variance, dto?.note || null]));
    return { id: s.id, lines, variance, receipts: exp.receipts, byType: exp.byType };
  }

  sessions(council: string, q: { date?: string }) {
    const date = q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : new Date().toISOString().slice(0, 10);
    return this.tenant.query(council,
      `SELECT s.id, u.display_name AS cashier, l.name AS location, s.opened_at AS "openedAt", s.closed_at AS "closedAt", s.status, s.variance, s.close_note AS "closeNote", s.counted, s.expected
         FROM property.cashier_session s JOIN property.cashier_location l ON l.id=s.location_id LEFT JOIN platform.app_user u ON u.id=s.user_id
        WHERE s.opened_at::date = $1::date ORDER BY s.opened_at`, [date]);
  }

  /** A day's receipts by location and type, with tenders (WP07.07). */
  async endOfDay(council: string, q: { date?: string; locationId?: string }) {
    const date = q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : new Date().toISOString().slice(0, 10);
    const rows = await this.tenant.query<any>(council,
      `WITH r AS (
         SELECT COALESCE(l.name, 'Other channels') AS location, s.location_id, 'Rates' AS type, COALESCE(rr.tender_type, 'other') AS tender, rr.amount AS amount
           FROM property.rate_receipt rr LEFT JOIN property.cashier_session s ON s.id=rr.cashier_session_id LEFT JOIN property.cashier_location l ON l.id=s.location_id
          WHERE rr.receipt_date = $1::date AND rr.status<>'reversed' AND rr.counter_receipt_id IS NULL
         UNION ALL
         SELECT COALESCE(l.name, 'Other channels'), s.location_id, 'Receivables', COALESCE(t.method, 'other'), -t.amount
           FROM property.ar_transaction t LEFT JOIN property.cashier_session s ON s.id=t.cashier_session_id LEFT JOIN property.cashier_location l ON l.id=s.location_id
          WHERE t.txn_type='receipt' AND t.txn_date = $1::date AND t.counter_receipt_id IS NULL
         UNION ALL
         SELECT COALESCE(l.name, 'Other channels'), s.location_id, 'Fees and other', COALESCE(p.method, 'other'), p.amount
           FROM property.payment_transaction p LEFT JOIN property.cashier_session s ON s.id=p.cashier_session_id LEFT JOIN property.cashier_location l ON l.id=s.location_id
          WHERE p.status='approved' AND p.created_at::date = $1::date
         UNION ALL
         /* Build 58: counter receipts by receipt type, by tender, less change given from cash. */
         SELECT COALESCE(l.name, 'Other channels'), cr.location_id, 'Counter receipts', t.tender, t.amount
           FROM property.counter_receipt_tender t JOIN property.counter_receipt cr ON cr.id=t.receipt_id LEFT JOIN property.cashier_location l ON l.id=cr.location_id
          WHERE cr.status='issued' AND cr.receipt_date = $1::date
         UNION ALL
         SELECT COALESCE(l.name, 'Other channels'), cr.location_id, 'Counter receipts', 'cash', -cr.change_given
           FROM property.counter_receipt cr LEFT JOIN property.cashier_location l ON l.id=cr.location_id
          WHERE cr.status='issued' AND cr.receipt_date = $1::date AND cr.change_given > 0)
       SELECT location, type, tender, count(*)::int AS receipts, sum(amount) AS amount FROM r
        WHERE ($2::uuid IS NULL OR location_id = $2::uuid) GROUP BY location, type, tender ORDER BY location, type, tender`, [date, q.locationId || null]);
    const out = rows.map((r) => ({ location: r.location, type: r.type, tender: r.tender, receipts: r.receipts, amount: round2(r.amount) }));
    const byLocation = new Map<string, number>();
    for (const r of out) byLocation.set(r.location, round2((byLocation.get(r.location) || 0) + r.amount));
    return { date, rows: out, byLocation: [...byLocation.entries()].map(([location, amount]) => ({ location, amount })), total: round2(out.reduce((a, r) => a + r.amount, 0)) };
  }

  /* ---- Locations ------------------------------------------------------------- */
  locations(council: string) {
    return this.tenant.query(council, `SELECT id, code, name, is_active AS "isActive" FROM property.cashier_location ORDER BY name`);
  }
  async saveLocation(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim().toUpperCase(), name = String(dto.name || '').trim();
    if (!code || !name) throw new BadRequestException('A counter needs a code and a name.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = dto.id
        ? await c.query(`UPDATE property.cashier_location SET code=$2, name=$3, is_active=$4 WHERE id=$1 RETURNING id`, [dto.id, code, name, dto.isActive !== false])
        : await c.query(`INSERT INTO property.cashier_location (code, name) VALUES ($1,$2) ON CONFLICT (code) DO NOTHING RETURNING id`, [code, name]);
      if (!r.rowCount) throw new BadRequestException('That counter could not be saved; the code may already be used.');
      return { id: r.rows[0].id };
    });
  }
  async assign(council: string, user: string | null, dto: any) {
    if (!dto.userId || !dto.locationId) throw new BadRequestException('Choose the officer and the counter.');
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`INSERT INTO property.cashier_assignment (user_id, location_id) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET location_id=EXCLUDED.location_id`, [dto.userId, dto.locationId]);
      return { userId: dto.userId, locationId: dto.locationId };
    });
  }

  /* ---- One tender, several receipts (WP07.08) ---------------------------------- */
  async split(council: string, user: string | null, dto: any) {
    const tender = ['cash', 'cheque', 'eftpos', 'money_order'].includes(dto.tenderType) ? dto.tenderType : null;
    if (!tender) throw new BadRequestException('Choose how the customer paid: cash, cheque, EFTPOS or money order.');
    const lines: any[] = Array.isArray(dto.lines) ? dto.lines.filter((l: any) => Number(l.amount) > 0) : [];
    // A payment taken on the PIN pad through Linkly (BR-23) can pay one thing
    // or several; a split by hand still needs two.
    const viaTerminal = !!dto.eftposTransactionId;
    if (viaTerminal && tender !== 'eftpos') throw new BadRequestException('A PIN pad payment is receipted as EFTPOS.');
    if (lines.length < (viaTerminal ? 1 : 2)) throw new BadRequestException(viaTerminal ? 'Say what the EFTPOS payment is paying.' : 'A split needs at least two things being paid.');
    const total = round2(lines.reduce((a, l) => a + Number(l.amount), 0));
    if (viaTerminal) await this.eftpos.checkClaimable(council, dto.eftposTransactionId, total);
    if (dto.tendered != null && round2(dto.tendered) + 0.001 < total) throw new BadRequestException(`The customer tendered ${round2(dto.tendered).toFixed(2)}, less than the ${total.toFixed(2)} being paid.`);
    /* Every line is checked before anything is receipted, so a split never stops half way. */
    for (const l of lines) {
      if (l.kind === 'rates') { if (!(await this.tenant.query(council, `SELECT 1 FROM property.rate_assessment WHERE id=$1`, [l.assessmentId])).length) throw new BadRequestException('One of the assessments is not on the register.'); }
      else if (l.kind === 'ar') {
        if (!(await this.tenant.query(council, `SELECT 1 FROM property.ar_debtor WHERE id=$1`, [l.debtorId])).length) throw new BadRequestException('One of the debtors is not on the register.');
        if (l.invoiceId && !(await this.tenant.query(council, `SELECT 1 FROM property.ar_invoice WHERE id=$1 AND debtor_id=$2 AND status<>'cancelled'`, [l.invoiceId, l.debtorId])).length) throw new BadRequestException('An invoice in the split is not that debtor\'s.');
      } else throw new BadRequestException('Each line pays rates or a debtor\'s invoice.');
    }
    const group = (await this.tenant.query<any>(council, `SELECT gen_random_uuid() AS g`))[0].g;
    // Claimed before any receipt is written: the claim is the one step that can
    // lose a race (two cashiers, one approval), and losing it writes nothing.
    if (viaTerminal) dto.reference = await this.eftpos.claim(council, user, dto.eftposTransactionId, total, group);
    const receipts: any[] = [];
    for (const l of lines) {
      if (l.kind === 'rates') {
        const r = await this.rates.createReceipt(council, user, { assessmentId: l.assessmentId, amount: Number(l.amount), tenderType: tender, reference: dto.reference || null, notes: `Part of counter transaction ${String(group).slice(0, 8)}` });
        await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.rate_receipt SET counter_transaction=$2 WHERE id=$1`, [r.id, group]));
        receipts.push({ kind: 'rates', receiptNumber: r.receiptNumber, amount: Number(l.amount) });
      } else {
        const r = await this.ar.createReceipt(council, user, { debtorId: l.debtorId, amount: Number(l.amount), method: tender, reference: dto.reference || undefined, allocations: l.invoiceId ? [{ invoiceId: l.invoiceId, amount: Number(l.amount) }] : undefined });
        await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ar_transaction SET counter_transaction=$2 WHERE id=$1`, [r.id, group]));
        receipts.push({ kind: 'ar', receiptNumber: r.receiptNumber, amount: Number(l.amount) });
      }
    }
    return { counterTransaction: group, tender, total, change: dto.tendered != null ? round2(Number(dto.tendered) - total) : 0, receipts };
  }
}

import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';
import { InfringementsService } from './infringements.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * ADJUSTMENTS ON APPROVAL, AND PROSECUTIONS (WP13.10, WP13.11, WP13.12;
 * migration 0410)
 * ========================================================================== */
const esc = (s: any) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[ch]);
const day = (v: any) => (v ? new Date(v).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
const time = (v: any) => (v ? new Date(v).toLocaleString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

@Injectable()
export class ProsecutionsService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService, private readonly inf: InfringementsService) {}

  private async event(c: any, id: string, kind: string, detail: string, userId: string | null) {
    await c.query(`INSERT INTO property.infringement_event (infringement_id, kind, detail, officer_id) VALUES ($1,$2,$3,$4)`, [id, kind, detail, userId]);
  }

  /* ---- WP13.10: withdrawal, write-off and reduction, on approval --------------- */
  async requestAdjustment(council: string, userId: string | null, infringementId: string, dto: any) {
    const kind = String(dto?.kind || '');
    if (!['withdraw', 'write_off', 'reduce'].includes(kind)) throw new BadRequestException('Ask to withdraw the notice, write off what is owing, or reduce it.');
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('Give the reason. It goes to the person who decides it, and stays on the notice.');
    const [i] = await this.tenant.query<any>(council,
      `SELECT i.notice_number, i.status, COALESCE(fc.balance, i.amount, 0) AS owing FROM property.infringement i LEFT JOIN property.fee_charge fc ON fc.id=i.fee_charge_id WHERE i.id=$1`, [infringementId]);
    if (!i) throw new NotFoundException('That penalty notice is not in the register.');
    if (['withdrawn', 'paid'].includes(i.status)) throw new ConflictException(`${i.notice_number} is ${i.status}.`);
    let amount: number | null = null;
    if (kind === 'reduce') {
      amount = r2(dto.amount);
      if (!(amount > 0) || amount >= Number(i.owing)) throw new BadRequestException(`A reduction is more than nothing and less than the $${Number(i.owing).toFixed(2)} owing. To clear it all, ask for a write-off.`);
    }
    return this.tenant.withUser(council, userId, async (c) => {
      if ((await c.query(`SELECT 1 FROM property.infringement_adjustment WHERE infringement_id=$1 AND status='pending'`, [infringementId])).rowCount) {
        throw new ConflictException(`There is already a request waiting on ${i.notice_number}. It is decided before another is made.`);
      }
      const r = await c.query(`INSERT INTO property.infringement_adjustment (infringement_id, kind, amount, reason, requested_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [infringementId, kind, amount, reason, userId]);
      await this.event(c, infringementId, 'adjustment_requested', `${kind.replace('_', ' ')}${amount ? ` of $${amount.toFixed(2)}` : ''} asked for: ${reason}`, userId);
      return { id: r.rows[0].id, status: 'pending' };
    });
  }

  adjustments(council: string, q: any = {}) {
    return this.tenant.query(council,
      `SELECT a.id, a.infringement_id AS "infringementId", i.notice_number AS "noticeNumber", a.kind, a.amount, a.reason, a.status,
              ru.display_name AS "requestedBy", a.requested_at AS "requestedAt", du.display_name AS "decidedBy", a.decided_at AS "decidedAt", a.decision_note AS "decisionNote"
         FROM property.infringement_adjustment a JOIN property.infringement i ON i.id=a.infringement_id
         LEFT JOIN platform.app_user ru ON ru.id=a.requested_by LEFT JOIN platform.app_user du ON du.id=a.decided_by
        WHERE ($1::text IS NULL OR a.status=$1) AND ($2::uuid IS NULL OR a.infringement_id=$2::uuid) ORDER BY a.requested_at DESC LIMIT 500`, [q.status || null, q.infringementId || null]);
  }

  async decideAdjustment(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const approve = dto?.decision === 'approve';
    if (!approve && dto?.decision !== 'decline') throw new BadRequestException('Approve or decline the request.');
    const note = String(dto?.note || '').trim();
    if (!approve && !note) throw new BadRequestException('Say why it is declined.');
    const [a] = await this.tenant.query<any>(council, `SELECT a.*, i.notice_number, i.fee_charge_id FROM property.infringement_adjustment a JOIN property.infringement i ON i.id=a.infringement_id WHERE a.id=$1`, [id]);
    if (!a) throw new NotFoundException('That request does not exist.');
    if (a.status !== 'pending') throw new ConflictException('That request has already been decided.');
    if (a.requested_by && a.requested_by === userId) throw new ForbiddenException('Somebody other than the officer who asked decides it.');
    if (approve && a.kind === 'withdraw') {
      await this.inf.withdraw(council, userId, officerName, a.infringement_id, { reason: `${a.reason} (approved request)` });
    }
    return this.tenant.withUser(council, userId, async (c) => {
      if (approve && a.kind !== 'withdraw' && a.fee_charge_id) {
        const fc = (await c.query(`SELECT balance, discount_amount FROM property.fee_charge WHERE id=$1 FOR UPDATE`, [a.fee_charge_id])).rows[0];
        const cut = a.kind === 'write_off' ? Number(fc?.balance || 0) : Math.min(Number(a.amount), Number(fc?.balance || 0));
        await c.query(`UPDATE property.fee_charge SET balance=balance-$2, discount_amount=COALESCE(discount_amount,0)+$2,
                              status=CASE WHEN balance-$2 <= 0.004 THEN 'waived' ELSE status END, waiver_reason=CASE WHEN balance-$2 <= 0.004 THEN $3 ELSE waiver_reason END, updated_at=now() WHERE id=$1`,
          [a.fee_charge_id, r2(cut), a.reason]);
        await this.event(c, a.infringement_id, a.kind === 'write_off' ? 'written_off' : 'reduced', `$${r2(cut).toFixed(2)} ${a.kind === 'write_off' ? 'written off' : 'taken off'}: ${a.reason}`, userId);
      }
      await c.query(`UPDATE property.infringement_adjustment SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1`, [id, approve ? 'approved' : 'declined', userId, note || null]);
      await this.event(c, a.infringement_id, 'adjustment_decided', `${a.kind.replace('_', ' ')} ${approve ? 'approved' : 'declined'}${note ? `: ${note}` : ''}`, userId);
      return { id, status: approve ? 'approved' : 'declined' };
    });
  }

  /* ---- WP13.11 and WP13.12: prosecutions -------------------------------------- */
  async list(council: string, q: any = {}) {
    return this.tenant.query(council,
      `SELECT p.id, p.matter_number AS "matterNumber", p.defendant_name AS "defendantName", p.charge_text AS "chargeText", p.court, p.hearing_at AS "hearingAt",
              p.status, p.fine_amount AS "fineAmount", p.costs_amount AS "costsAmount", i.notice_number AS "noticeNumber", p.ar_invoice_id AS "invoiceId"
         FROM property.prosecution p LEFT JOIN property.infringement i ON i.id=p.infringement_id
        WHERE ($1::text IS NULL OR p.status=$1) ORDER BY p.created_at DESC LIMIT 500`, [q.status || null]);
  }

  async get(council: string, id: string) {
    const [p] = await this.tenant.query<any>(council,
      `SELECT p.*, i.notice_number, o.code AS offence_code, o.short_title AS offence_title, o.legislation, o.clause
         FROM property.prosecution p LEFT JOIN property.infringement i ON i.id=p.infringement_id LEFT JOIN property.offence o ON o.id=p.offence_id WHERE p.id=$1`, [id]);
    if (!p) throw new NotFoundException('That matter does not exist.');
    return {
      id: p.id, matterNumber: p.matter_number, infringementId: p.infringement_id, noticeNumber: p.notice_number, customerId: p.customer_id,
      defendantName: p.defendant_name, defendantAddress: p.defendant_address, offenceCode: p.offence_code, offenceTitle: p.offence_title,
      legislation: p.legislation, clause: p.clause, chargeText: p.charge_text, offenceAt: p.offence_at, locationText: p.location_text,
      informantName: p.informant_name, court: p.court, hearingAt: p.hearing_at, facts: p.facts, status: p.status, plea: p.plea, outcome: p.outcome,
      fineAmount: p.fine_amount == null ? null : Number(p.fine_amount), costsAmount: p.costs_amount == null ? null : Number(p.costs_amount),
      otherOrders: p.other_orders, decidedOn: p.decided_on, invoiceId: p.ar_invoice_id,
    };
  }

  /** Open a matter, from a notice (whose details it takes) or from scratch. */
  async save(council: string, userId: string | null, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      let base: any = {};
      if (!dto.id && dto.infringementId) {
        const i = (await c.query(
          `SELECT i.*, o.short_title, o.legislation, o.clause FROM property.infringement i JOIN property.offence o ON o.id=i.offence_id WHERE i.id=$1`, [dto.infringementId])).rows[0];
        if (!i) throw new NotFoundException('That penalty notice is not in the register.');
        if ((await c.query(`SELECT 1 FROM property.prosecution WHERE infringement_id=$1 AND status <> 'withdrawn'`, [dto.infringementId])).rowCount) throw new ConflictException(`${i.notice_number} already has a prosecution open.`);
        base = { customerId: i.customer_id, defendantName: i.recipient_name, defendantAddress: i.recipient_address, offenceId: i.offence_id,
          chargeText: `${i.short_title}, contrary to ${[i.clause, i.legislation].filter(Boolean).join(' of the ')}`, offenceAt: i.offence_at, locationText: i.location_text, informantName: i.officer_name };
      }
      const d = { ...base, ...Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined && v !== '')) } as any;
      if (!String(d.defendantName || '').trim()) throw new BadRequestException('Name the defendant.');
      if (!String(d.chargeText || '').trim()) throw new BadRequestException('State the charge.');
      if (d.status && !['preparing', 'filed', 'heard', 'withdrawn'].includes(d.status)) throw new BadRequestException('The matter is preparing, filed, heard or withdrawn. It is finalised by recording the court\'s decision.');
      const vals = [d.customerId || null, d.defendantName, d.defendantAddress || null, d.offenceId || null, d.chargeText, d.offenceAt || null, d.locationText || null, d.informantName || null, d.court || null, d.hearingAt || null, d.facts || null, d.plea || null];
      if (dto.id) {
        const cur = (await c.query(`SELECT status FROM property.prosecution WHERE id=$1`, [dto.id])).rows[0];
        if (!cur) throw new NotFoundException('That matter does not exist.');
        if (cur.status === 'finalised') throw new ConflictException('The court has decided this matter; it is not changed now.');
        await c.query(`UPDATE property.prosecution SET customer_id=$2, defendant_name=$3, defendant_address=$4, offence_id=$5, charge_text=$6, offence_at=$7, location_text=$8, informant_name=$9, court=$10, hearing_at=$11, facts=$12, plea=$13, status=COALESCE($14,status), updated_at=now() WHERE id=$1`,
          [dto.id, ...vals, d.status || null]);
        return { id: dto.id };
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('PROSECUTION_NUMBER') AS n`)).rows[0].n;
      const r = await c.query(`INSERT INTO property.prosecution (matter_number, infringement_id, customer_id, defendant_name, defendant_address, offence_id, charge_text, offence_at, location_text, informant_name, court, hearing_at, facts, plea, created_by)
                               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`, [num, dto.infringementId || null, ...vals, userId]);
      if (dto.infringementId) await this.event(c, dto.infringementId, 'prosecution', `Prosecution ${num} opened`, userId);
      return { id: r.rows[0].id, matterNumber: num };
    });
  }

  /** WP13.11: the court attendance notice and the statement of material facts,
   *  as printable pages built from the matter. Layouts are proposals for the
   *  council's lawyers to confirm. */
  async document(council: string, id: string, kind: string) {
    const p = await this.get(council, id);
    const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`).catch(() => [] as any[]);
    const councilName = cn?.name || 'The Council';
    const head = (title: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)} ${esc(p.matterNumber)}</title><style>body{font-family:Arial,sans-serif;max-width:760px;margin:24px auto;color:#111}h1{font-size:20px}table{border-collapse:collapse;width:100%}td{padding:6px;border-bottom:1px solid #ddd;vertical-align:top}td:first-child{width:32%;font-weight:bold}.n{color:#666;font-size:12px}</style></head><body><div class="n">${esc(councilName)}, matter ${esc(p.matterNumber)}</div>`;
    if (kind === 'court-attendance-notice') {
      return `${head('Court attendance notice')}<h1>Court attendance notice</h1><table>
        <tr><td>Defendant</td><td>${esc(p.defendantName)}<br>${esc(p.defendantAddress || '')}</td></tr>
        <tr><td>Charge</td><td>${esc(p.chargeText)}</td></tr>
        <tr><td>Offence date and place</td><td>${esc(time(p.offenceAt))}${p.locationText ? `, ${esc(p.locationText)}` : ''}</td></tr>
        <tr><td>Informant</td><td>${esc(p.informantName || '')}, on behalf of ${esc(councilName)}</td></tr>
        <tr><td>Court</td><td>${esc(p.court || 'To be listed')}</td></tr>
        <tr><td>First appearance</td><td>${esc(time(p.hearingAt) || 'To be listed')}</td></tr>
        ${p.noticeNumber ? `<tr><td>Penalty notice</td><td>${esc(p.noticeNumber)}, which the defendant elected to have dealt with by a court</td></tr>` : ''}
        </table><p>You are required to attend the court named above at the date and time shown. If you do not attend, the matter may be dealt with in your absence.</p></body></html>`;
    }
    if (kind === 'statement-of-facts') {
      const [i] = p.infringementId ? await this.tenant.query<any>(council, `SELECT vehicle_make, vehicle_model, plate, issued_at, served_at, service_method FROM property.infringement WHERE id=$1`, [p.infringementId]) : [null];
      const events = p.infringementId ? await this.tenant.query<any>(council, `SELECT kind, detail, created_at FROM property.infringement_event WHERE infringement_id=$1 ORDER BY created_at`, [p.infringementId]) : [];
      const facts: string[] = [];
      facts.push(`The informant, ${p.informantName || 'an authorised officer'}, is an authorised officer of ${councilName}.`);
      facts.push(`At ${time(p.offenceAt) || 'the time stated in the charge'}${p.locationText ? `, at ${p.locationText}` : ''}, the defendant, ${p.defendantName}, ${p.offenceTitle ? `committed the offence of ${p.offenceTitle.toLowerCase()}` : 'committed the offence charged'}.`);
      if (i?.plate) facts.push(`The vehicle concerned was ${[i.vehicle_make, i.vehicle_model].filter(Boolean).join(' ')} registration ${i.plate}.`);
      if (p.noticeNumber) facts.push(`Penalty notice ${p.noticeNumber} was issued on ${day(i?.issued_at)}${i?.served_at ? ` and served on ${day(i.served_at)}${i.service_method ? ` by ${String(i.service_method).replace('_', ' ')}` : ''}` : ''}. The defendant elected to have the matter dealt with by a court.`);
      if (p.facts) for (const f of String(p.facts).split(/\n+/).map((x) => x.trim()).filter(Boolean)) facts.push(f);
      return `${head('Statement of material facts')}<h1>Statement of material facts</h1><p><b>${esc(p.defendantName)}</b>, charged with ${esc(p.chargeText)}</p><ol>${facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ol>
        ${events.length ? `<h2 style="font-size:15px">Record of the notice</h2><table>${events.map((e: any) => `<tr><td>${esc(day(e.created_at))}</td><td>${esc(String(e.kind).replace(/_/g, ' '))}${e.detail ? `: ${esc(e.detail)}` : ''}</td></tr>`).join('')}</table>` : ''}</body></html>`;
    }
    throw new BadRequestException('The documents are the court attendance notice and the statement of material facts.');
  }

  /** WP13.12: the court's decision, and an invoice for the fine and costs. */
  async recordOutcome(council: string, userId: string | null, id: string, dto: any) {
    const p = await this.get(council, id);
    if (p.status === 'finalised') throw new ConflictException('The court\'s decision on this matter is already recorded.');
    const outcome = String(dto?.outcome || '').trim();
    if (!outcome) throw new BadRequestException('Record what the court decided: convicted, dismissed, withdrawn, a section 10, and so on.');
    const fine = r2(dto.fineAmount), costs = r2(dto.costsAmount);
    if (fine < 0 || costs < 0) throw new BadRequestException('The fine and costs are amounts, not below nothing.');
    const decidedOn = /^\d{4}-\d{2}-\d{2}$/.test(dto.decidedOn || '') ? dto.decidedOn : new Date().toISOString().slice(0, 10);
    let invoiceId: string | null = null;
    if (fine + costs > 0) {
      if (!p.customerId) throw new BadRequestException('The defendant is not linked to a customer record, so there is nobody to invoice. Link the customer first.');
      const debtor = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [p.customerId]))[0]?.id
        || (await (async () => { const cu = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [p.customerId]))[0]; return (await this.ar.saveDebtor(council, userId, { name: cu?.full_name || p.defendantName, email: cu?.email || null, phone: cu?.phone || null, customerId: p.customerId })).id; })());
      const lines: any[] = [];
      if (fine > 0) lines.push({ description: `Fine awarded by ${p.court || 'the court'}, ${p.matterNumber}`, quantity: 1, unitPrice: fine, taxable: false, revenueAccountCode: '4300' });
      if (costs > 0) lines.push({ description: `Costs awarded to the council, ${p.matterNumber}`, quantity: 1, unitPrice: costs, taxable: false, revenueAccountCode: '4300' });
      const inv: any = await this.ar.createInvoice(council, userId, { debtorId: debtor, description: `Court outcome ${p.matterNumber}: ${p.chargeText}`.slice(0, 200), lines });
      invoiceId = inv.id;
    }
    await this.tenant.withUser(council, userId, (c) => c.query(
      `UPDATE property.prosecution SET status='finalised', outcome=$2, fine_amount=$3, costs_amount=$4, other_orders=$5, decided_on=$6::date, ar_invoice_id=$7, plea=COALESCE($8, plea), updated_at=now() WHERE id=$1`,
      [id, outcome, fine || null, costs || null, dto.otherOrders || null, decidedOn, invoiceId, dto.plea || null]));
    return { id, status: 'finalised', invoiceId, owed: r2(fine + costs) };
  }
}

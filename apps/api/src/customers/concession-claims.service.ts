import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { NotificationsService } from '../notifications/notifications.service';

/* =============================================================================
 * A RESIDENT'S PENSIONER CONCESSION CLAIM (migration 0453).
 *
 * The resident gives the card; staff check it and decide. Approving sets the
 * customer's pensioner flag, which only staff could ever set, so nothing about
 * who may grant a concession has changed: what has changed is that the resident
 * can now actually ask, with the details the council needs to check.
 *
 * Privacy: every resident read and write is scoped to the signed-in resident's
 * own customer_id, and the card number goes back to the resident masked to its
 * last four characters. Staff see it in full, because checking it is their job.
 * ===========================================================================*/

export const CONCESSION_CARDS: Record<string, { label: string; pattern: RegExp; example: string; expiry: boolean }> = {
  // Services Australia prints the Customer Reference Number: nine digits and a
  // letter. DVA issues Pensioner Concession Cards on the same terms.
  pensioner_concession: { label: 'Pensioner Concession Card', pattern: /^\d{9}[A-Z]$/, example: '123456789A', expiry: true },
  // A DVA Gold Card carries the veteran's DVA file number: a state letter, up to
  // two more letters and digits, and sometimes a trailing letter. Gold Cards for
  // TPI, EDA and war widows usually have no expiry date.
  dva_gold: { label: 'DVA Gold Card (TPI, EDA or war widow)', pattern: /^[NVQSWT][A-Z]{0,3}\d{2,6}[A-Z]?$/, example: 'NX123456', expiry: false },
};

const mask = (n: string | null) => (n ? `${'•'.repeat(Math.max(0, n.length - 4))}${n.slice(-4)}` : null);
const ymd = (d: any) => (d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null);

@Injectable()
export class ConcessionClaimsService {
  constructor(private readonly tenant: TenantService, private readonly notifications: NotificationsService) {}

  /** The card types a resident can choose, with what each number looks like. */
  cardTypes() {
    return Object.entries(CONCESSION_CARDS).map(([code, c]) => ({ code, label: c.label, example: c.example, hasExpiry: c.expiry }));
  }

  private row(r: any, forResident: boolean) {
    return {
      id: r.id,
      status: r.status,
      cardType: r.card_type,
      cardLabel: CONCESSION_CARDS[r.card_type]?.label || r.card_type,
      cardNumber: forResident ? mask(r.card_number) : r.card_number,
      holderName: r.holder_name,
      cardExpiry: ymd(r.card_expiry),
      propertyId: r.property_id,
      propertyAddress: r.address || null,
      submittedAt: r.submitted_at,
      decidedAt: r.decided_at,
      decisionNote: r.decision_note,
      ...(forResident ? {} : { customerId: r.customer_id, customerName: r.customer_name, customerNumber: r.customer_number, decidedBy: r.decided_by_name || null }),
    };
  }

  private static readonly SELECT = `
    SELECT k.*, pp.formatted_address AS address, cu.full_name AS customer_name, cu.customer_number,
           (SELECT u.display_name FROM platform.app_user u WHERE u.id = k.decided_by) AS decided_by_name
      FROM property.concession_claim k
      LEFT JOIN property.property pp ON pp.id = k.property_id
      LEFT JOIN property.customer cu ON cu.id = k.customer_id`;

  // ---- The resident --------------------------------------------------------

  /** Where the signed-in resident stands: the flag, and their latest claim. */
  async forResident(council: string, customerId: string) {
    if (!customerId) throw new ForbiddenException('Sign in to see your concession');
    const cu = (await this.tenant.query<any>(council, `SELECT is_pensioner FROM property.customer WHERE id = $1`, [customerId]))[0];
    const r = (await this.tenant.query<any>(council, `${ConcessionClaimsService.SELECT} WHERE k.customer_id = $1 ORDER BY k.submitted_at DESC LIMIT 1`, [customerId]))[0];
    return { isPensioner: !!cu?.is_pensioner, claim: r ? this.row(r, true) : null, cardTypes: this.cardTypes() };
  }

  /** The resident sends their card for the council to check. */
  async submit(council: string, customerId: string, b: any) {
    if (!customerId) throw new ForbiddenException('Sign in to apply');
    const type = String(b?.cardType || '');
    const card = CONCESSION_CARDS[type];
    if (!card) throw new BadRequestException('Choose the card you hold.');
    const number = String(b?.cardNumber || '').toUpperCase().replace(/[\s-]/g, '');
    if (!number) throw new BadRequestException('Enter the number on your card.');
    if (!card.pattern.test(number)) throw new BadRequestException(`That does not look like a ${card.label} number. It looks like ${card.example}.`);
    const holder = String(b?.holderName || '').trim().replace(/\s+/g, ' ');
    if (!holder) throw new BadRequestException('Enter the name exactly as it appears on the card.');
    if (holder.length > 120) throw new BadRequestException('That name is too long.');
    let expiry: string | null = null;
    if (b?.cardExpiry) {
      expiry = String(b.cardExpiry).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || isNaN(Date.parse(expiry + 'T00:00:00Z'))) throw new BadRequestException('Enter the expiry date on the card.');
      if (expiry < new Date().toISOString().slice(0, 10)) throw new BadRequestException('That card has expired. Send the details of your current card.');
    } else if (card.expiry) {
      throw new BadRequestException('Enter the expiry date on the card.');
    }
    if (b?.declared !== true) throw new BadRequestException('Please confirm the details are true and that the council may check them.');
    let propertyId: string | null = b?.propertyId ? String(b.propertyId) : null;
    if (propertyId) {
      // Only one of the resident's OWN properties: never somebody else's.
      const own = await this.tenant.query<any>(council,
        `SELECT 1 FROM property.resident_property_access WHERE customer_id = $1 AND property_id = $2 LIMIT 1`, [customerId, propertyId]);
      if (!own.length) throw new ForbiddenException('That property is not linked to your account.');
    }
    try {
      const r = await this.tenant.withUser(council, null, async (c) => (await c.query(
        `INSERT INTO property.concession_claim (customer_id, property_id, card_type, card_number, holder_name, card_expiry, declared)
         VALUES ($1, $2, $3, $4, $5, $6, true) RETURNING id`,
        [customerId, propertyId, type, number, holder, expiry])).rows[0]);
      return this.forResident(council, customerId).then((x) => ({ ...x, id: r.id }));
    } catch (e: any) {
      if (e?.code === '23505') throw new ConflictException('You have already sent your card. The council will let you know when it has been checked.');
      throw e;
    }
  }

  /** The resident takes back a claim the council has not yet decided. */
  async withdraw(council: string, customerId: string, id: string) {
    const n = await this.tenant.withUser(council, null, async (c) => (await c.query(
      `UPDATE property.concession_claim SET status = 'withdrawn', decided_at = now()
        WHERE id = $1 AND customer_id = $2 AND status = 'submitted'`, [id, customerId])).rowCount);
    if (!n) throw new NotFoundException('There is no claim waiting to be checked.');
    return this.forResident(council, customerId);
  }

  // ---- Staff ---------------------------------------------------------------

  async list(council: string, q: { status?: string; customerId?: string }) {
    const where: string[] = []; const p: any[] = [];
    if (q.status) { p.push(q.status); where.push(`k.status = $${p.length}`); }
    if (q.customerId) { p.push(q.customerId); where.push(`k.customer_id = $${p.length}`); }
    const rows = await this.tenant.query<any>(council,
      `${ConcessionClaimsService.SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY k.submitted_at DESC LIMIT 500`, p);
    return rows.map((r) => this.row(r, false));
  }

  /** Approve or decline. Approving is what makes the customer a pensioner. */
  async decide(council: string, userId: string | null, id: string, b: any) {
    const decision = String(b?.decision || '');
    if (!['approve', 'decline'].includes(decision)) throw new BadRequestException('Approve or decline the claim.');
    const note = String(b?.note || '').trim() || null;
    if (decision === 'decline' && !note) throw new BadRequestException('Say why the claim is declined. The resident is told.');
    const claim = await this.tenant.withUser(council, userId, async (c) => {
      const k = (await c.query(`SELECT * FROM property.concession_claim WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!k) throw new NotFoundException('Claim not found');
      if (k.status !== 'submitted') throw new ConflictException(`This claim has already been ${k.status}.`);
      await c.query(`UPDATE property.concession_claim SET status = $2, decided_at = now(), decided_by = $3, decision_note = $4 WHERE id = $1`,
        [id, decision === 'approve' ? 'approved' : 'declined', userId, note]);
      if (decision === 'approve') await c.query(`UPDATE property.customer SET is_pensioner = true WHERE id = $1`, [k.customer_id]);
      return k;
    });
    try {
      await this.notifications.notifyCustomer(council, {
        customerId: claim.customer_id, categoryCode: 'service_updates', topicCode: 'rates',
        title: decision === 'approve' ? 'Your pensioner concession is approved' : 'Your pensioner concession claim was not approved',
        body: decision === 'approve'
          ? 'The council has checked your card and recorded your pensioner concession.'
          : `The council could not approve your claim: ${note}`,
        linkScreen: 'Account', linkParams: {}, moduleCode: 'customers', sourceRecordId: id, eventKey: 'concession_claim.decided',
      });
    } catch { /* the decision stands; the notice is best effort */ }
    return (await this.list(council, {})).find((r) => r.id === id);
  }
}

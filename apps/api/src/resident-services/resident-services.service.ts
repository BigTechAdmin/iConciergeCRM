import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CompanionAnimalsService } from '../animals/companion.service';
import { NotificationsService } from '../notifications/notifications.service';

/* =============================================================================
 * ANIMALS AND OTHER SERVICES (build 21d).
 *
 * ANIMAL CHANGES (Animals). The owner tells the council, in the app:
 *   - a new address: to another property on their own account it is done at
 *     once; to anywhere else an officer checks it first;
 *   - a new owner: the new owner, if they have the app, accepts it there and
 *     the animal moves to them; otherwise an officer completes it. The new owner
 *     never sees the old owner's name or address, and the old owner never sees
 *     the new owner's beyond the email they typed;
 *   - a microchip (permanent identification) or a correction to one, which an
 *     officer verifies before it is recorded.
 * Every change that has to reach the state's companion animals register is
 * flagged for lodgement through the Animals module's own transfer.
 *
 * AN ANNUAL PERMIT (a cat not desexed, a dangerous or restricted dog) is
 * renewed by the owner in the app within the council's renewal window, using
 * the Animals module's own renewal, then paid through the existing animal
 * payment.
 *
 * AN ASSISTED BIN SERVICE (Waste). A household that cannot take its bins to
 * the kerb asks for the crew to collect them from the property. An officer
 * approves it for the council's review period, or declines with reasons.
 *
 * A resident sees only their own animals, requests and services.
 * ===========================================================================*/

const trim = (v: any, max = 2000): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asYmd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? ymd(v) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const isUuid = (v: any) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
const CHIP = /^\d{15}$/;

@Injectable()
export class ResidentServicesService {
  constructor(private readonly tenant: TenantService, private readonly animals: CompanionAnimalsService, private readonly notifications: NotificationsService) {}

  async rules(council: string, codes: string[]) {
    const rows = await this.tenant.query<any>(council, `SELECT code, label, amount, confirmed_at AS "confirmedAt" FROM property.info_rule WHERE code = ANY($1) ORDER BY code`, [codes]);
    return rows.map((r) => ({ ...r, amount: r.amount == null ? null : Number(r.amount), confirmed: !!r.confirmedAt, isCount: true }));
  }
  async saveRule(council: string, user: string | null, codes: string[], code: string, dto: any) {
    if (!codes.includes(code)) throw new NotFoundException('That is not one of these settings.');
    const amount = dto?.amount === '' || dto?.amount == null ? null : Number(dto.amount);
    if (amount != null && (!Number.isInteger(amount) || amount < 1)) throw new BadRequestException('This is a whole number, 1 or more.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.info_rule SET amount=$2, confirmed_at = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_at END,
              confirmed_by = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_by END, updated_at=now() WHERE code=$1`, [code, amount]));
    return this.rules(council, codes);
  }
  async confirmRule(council: string, user: string | null, codes: string[], code: string) {
    if (!codes.includes(code)) throw new NotFoundException('That is not one of these settings.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.info_rule SET confirmed_at=now(), confirmed_by=$2, updated_at=now() WHERE code=$1 AND amount IS NOT NULL RETURNING code`, [code, user]));
    if (!r.rowCount) throw new BadRequestException('Set it before confirming it.');
    return this.rules(council, codes);
  }
  private async ruleOrNull(council: string, code: string): Promise<number | null> {
    const r = (await this.tenant.query<any>(council, `SELECT amount FROM property.info_rule WHERE code=$1 AND confirmed_at IS NOT NULL`, [code]))[0];
    return r ? Number(r.amount) : null;
  }
  private async tell(council: string, customerId: string | null, title: string, body: string, linkScreen: string, sourceRecordId: string) {
    if (!customerId) return;
    try { await this.notifications.notifyCustomer(council, { customerId, categoryCode: 'service_updates', topicCode: 'service_requests', title, body, linkScreen, linkParams: {}, moduleCode: 'resident_services', sourceRecordId }); }
    catch { /* A notice that could not be sent never undoes the change it reports. */ }
  }
  private async ownsProperty(council: string, customerId: string, propertyId: string) {
    return isUuid(propertyId) && !!(await this.tenant.query<any>(council, `SELECT 1 FROM property.resident_property_access WHERE customer_id=$1 AND property_id=$2 LIMIT 1`, [customerId, propertyId]))[0];
  }
  private async ownAnimal(council: string, customerId: string, animalId: string) {
    const a = (await this.tenant.query<any>(council, `SELECT * FROM property.animal WHERE id=$1 AND customer_id=$2`, [isUuid(animalId) ? animalId : null, customerId]))[0];
    if (!a) throw new ForbiddenException('That animal is not on your account.');
    return a;
  }

  // ---- animal changes ----------------------------------------------------------------
  private static reqCols = `q.id, q.request_number AS "requestNumber", q.animal_id AS "animalId", a.animal_number AS "animalNumber", a.name AS "animalName", a.species, a.breed,
    q.customer_id AS "customerId", cu.full_name AS "ownerName", q.kind, q.new_owner_email AS "newOwnerEmail", q.new_owner_customer_id AS "newOwnerCustomerId", nc.full_name AS "newOwnerName",
    q.new_property_id AS "newPropertyId", np.formatted_address AS "newPropertyAddress", q.new_address AS "newAddress", q.microchip_number AS "microchipNumber",
    q.microchip_implanter AS "microchipImplanter", q.microchip_implanted_on AS "microchipImplantedOn", q.note, q.status, q.decision_note AS "decisionNote", q.done_at AS "doneAt",
    q.lodged_in_app AS "lodgedInApp", q.created_at AS "lodgedAt", a.microchip_number AS "currentMicrochip"`;
  private static reqFrom = `property.animal_request q JOIN property.animal a ON a.id=q.animal_id LEFT JOIN property.customer cu ON cu.id=q.customer_id
    LEFT JOIN property.customer nc ON nc.id=q.new_owner_customer_id LEFT JOIN property.property np ON np.id=q.new_property_id`;
  private static reqShape(r: any) { return { ...r, microchipImplantedOn: asYmd(r.microchipImplantedOn) }; }
  async getRequest(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${ResidentServicesService.reqCols} FROM ${ResidentServicesService.reqFrom} WHERE q.id=$1`, [isUuid(id) ? id : null]))[0];
    if (!r) throw new NotFoundException('Request not found.');
    return ResidentServicesService.reqShape(r);
  }
  async listRequests(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status === 'open') where = `WHERE q.status IN ('lodged','awaiting_new_owner')`;
    else if (status) { params.push(status); where = 'WHERE q.status=$1'; }
    return (await this.tenant.query<any>(council, `SELECT ${ResidentServicesService.reqCols} FROM ${ResidentServicesService.reqFrom} ${where} ORDER BY q.created_at DESC LIMIT 500`, params)).map(ResidentServicesService.reqShape);
  }
  async lodgeRequest(council: string, user: string | null, animalId: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const a = opts.residentCustomerId ? await this.ownAnimal(council, opts.residentCustomerId, animalId)
      : (await this.tenant.query<any>(council, `SELECT * FROM property.animal WHERE id=$1`, [isUuid(animalId) ? animalId : null]))[0];
    if (!a) throw new NotFoundException('That animal is not on the register.');
    if (a.status !== 'active') throw new BadRequestException(`${a.name || a.animal_number} is recorded as ${a.status}, so it cannot be changed here.`);
    const kind = ['change_owner', 'change_address', 'microchip'].includes(dto?.kind) ? dto.kind : null;
    if (!kind) throw new BadRequestException('Choose a new owner, a new address or a microchip.');
    let email: string | null = null, newOwner: string | null = null, newProp: string | null = null, newAddress: string | null = null, chip: string | null = null;
    if (kind === 'change_owner') {
      email = trim(dto?.newOwnerEmail, 200)?.toLowerCase() || null;
      if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new BadRequestException('Enter the new owner’s email address.');
      const acct = (await this.tenant.query<any>(council, `SELECT customer_id FROM property.portal_account WHERE lower(email)=$1 LIMIT 1`, [email]))[0];
      newOwner = acct?.customer_id || null;
      if (newOwner && newOwner === a.customer_id) throw new BadRequestException('That is your own email address.');
    } else if (kind === 'change_address') {
      newProp = isUuid(dto?.newPropertyId) ? dto.newPropertyId : null;
      newAddress = trim(dto?.newAddress, 300);
      if (!newProp && !newAddress) throw new BadRequestException('Choose the property, or enter the new address.');
      if (newProp && opts.residentCustomerId && !(await this.ownsProperty(council, opts.residentCustomerId, newProp))) throw new ForbiddenException('That property is not on your account. Enter the address instead.');
      if (newProp && newProp === a.property_id) throw new BadRequestException('The animal is already recorded at that property.');
    } else {
      chip = String(dto?.microchipNumber || '').replace(/\s/g, '');
      if (!CHIP.test(chip)) throw new BadRequestException('A microchip number is 15 digits.');
      if (chip === a.microchip_number) throw new BadRequestException('That microchip is already recorded.');
    }
    const status = kind === 'change_owner' && newOwner ? 'awaiting_new_owner' : 'lodged';
    try {
      const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
        `INSERT INTO property.animal_request (request_number, animal_id, customer_id, kind, new_owner_email, new_owner_customer_id, new_property_id, new_address, microchip_number, microchip_implanter, microchip_implanted_on, note, status, lodged_in_app, created_by)
         VALUES ((SELECT meta.next_sequence_value('ANIMAL_REQUEST')),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [a.id, a.customer_id, kind, email, newOwner, newProp, newAddress, chip, trim(dto?.microchipImplanter, 120), asYmd(dto?.microchipImplantedOn), trim(dto?.note, 1000), status, !!opts.residentCustomerId, user])).rows[0].id);
      /* A move to another of the owner's own properties needs nobody's check. */
      if (kind === 'change_address' && newProp && opts.residentCustomerId) await this.completeAddress(council, null, id, 'Moved by the owner in the app.');
      if (status === 'awaiting_new_owner') await this.tell(council, newOwner, `An animal is being transferred to you`, `The owner of ${a.name || 'an animal'} (${a.species}${a.breed ? ', ' + a.breed : ''}) has asked to transfer it to you. Open the app to accept it.`, 'MyAnimals', id);
      return this.getRequest(council, id);
    } catch (e: any) {
      if (String(e?.code) === '23505') throw new BadRequestException('A request of this kind is already open for this animal.');
      throw e;
    }
  }
  private async completeAddress(council: string, user: string | null, id: string, note: string) {
    const q = await this.getRequest(council, id);
    await this.tenant.withUser(council, user, async (c) => {
      if (q.newPropertyId) await c.query(`UPDATE property.animal SET property_id=$2, updated_at=now() WHERE id=$1`, [q.animalId, q.newPropertyId]);
      await c.query(`INSERT INTO property.animal_event (animal_id, kind, detail, officer_id) VALUES ($1,'note',$2,$3)`, [q.animalId, `Address changed to ${q.newPropertyAddress || q.newAddress}. ${note}`, user]);
      await c.query(`UPDATE property.animal_request SET status='completed', decision_note=coalesce(decision_note,$2), done_by=$3, done_at=now(), updated_at=now() WHERE id=$1`, [id, note, user]);
    });
  }
  /** The new owner accepts in the app; the Animals module's own transfer moves it. */
  async acceptTransfer(council: string, customerId: string, id: string, dto: any) {
    const q = await this.getRequest(council, id);
    if (q.kind !== 'change_owner' || q.newOwnerCustomerId !== customerId) throw new ForbiddenException('That transfer is not to you.');
    if (q.status !== 'awaiting_new_owner') throw new BadRequestException('This transfer is no longer waiting for you.');
    const propertyId = isUuid(dto?.propertyId) && (await this.ownsProperty(council, customerId, dto.propertyId)) ? dto.propertyId : null;
    await this.animals.transfer(council, null, 'Resident app', q.animalId, { customerId, propertyId, detail: `Accepted by the new owner in the app (${q.requestNumber}).` });
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.animal_request SET status='completed', done_at=now(), updated_at=now() WHERE id=$1`, [id]));
    await this.tell(council, q.customerId, `${q.requestNumber}: transfer complete`, `${q.animalName || q.animalNumber} has been transferred to its new owner.`, 'MyAnimals', id);
    return { status: 'completed', animalId: q.animalId };
  }
  async declineTransfer(council: string, customerId: string, id: string) {
    const q = await this.getRequest(council, id);
    if (q.kind !== 'change_owner' || q.newOwnerCustomerId !== customerId) throw new ForbiddenException('That transfer is not to you.');
    if (q.status !== 'awaiting_new_owner') throw new BadRequestException('This transfer is no longer waiting for you.');
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.animal_request SET status='declined', decision_note='The new owner declined the transfer in the app.', done_at=now(), updated_at=now() WHERE id=$1`, [id]));
    await this.tell(council, q.customerId, `${q.requestNumber}: transfer not accepted`, `The person you named did not accept ${q.animalName || q.animalNumber}. The animal stays registered to you.`, 'MyAnimals', id);
    return { status: 'declined' };
  }
  /** Staff complete a request: a transfer to a customer they choose, an address
   *  they have checked, or a microchip they have verified. */
  async completeRequest(council: string, user: string | null, id: string, dto: any) {
    const q = await this.getRequest(council, id);
    if (!['lodged', 'awaiting_new_owner'].includes(q.status)) throw new BadRequestException('This request has already been dealt with.');
    const note = trim(dto?.note, 1000);
    if (q.kind === 'change_owner') {
      const to = isUuid(dto?.customerId) ? dto.customerId : q.newOwnerCustomerId;
      if (!to) throw new BadRequestException('Choose the new owner from the customer register.');
      await this.animals.transfer(council, user, null, q.animalId, { customerId: to, detail: `Completed by the council (${q.requestNumber}).${note ? ' ' + note : ''}` });
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.animal_request SET status='completed', new_owner_customer_id=$2, decision_note=$3, done_by=$4, done_at=now(), updated_at=now() WHERE id=$1`, [id, to, note, user]));
    } else if (q.kind === 'change_address') {
      await this.completeAddress(council, user, id, note || 'Checked by the council.');
    } else {
      const clash = (await this.tenant.query<any>(council, `SELECT animal_number FROM property.animal WHERE microchip_number=$1 AND id<>$2 LIMIT 1`, [q.microchipNumber, q.animalId]))[0];
      if (clash) throw new BadRequestException(`Microchip ${q.microchipNumber} is already recorded on ${clash.animal_number}. Check the number with the owner before completing this.`);
      await this.tenant.withUser(council, user, async (c) => {
        await c.query(`UPDATE property.animal SET microchip_number=$2, microchip_implanter=coalesce($3, microchip_implanter), microchip_implanted_date=coalesce($4::date, microchip_implanted_date), updated_at=now() WHERE id=$1`,
          [q.animalId, q.microchipNumber, q.microchipImplanter, q.microchipImplantedOn]);
        await c.query(`INSERT INTO property.animal_event (animal_id, kind, detail, officer_id) VALUES ($1,'identified',$2,$3)`, [q.animalId, `Microchip ${q.microchipNumber} verified and recorded (${q.requestNumber}).${note ? ' ' + note : ''}`, user]);
        await c.query(`UPDATE property.animal_request SET status='completed', decision_note=$2, done_by=$3, done_at=now(), updated_at=now() WHERE id=$1`, [id, note, user]);
      });
    }
    await this.tell(council, q.customerId, `${q.requestNumber}: done`, q.kind === 'microchip' ? `Microchip ${q.microchipNumber} is now recorded for ${q.animalName || q.animalNumber}.` : q.kind === 'change_address' ? `${q.animalName || q.animalNumber} is now recorded at the new address.` : `${q.animalName || q.animalNumber} has been transferred to its new owner.`, 'MyAnimals', id);
    return this.getRequest(council, id);
  }
  async declineRequest(council: string, user: string | null, id: string, dto: any) {
    const q = await this.getRequest(council, id);
    if (!['lodged', 'awaiting_new_owner'].includes(q.status)) throw new BadRequestException('This request has already been dealt with.');
    const note = trim(dto?.note, 1000); if (!note) throw new BadRequestException('Give the reason, as it goes to the owner.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.animal_request SET status='declined', decision_note=$2, done_by=$3, done_at=now(), updated_at=now() WHERE id=$1`, [id, note, user]));
    await this.tell(council, q.customerId, `${q.requestNumber}: not made`, note, 'MyAnimals', id);
    return this.getRequest(council, id);
  }
  async withdrawRequest(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const q = await this.getRequest(council, id);
    if (opts.residentCustomerId && q.customerId !== opts.residentCustomerId) throw new ForbiddenException('That request is not yours.');
    if (!['lodged', 'awaiting_new_owner'].includes(q.status)) throw new BadRequestException('Only an open request is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.animal_request SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getRequest(council, id);
  }

  // ---- annual permits renewed by the owner -------------------------------------------
  private async permitFor(council: string, animalId: string) {
    return (await this.tenant.query<any>(council,
      `SELECT r.id, r.category_code AS "categoryCode", r.expires_on AS "expiresOn", r.status,
              EXISTS (SELECT 1 FROM property.animal_registration x JOIN property.fee_charge fc ON fc.id=x.fee_charge_id WHERE x.animal_id=r.animal_id AND fc.status IN ('outstanding','part_paid')) AS owing
         FROM property.animal_registration r WHERE r.animal_id=$1 AND r.kind='annual_permit' AND r.status IN ('active','expired')
        ORDER BY r.expires_on DESC LIMIT 1`, [animalId]))[0] || null;
  }
  async permitRenewal(council: string, customerId: string, animalId: string) {
    await this.ownAnimal(council, customerId, animalId);
    const p = await this.permitFor(council, animalId);
    if (!p) return { hasPermit: false, canRenew: false, reason: 'This animal has no annual permit.' };
    const days = await this.ruleOrNull(council, 'animal_permit_renew_days');
    const expires = asYmd(p.expiresOn)!;
    let reason: string | null = null;
    if (days == null) reason = 'The council does not take permit renewals in the app yet.';
    else if (p.owing) reason = 'There is already something to pay on this animal. Pay it first.';
    else {
      const left = Math.round((new Date(`${expires}T00:00:00`).getTime() - new Date(`${ymd(new Date())}T00:00:00`).getTime()) / 86400000);
      if (left > days) reason = `The permit can be renewed from ${days} days before it expires on ${expires.slice(8, 10)}/${expires.slice(5, 7)}/${expires.slice(0, 4)}.`;
    }
    return { hasPermit: true, categoryCode: p.categoryCode, expiresOn: expires, canRenew: !reason, reason };
  }
  async renewPermit(council: string, customerId: string, animalId: string) {
    const r = await this.permitRenewal(council, customerId, animalId);
    if (!r.canRenew) throw new BadRequestException(r.reason || 'It cannot be renewed here.');
    const p = await this.permitFor(council, animalId);
    const res: any = await this.animals.renewPermit(council, null, 'Resident app', p.id, { notes: 'Renewed by the owner in the app.' });
    return { expiresOn: res.expiresOn, amount: res.amount, payNow: res.amount > 0 };
  }

  // ---- assisted bin service ------------------------------------------------------------
  private static abCols = `s.id, s.request_number AS "requestNumber", s.property_id AS "propertyId", p.formatted_address AS address, s.customer_id AS "customerId", s.applicant_name AS "applicantName",
    s.reason, s.no_one_else AS "noOneElse", s.bin_location AS "binLocation", s.status, s.starts_on AS "startsOn", s.review_on AS "reviewOn", s.decision_note AS "decisionNote",
    s.lodged_in_app AS "lodgedInApp", s.created_at AS "lodgedAt"`;
  private static abShape(r: any) { return { ...r, startsOn: asYmd(r.startsOn), reviewOn: asYmd(r.reviewOn), reviewDue: !!r.reviewOn && r.status === 'approved' && asYmd(r.reviewOn)! <= ymd(new Date()) }; }
  async getAssisted(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${ResidentServicesService.abCols} FROM property.waste_assisted_service s JOIN property.property p ON p.id=s.property_id WHERE s.id=$1`, [isUuid(id) ? id : null]))[0];
    if (!r) throw new NotFoundException('Assisted service not found.');
    return ResidentServicesService.abShape(r);
  }
  async listAssisted(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status) { params.push(status); where = 'WHERE s.status=$1'; }
    return (await this.tenant.query<any>(council, `SELECT ${ResidentServicesService.abCols} FROM property.waste_assisted_service s JOIN property.property p ON p.id=s.property_id ${where} ORDER BY s.status='lodged' DESC, s.review_on NULLS LAST, s.created_at DESC LIMIT 500`, params)).map(ResidentServicesService.abShape);
  }
  async requestAssisted(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const propertyId = String(dto?.propertyId || '');
    if (opts.residentCustomerId && !(await this.ownsProperty(council, opts.residentCustomerId, propertyId))) throw new ForbiddenException('That property is not on your account.');
    if (!(await this.tenant.query<any>(council, `SELECT 1 FROM property.property WHERE id=$1`, [isUuid(propertyId) ? propertyId : null]))[0]) throw new BadRequestException('Choose the property.');
    const reason = trim(dto?.reason, 2000);
    if (!reason || reason.length < 15) throw new BadRequestException('Say why the bins cannot be taken to the kerb.');
    const customerId = opts.residentCustomerId || (isUuid(dto?.customerId) ? dto.customerId : null);
    const name = customerId ? (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [customerId]))[0]?.full_name : trim(dto?.applicantName, 200);
    if (!name) throw new BadRequestException('Enter the applicant’s name.');
    try {
      const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
        `INSERT INTO property.waste_assisted_service (request_number, property_id, customer_id, applicant_name, reason, no_one_else, bin_location, lodged_in_app, created_by)
         VALUES ((SELECT meta.next_sequence_value('ASSISTED_BIN')),$1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [propertyId, customerId, name, reason, dto?.noOneElse === true, trim(dto?.binLocation, 300), !!opts.residentCustomerId, user])).rows[0].id);
      return this.getAssisted(council, id);
    } catch (e: any) {
      if (String(e?.code) === '23505') throw new BadRequestException('There is already an assisted service, or a request for one, for this property.');
      throw e;
    }
  }
  async decideAssisted(council: string, user: string | null, id: string, dto: any) {
    const s = await this.getAssisted(council, id);
    const to = ['approved', 'declined', 'ended'].includes(dto?.status) ? dto.status : null;
    if (!to) throw new BadRequestException('Approve, decline, or end the service.');
    if (to === 'ended' ? s.status !== 'approved' : s.status !== 'lodged') throw new BadRequestException('That step does not follow from where the service is.');
    const note = trim(dto?.note, 1000);
    if (to !== 'approved' && !note) throw new BadRequestException('Give the reason, as it goes to the household.');
    let starts: string | null = null, review: string | null = null;
    if (to === 'approved') {
      const months = await this.ruleOrNull(council, 'assisted_bin_review_months');
      if (months == null) throw new BadRequestException('Set and confirm how long an assisted service runs before review.');
      starts = asYmd(dto?.startsOn) || ymd(new Date());
      const d = new Date(`${starts}T00:00:00`); review = ymd(new Date(d.getFullYear(), d.getMonth() + months, d.getDate()));
    }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.waste_assisted_service SET status=$2, starts_on=coalesce($3::date, starts_on), review_on=coalesce($4::date, review_on), decision_note=coalesce($5, decision_note), decided_by=$6, updated_at=now() WHERE id=$1`, [id, to, starts, review, note, user]));
    await this.tell(council, s.customerId, `${s.requestNumber}: ${to === 'approved' ? 'assisted service approved' : to === 'declined' ? 'not approved' : 'service ended'}`,
      to === 'approved' ? `From ${starts} the crew will collect your bins from ${s.binLocation || 'the property'} and return them. It will be reviewed by ${review}.${note ? ' ' + note : ''}` : note!, 'AssistedBins', id);
    return this.getAssisted(council, id);
  }
  async withdrawAssisted(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const s = await this.getAssisted(council, id);
    if (opts.residentCustomerId && s.customerId !== opts.residentCustomerId) throw new ForbiddenException('That service is not yours.');
    if (!['lodged', 'approved'].includes(s.status)) throw new BadRequestException('Only a request or a running service is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.waste_assisted_service SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getAssisted(council, id);
  }

  // ---- the resident's own view ---------------------------------------------------------
  async residentAnimalRequests(council: string, customerId: string) {
    const strip = (q: any) => { const { customerId: _a, ownerName, newOwnerCustomerId, newOwnerName, currentMicrochip, ...rest } = q; return rest; };
    const mine = (await this.tenant.query<any>(council, `SELECT ${ResidentServicesService.reqCols} FROM ${ResidentServicesService.reqFrom} WHERE q.customer_id=$1 ORDER BY q.created_at DESC`, [customerId]))
      .map(ResidentServicesService.reqShape).map((q) => ({ ...strip(q), canWithdraw: ['lodged', 'awaiting_new_owner'].includes(q.status) }));
    /* Transfers offered TO this resident: the animal, never the old owner. */
    const incoming = (await this.tenant.query<any>(council, `SELECT ${ResidentServicesService.reqCols} FROM ${ResidentServicesService.reqFrom} WHERE q.new_owner_customer_id=$1 AND q.status='awaiting_new_owner' ORDER BY q.created_at DESC`, [customerId]))
      .map((q) => ({ id: q.id, requestNumber: q.requestNumber, animalName: q.animalName, species: q.species, breed: q.breed, lodgedAt: q.lodgedAt }));
    const properties = await this.tenant.query<any>(council, `SELECT DISTINCT p.id, p.formatted_address AS address FROM property.resident_property_access a JOIN property.property p ON p.id=a.property_id WHERE a.customer_id=$1 ORDER BY 2`, [customerId]);
    return { mine, incoming, properties };
  }
  async residentAssisted(council: string, customerId: string) {
    const services = (await this.tenant.query<any>(council, `SELECT ${ResidentServicesService.abCols} FROM property.waste_assisted_service s JOIN property.property p ON p.id=s.property_id WHERE s.customer_id=$1 ORDER BY s.created_at DESC`, [customerId]))
      .map(ResidentServicesService.abShape).map((s) => { const { customerId: _c, ...rest } = s; return { ...rest, canWithdraw: ['lodged', 'approved'].includes(s.status) }; });
    const properties = await this.tenant.query<any>(council, `SELECT DISTINCT p.id, p.formatted_address AS address FROM property.resident_property_access a JOIN property.property p ON p.id=a.property_id WHERE a.customer_id=$1 ORDER BY 2`, [customerId]);
    return { services, properties };
  }
}

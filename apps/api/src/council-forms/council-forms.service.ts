import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrivacyService } from '../privacy/privacy.service';

/* =============================================================================
 * THE REST OF A COUNCIL'S PUBLISHED FORMS (build 24), each in the module that
 * owns its subject. Every one is lodged in the app by the person it is about,
 * or at the counter by staff, and decided by an officer with reasons the
 * person is told.
 *
 * PERSONAL INFORMATION (Privacy & Erasure). A person asks to see what the
 *   council holds about them, to have it corrected, whether the council holds
 *   information about them at all, or for their name and address to be
 *   withheld from the council's public registers. The officer can start the
 *   answer from the council's own inventory of the person's records. A granted
 *   suppression is a flag on the customer, honoured by the public registers.
 *
 * MORE TIME FOR A FIRE SAFETY STATEMENT (Pool & Fire Safety). The owner asks
 *   for an extension before the statement is due, or for a penalty notice to
 *   be stayed while the work is finished. An extension moves the due date; a
 *   stay holds the notice's further stages until the date granted.
 *
 * THE FINAL INSPECTION (Permits & Approvals). The holder of an approval that
 *   needs inspecting asks for it in the app. The officer books it and records
 *   the result; a pass issues a numbered certificate of compliance.
 *
 * RATING CATEGORY (Rates). An owner applies to change the category of their
 *   land, with reasons. Upheld, the category changes from the date set.
 *
 * VOLUNTARY REBATES (Rates). The council offers its own rebates in the app (a
 *   seniors health card rebate, a community organisation subsidy, or any it
 *   sets up), each with the evidence it needs. Approved, the rebate is put on
 *   the assessment.
 *
 * BINS FOR A PROPERTY (Waste). An extra bin, a larger or smaller one, or an
 *   extra bin given back. Approved at the council's charges, with the delivery
 *   fee invoiced; delivered, the property's bins are updated and the extra
 *   bins are listed for the rates levy.
 *
 * NATURE STRIP MOWING HELP (Job Costing). A household that cannot keep its
 *   nature strip mown asks the council to do it for the financial year.
 *   Approved, the property goes on a recurring mowing schedule, which raises
 *   the work orders that are scheduled for the crews.
 *
 * A resident sees only their own requests, properties and records.
 * ===========================================================================*/

const trim = (v: any, max = 2000): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asYmd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? ymd(v) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const isUuid = (v: any) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
const addDays = (s: string, n: number) => { const [y, m, d] = s.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
const today = () => ymd(new Date());
const money = (v: any) => (v == null ? null : Math.round(Number(v) * 100) / 100);
const mask = (n: string | null) => (n ? `${'•'.repeat(Math.max(0, n.length - 4))}${n.slice(-4)}` : null);
/** The 30 June that ends the financial year a date falls in. */
const yearEnd = (s: string) => { const [y, m] = s.split('-').map(Number); return `${m >= 7 ? y + 1 : y}-06-30`; };

export const RULES = {
  privacy: ['pi_request_days'],
  fire: ['fire_extension_max_days'],
  rates: ['rating_category_days'],
  waste: ['waste_extra_bin_annual', 'waste_bin_delivery_fee'],
  nature: ['nature_strip_interval_days'],
};
const isCount = (code: string) => /_days$/.test(code);

const PI_KIND: Record<string, string> = { access: 'to see their personal information', alteration: 'to correct their personal information', holds: 'whether the council holds information about them', suppression: 'to withhold their name and address from public registers' };
const BIN_KIND: Record<string, string> = { additional: 'An extra bin', larger: 'A larger bin', smaller: 'A smaller bin', return_additional: 'Give back an extra bin' };

@Injectable()
export class CouncilFormsService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService, private readonly notifications: NotificationsService, private readonly privacy: PrivacyService) {}

  // ---- the council's settings ---------------------------------------------------------
  async rules(council: string, codes: string[]) {
    const rows = await this.tenant.query<any>(council, `SELECT code, label, amount, confirmed_at AS "confirmedAt" FROM property.info_rule WHERE code = ANY($1) ORDER BY code`, [codes]);
    return rows.map((r) => ({ ...r, amount: r.amount == null ? null : Number(r.amount), confirmed: !!r.confirmedAt, isCount: isCount(r.code) }));
  }
  async saveRule(council: string, user: string | null, codes: string[], code: string, dto: any) {
    if (!codes.includes(code)) throw new NotFoundException('That is not one of these settings.');
    const amount = dto?.amount === '' || dto?.amount == null ? null : Number(dto.amount);
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) throw new BadRequestException('The amount is 0 or more.');
    if (amount != null && isCount(code) && (!Number.isInteger(amount) || amount < 1)) throw new BadRequestException('This is a whole number of days, 1 or more.');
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
  private async rule(council: string, code: string): Promise<number | null> {
    const r = (await this.tenant.query<any>(council, `SELECT amount FROM property.info_rule WHERE code=$1 AND confirmed_at IS NOT NULL`, [code]))[0];
    return r ? Number(r.amount) : null;
  }
  private async tell(council: string, customerId: string | null, title: string, body: string, linkScreen: string, sourceRecordId: string) {
    if (!customerId) return;
    try { await this.notifications.notifyCustomer(council, { customerId, categoryCode: 'service_updates', topicCode: 'service_requests', title, body, linkScreen, linkParams: {}, moduleCode: 'council_forms', sourceRecordId }); }
    catch { /* A notice that could not be sent never undoes the decision it reports. */ }
  }
  private async ownsProperty(council: string, customerId: string, propertyId: string) {
    return isUuid(propertyId) && !!(await this.tenant.query<any>(council, `SELECT 1 FROM property.resident_property_access WHERE customer_id=$1 AND property_id=$2 LIMIT 1`, [customerId, propertyId]))[0];
  }
  private async myProperties(council: string, customerId: string) {
    return this.tenant.query<any>(council, `SELECT DISTINCT p.id, p.formatted_address AS address FROM property.resident_property_access a JOIN property.property p ON p.id=a.property_id WHERE a.customer_id=$1 ORDER BY 2`, [customerId]);
  }
  private async nameOf(council: string, customerId: string | null, typed: any) {
    const n = customerId ? (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [customerId]))[0]?.full_name : trim(typed, 200);
    if (!n) throw new BadRequestException('Enter the applicant’s name.');
    return n as string;
  }
  private who(dto: any, opts: { residentCustomerId?: string }) { return opts.residentCustomerId || (isUuid(dto?.customerId) ? dto.customerId : null); }
  private mine(rowCustomer: string | null, opts: { residentCustomerId?: string }) { if (opts.residentCustomerId && rowCustomer !== opts.residentCustomerId) throw new ForbiddenException('That is not yours.'); }
  private async debtorFor(council: string, user: string | null, customerId: string) {
    let id = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [customerId]))[0]?.id;
    if (!id) { const cu = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]))[0]; id = (await this.ar.saveDebtor(council, user, { name: cu?.full_name || 'Customer', email: cu?.email || null, phone: cu?.phone || null, customerId })).id; }
    return id as string;
  }

  // =====================================================================================
  //  PERSONAL INFORMATION (Privacy & Erasure)
  // =====================================================================================
  private static piCols = `r.id, r.request_number AS "requestNumber", r.customer_id AS "customerId", c.customer_number AS "customerNumber", r.applicant_name AS "applicantName", r.kind, r.detail,
    r.wanted_change AS "wantedChange", r.registers, r.status, r.due_on AS "dueOn", r.response, r.decision_note AS "decisionNote", r.lodged_in_app AS "lodgedInApp", r.created_at AS "lodgedAt", r.decided_at AS "decidedAt",
    coalesce(c.register_suppressed, false) AS "registerSuppressed"`;
  private static piShape(r: any) { return { ...r, dueOn: asYmd(r.dueOn), overdue: !!r.dueOn && ['lodged', 'in_progress'].includes(r.status) && asYmd(r.dueOn)! < today() }; }
  async getPersonalInfo(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.piCols} FROM property.personal_info_request r LEFT JOIN property.customer c ON c.id=r.customer_id WHERE r.id=$1`, [isUuid(id) ? id : null]))[0];
    if (!r) throw new NotFoundException('Request not found.');
    return CouncilFormsService.piShape(r);
  }
  async listPersonalInfo(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status) { params.push(status); where = 'WHERE r.status=$1'; }
    return (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.piCols} FROM property.personal_info_request r LEFT JOIN property.customer c ON c.id=r.customer_id ${where} ORDER BY r.status IN ('lodged','in_progress') DESC, r.due_on NULLS LAST, r.created_at DESC LIMIT 500`, params)).map(CouncilFormsService.piShape);
  }
  async lodgePersonalInfo(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const kind = Object.keys(PI_KIND).includes(dto?.kind) ? dto.kind : null;
    if (!kind) throw new BadRequestException('Choose what you are asking for.');
    const detail = trim(dto?.detail, 3000);
    if (!detail || detail.length < 10) throw new BadRequestException(kind === 'alteration' ? 'Say which information is wrong.' : kind === 'suppression' ? 'Say why your details should be withheld.' : 'Describe the information you are asking about.');
    const wanted = kind === 'alteration' ? trim(dto?.wantedChange, 2000) : null;
    if (kind === 'alteration' && !wanted) throw new BadRequestException('Say what the information should be.');
    const customerId = this.who(dto, opts);
    const name = await this.nameOf(council, customerId, dto?.applicantName);
    const days = await this.rule(council, 'pi_request_days');
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.personal_info_request (request_number, customer_id, applicant_name, kind, detail, wanted_change, registers, due_on, lodged_in_app, created_by)
       VALUES ((SELECT meta.next_sequence_value('PERSONAL_INFO')),$1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [customerId, name, kind, detail, wanted, kind === 'suppression' ? trim(dto?.registers, 1000) : null, days == null ? null : addDays(today(), days), !!opts.residentCustomerId, user])).rows[0].id);
    return this.getPersonalInfo(council, id);
  }
  /** What the council holds about the person, by kind of record, from the same
   *  inventory the erasure plan uses: the officer starts the answer from it. */
  async personalInfoInventory(council: string, id: string) {
    const r = await this.getPersonalInfo(council, id);
    if (!r.customerId) throw new BadRequestException('Link the request to the customer first; the inventory is of a customer\'s records.');
    const p: any = await this.privacy.preview(council, r.customerId);
    const lines = [...(p.willErase || []), ...(p.willKeep || [])].filter((e: any) => Number(e.rows) > 0).map((e: any) => ({ label: e.label, rows: Number(e.rows) }));
    const merged = new Map<string, number>(); for (const l of lines) merged.set(l.label, (merged.get(l.label) || 0) + l.rows);
    const items = [...merged.entries()].map(([label, rows]) => ({ label, rows })).sort((a, b) => a.label.localeCompare(b.label));
    const draft = items.length ? `The council holds the following information about you:\n${items.map((i) => `- ${i.label} (${i.rows} record${i.rows === 1 ? '' : 's'})`).join('\n')}` : 'The council holds no records about you other than your customer record.';
    return { items, draft };
  }
  async linkPersonalInfoCustomer(council: string, user: string | null, id: string, dto: any) {
    const r = await this.getPersonalInfo(council, id);
    if (r.customerId) throw new BadRequestException('This request is already linked to a customer.');
    if (!isUuid(dto?.customerId) || !(await this.tenant.query<any>(council, `SELECT 1 FROM property.customer WHERE id=$1`, [dto.customerId]))[0]) throw new BadRequestException('Choose the customer.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.personal_info_request SET customer_id=$2, updated_at=now() WHERE id=$1`, [id, dto.customerId]));
    return this.getPersonalInfo(council, id);
  }
  async startPersonalInfo(council: string, user: string | null, id: string) {
    const r = await this.getPersonalInfo(council, id);
    if (r.status !== 'lodged') throw new BadRequestException('Only a new request is started.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.personal_info_request SET status='in_progress', updated_at=now() WHERE id=$1`, [id]));
    return this.getPersonalInfo(council, id);
  }
  async completePersonalInfo(council: string, user: string | null, id: string, dto: any) {
    const r = await this.getPersonalInfo(council, id);
    if (!['lodged', 'in_progress'].includes(r.status)) throw new BadRequestException('This request is already finished.');
    const response = trim(dto?.response, 8000);
    if (!response) throw new BadRequestException(r.kind === 'alteration' ? 'Say what was corrected.' : r.kind === 'suppression' ? 'Say which registers the details are withheld from.' : 'Write the answer the person will read.');
    if (r.kind === 'suppression' && !r.customerId) throw new BadRequestException('Link the request to the customer first, so the withholding applies to their records.');
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.personal_info_request SET status='completed', response=$2, decision_note=$3, decided_by=$4, decided_at=now(), updated_at=now() WHERE id=$1`, [id, response, trim(dto?.note, 1000), user]);
      if (r.kind === 'suppression') await c.query(`UPDATE property.customer SET register_suppressed=true, register_suppressed_at=now(), register_suppressed_note=$2 WHERE id=$1`, [r.customerId, `${r.requestNumber}: ${response}`.slice(0, 1000)]);
    });
    await this.tell(council, r.customerId, `${r.requestNumber}: your request has been answered`, r.kind === 'suppression' ? `Your name and address are now withheld from the council's public registers. ${response}` : response.slice(0, 600), 'PersonalInfo', id);
    return this.getPersonalInfo(council, id);
  }
  async declinePersonalInfo(council: string, user: string | null, id: string, dto: any) {
    const r = await this.getPersonalInfo(council, id);
    if (!['lodged', 'in_progress'].includes(r.status)) throw new BadRequestException('This request is already finished.');
    const note = trim(dto?.note, 2000); if (!note) throw new BadRequestException('Give the reasons, as they go to the person.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.personal_info_request SET status='declined', decision_note=$2, decided_by=$3, decided_at=now(), updated_at=now() WHERE id=$1`, [id, note, user]));
    await this.tell(council, r.customerId, `${r.requestNumber}: your request was not granted`, note, 'PersonalInfo', id);
    return this.getPersonalInfo(council, id);
  }
  async withdrawPersonalInfo(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const r = await this.getPersonalInfo(council, id); this.mine(r.customerId, opts);
    if (!['lodged', 'in_progress'].includes(r.status)) throw new BadRequestException('Only an open request is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.personal_info_request SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getPersonalInfo(council, id);
  }
  /** Lifting a withholding, at the person's request or when it is no longer justified. */
  async setSuppression(council: string, user: string | null, customerId: string, dto: any) {
    if (!isUuid(customerId) || !(await this.tenant.query<any>(council, `SELECT 1 FROM property.customer WHERE id=$1`, [customerId]))[0]) throw new NotFoundException('Customer not found.');
    const on = dto?.on === true; const note = trim(dto?.note, 1000);
    if (!note) throw new BadRequestException('Record why.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.customer SET register_suppressed=$2, register_suppressed_at=CASE WHEN $2 THEN now() ELSE NULL END, register_suppressed_note=$3 WHERE id=$1`, [customerId, on, note]));
    return { customerId, registerSuppressed: on };
  }

  // =====================================================================================
  //  MORE TIME FOR A FIRE SAFETY STATEMENT (Pool & Fire Safety)
  // =====================================================================================
  private static ftCols = `t.id, t.request_number AS "requestNumber", t.building_id AS "buildingId", b.building_number AS "buildingNumber", coalesce(p.formatted_address, b.address_text) AS address,
    t.customer_id AS "customerId", t.kind, t.infringement_id AS "infringementId", inf.notice_number AS "noticeNumber", t.reason, t.works, t.until_date AS "untilDate", t.granted_until AS "grantedUntil",
    t.status, t.decision_note AS "decisionNote", t.lodged_in_app AS "lodgedInApp", t.created_at AS "lodgedAt", b.statement_due_on AS "statementDueOn"`;
  private static ftFrom = `property.fire_safety_time_request t JOIN property.fire_safety_building b ON b.id=t.building_id LEFT JOIN property.property p ON p.id=b.property_id LEFT JOIN property.infringement inf ON inf.id=t.infringement_id`;
  private static ftShape(r: any) { return { ...r, untilDate: asYmd(r.untilDate), grantedUntil: asYmd(r.grantedUntil), statementDueOn: asYmd(r.statementDueOn) }; }
  async getFireTime(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.ftCols} FROM ${CouncilFormsService.ftFrom} WHERE t.id=$1`, [isUuid(id) ? id : null]))[0];
    if (!r) throw new NotFoundException('Request not found.');
    return CouncilFormsService.ftShape(r);
  }
  async listFireTime(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status) { params.push(status); where = 'WHERE t.status=$1'; }
    return (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.ftCols} FROM ${CouncilFormsService.ftFrom} ${where} ORDER BY t.status='lodged' DESC, t.created_at DESC LIMIT 500`, params)).map(CouncilFormsService.ftShape);
  }
  /** Penalty notices issued over a building's statements that are still live. */
  private async liveNotices(council: string, buildingId: string) {
    return this.tenant.query<any>(council,
      `SELECT DISTINCT inf.id, inf.notice_number AS "noticeNumber", inf.status, inf.stayed_until AS "stayedUntil"
         FROM property.fire_safety_statement s JOIN property.infringement inf ON inf.id=s.infringement_id
        WHERE s.building_id=$1 AND inf.status IN ('issued','served','final_demand') ORDER BY 2`, [buildingId]);
  }
  async lodgeFireTime(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const b = (await this.tenant.query<any>(council, `SELECT id, customer_id, status FROM property.fire_safety_building WHERE id=$1`, [isUuid(dto?.buildingId) ? dto.buildingId : null]))[0];
    if (!b) throw new BadRequestException('Choose the building.');
    if (opts.residentCustomerId && b.customer_id !== opts.residentCustomerId) throw new ForbiddenException('That building is not on your account.');
    const kind = ['extension', 'stay'].includes(dto?.kind) ? dto.kind : null;
    if (!kind) throw new BadRequestException('Choose more time to lodge the statement, or a stay of a penalty notice.');
    let infringementId: string | null = null;
    if (kind === 'stay') {
      infringementId = isUuid(dto?.infringementId) ? dto.infringementId : null;
      if (!infringementId || !(await this.liveNotices(council, b.id)).some((n: any) => n.id === infringementId)) throw new BadRequestException('Choose the penalty notice issued for this building.');
    }
    const reason = trim(dto?.reason, 3000);
    if (!reason || reason.length < 15) throw new BadRequestException('Say why more time is needed.');
    const until = asYmd(dto?.untilDate);
    if (!until || until <= today()) throw new BadRequestException('Give the date you are asking for, after today.');
    try {
      const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
        `INSERT INTO property.fire_safety_time_request (request_number, building_id, customer_id, kind, infringement_id, reason, works, until_date, lodged_in_app, created_by)
         VALUES ((SELECT meta.next_sequence_value('FIRE_TIME')),$1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [b.id, opts.residentCustomerId || b.customer_id || null, kind, infringementId, reason, trim(dto?.works, 3000), until, !!opts.residentCustomerId, user])).rows[0].id);
      return this.getFireTime(council, id);
    } catch (e: any) {
      if (String(e?.code) === '23505') throw new BadRequestException('There is already a request of this kind waiting for this building.');
      throw e;
    }
  }
  async grantFireTime(council: string, user: string | null, id: string, dto: any) {
    const t = await this.getFireTime(council, id);
    if (t.status !== 'lodged') throw new BadRequestException('Only a waiting request is decided.');
    const until = asYmd(dto?.grantedUntil) || t.untilDate!;
    if (until <= today()) throw new BadRequestException('The date granted is after today.');
    if (t.kind === 'extension') {
      const max = await this.rule(council, 'fire_extension_max_days');
      if (max == null) throw new BadRequestException('Set and confirm the longest extension an officer can grant.');
      const base = t.statementDueOn && t.statementDueOn > today() ? t.statementDueOn : today();
      if (until > addDays(base, max)) throw new BadRequestException(`The longest extension is ${max} days from ${base}.`);
    }
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.fire_safety_time_request SET status='granted', granted_until=$2, decision_note=$3, decided_by=$4, decided_at=now(), updated_at=now() WHERE id=$1`, [id, until, trim(dto?.note, 1000), user]);
      if (t.kind === 'extension') {
        await c.query(`UPDATE property.fire_safety_building SET due_extended_to=$2, updated_at=now() WHERE id=$1`, [t.buildingId, until]);
        await c.query(`UPDATE property.fire_safety_building SET statement_due_on = property.fire_safety_next_due(id), updated_at=now() WHERE id=$1`, [t.buildingId]);
      } else {
        await c.query(`UPDATE property.infringement SET stayed_until=$2, updated_at=now() WHERE id=$1`, [t.infringementId, until]);
        await c.query(`INSERT INTO property.infringement_event (infringement_id, kind, detail) VALUES ($1,'note',$2)`, [t.infringementId, `Stayed until ${until} (${t.requestNumber}): no further stage until then.`]);
      }
    });
    await this.tell(council, t.customerId, `${t.requestNumber}: more time granted`, t.kind === 'extension' ? `Your annual fire safety statement for ${t.address} is now due by ${until}.` : `Penalty notice ${t.noticeNumber} is stayed until ${until} while the work is finished.`, 'MyFireSafetyDetail', id);
    return this.getFireTime(council, id);
  }
  async declineFireTime(council: string, user: string | null, id: string, dto: any) {
    const t = await this.getFireTime(council, id);
    if (t.status !== 'lodged') throw new BadRequestException('Only a waiting request is decided.');
    const note = trim(dto?.note, 2000); if (!note) throw new BadRequestException('Give the reasons, as they go to the owner.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.fire_safety_time_request SET status='declined', decision_note=$2, decided_by=$3, decided_at=now(), updated_at=now() WHERE id=$1`, [id, note, user]));
    await this.tell(council, t.customerId, `${t.requestNumber}: more time not granted`, note, 'MyFireSafetyDetail', id);
    return this.getFireTime(council, id);
  }
  async withdrawFireTime(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const t = await this.getFireTime(council, id); this.mine(t.customerId, opts);
    if (t.status !== 'lodged') throw new BadRequestException('Only a waiting request is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.fire_safety_time_request SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getFireTime(council, id);
  }
  async residentFireTime(council: string, customerId: string, buildingId: string) {
    const b = (await this.tenant.query<any>(council, `SELECT id FROM property.fire_safety_building WHERE id=$1 AND customer_id=$2`, [isUuid(buildingId) ? buildingId : null, customerId]))[0];
    if (!b) throw new NotFoundException('That building is not on your account');
    const requests = (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.ftCols} FROM ${CouncilFormsService.ftFrom} WHERE t.building_id=$1 AND t.customer_id=$2 ORDER BY t.created_at DESC`, [b.id, customerId]))
      .map(CouncilFormsService.ftShape).map((t) => { const { customerId: _c, ...rest } = t; return { ...rest, canWithdraw: t.status === 'lodged' }; });
    return { requests, notices: await this.liveNotices(council, b.id) };
  }

  // =====================================================================================
  //  THE FINAL INSPECTION AND CERTIFICATE OF COMPLIANCE (Permits & Approvals)
  // =====================================================================================
  private static fiCols = `i.id, i.permit_id AS "permitId", pm.permit_number AS "permitNumber", t.name AS "typeName", coalesce(pm.location, prop.formatted_address) AS location,
    pm.applicant_customer_id AS "customerId", pm.applicant_name AS "applicantName", i.inspection_type AS "inspectionType", i.preferred_date AS "preferredDate", i.request_note AS "requestNote",
    i.requested_at AS "requestedAt", i.scheduled_date AS "scheduledDate", i.completed_date AS "completedDate", i.outcome, i.officer_name AS "officerName", i.notes,
    i.certificate_number AS "certificateNumber", i.certificate_issued_at AS "certificateIssuedAt", (i.requested_by_customer IS NOT NULL) AS "askedInApp"`;
  private static fiFrom = `property.permit_inspection i JOIN property.permit pm ON pm.id=i.permit_id JOIN property.permit_type t ON t.id=pm.permit_type_id LEFT JOIN property.property prop ON prop.id=pm.property_id`;
  private static fiShape(r: any) { return { ...r, preferredDate: asYmd(r.preferredDate), scheduledDate: asYmd(r.scheduledDate), completedDate: asYmd(r.completedDate), state: r.completedDate ? (r.outcome === 'fail' ? 'failed' : 'passed') : r.scheduledDate ? 'booked' : 'asked' }; }
  async getInspection(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.fiCols} FROM ${CouncilFormsService.fiFrom} WHERE i.id=$1`, [isUuid(id) ? id : null]))[0];
    if (!r) throw new NotFoundException('Inspection not found.');
    return CouncilFormsService.fiShape(r);
  }
  async listInspections(council: string, state?: string) {
    const where = state === 'open' ? 'WHERE i.completed_date IS NULL' : state === 'done' ? 'WHERE i.completed_date IS NOT NULL' : '';
    return (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.fiCols} FROM ${CouncilFormsService.fiFrom} ${where} ORDER BY i.completed_date IS NULL DESC, coalesce(i.scheduled_date, i.preferred_date) NULLS LAST, i.created_at DESC LIMIT 500`)).map(CouncilFormsService.fiShape);
  }
  async askInspection(council: string, user: string | null, permitId: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const pm = (await this.tenant.query<any>(council, `SELECT pm.id, pm.status, pm.applicant_customer_id, t.requires_inspection FROM property.permit pm JOIN property.permit_type t ON t.id=pm.permit_type_id WHERE pm.id=$1`, [isUuid(permitId) ? permitId : null]))[0];
    if (!pm) throw new NotFoundException('That permit is not on your account');
    if (opts.residentCustomerId && pm.applicant_customer_id !== opts.residentCustomerId) throw new NotFoundException('That permit is not on your account');
    if (!['approved', 'issued', 'active'].includes(pm.status)) throw new BadRequestException('The final inspection is asked for once the approval has been given.');
    if (!pm.requires_inspection) throw new BadRequestException('This kind of approval does not need a final inspection.');
    if ((await this.tenant.query<any>(council, `SELECT 1 FROM property.permit_inspection WHERE permit_id=$1 AND completed_date IS NULL`, [pm.id]))[0]) throw new BadRequestException('An inspection is already asked for or booked.');
    const preferred = asYmd(dto?.preferredDate);
    if (preferred && preferred < today()) throw new BadRequestException('The preferred date is today or later.');
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.permit_inspection (permit_id, inspection_type, preferred_date, request_note, requested_by_customer, requested_at) VALUES ($1,'Final inspection',$2,$3,$4,now()) RETURNING id`,
      [pm.id, preferred, trim(dto?.note, 1000), opts.residentCustomerId || pm.applicant_customer_id || null])).rows[0].id);
    return this.getInspection(council, id);
  }
  async bookInspection(council: string, user: string | null, id: string, dto: any) {
    const i = await this.getInspection(council, id);
    if (i.completedDate) throw new BadRequestException('This inspection is already done.');
    const d = asYmd(dto?.scheduledDate); if (!d || d < today()) throw new BadRequestException('Choose the day, today or later.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.permit_inspection SET scheduled_date=$2, officer_name=coalesce($3, officer_name) WHERE id=$1`, [id, d, trim(dto?.officerName, 200)]));
    await this.tell(council, i.customerId, `${i.permitNumber}: final inspection booked`, `The final inspection is booked for ${d}.`, 'PermitDetail', id);
    return this.getInspection(council, id);
  }
  async recordInspection(council: string, user: string | null, id: string, dto: any) {
    const i = await this.getInspection(council, id);
    if (i.completedDate) throw new BadRequestException('This inspection is already done.');
    const outcome = ['pass', 'fail'].includes(dto?.outcome) ? dto.outcome : null;
    if (!outcome) throw new BadRequestException('Record a pass or a fail.');
    const notes = trim(dto?.notes, 3000);
    if (outcome === 'fail' && !notes) throw new BadRequestException('Say what has to be fixed, as it goes to the holder.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.permit_inspection SET completed_date=current_date, outcome=$2, notes=$3, officer_name=coalesce($4, officer_name),
              certificate_number = CASE WHEN $2='pass' AND $5 THEN (SELECT meta.next_sequence_value('COMPLIANCE_CERT')) ELSE NULL END,
              certificate_issued_at = CASE WHEN $2='pass' AND $5 THEN now() ELSE NULL END WHERE id=$1`,
      [id, outcome, notes, trim(dto?.officerName, 200), dto?.issueCertificate !== false]));
    const r = await this.getInspection(council, id);
    await this.tell(council, i.customerId, `${i.permitNumber}: final inspection ${outcome === 'pass' ? 'passed' : 'not passed'}`,
      outcome === 'pass' ? (r.certificateNumber ? `The work passed. Certificate of compliance ${r.certificateNumber} has been issued.` : 'The work passed.') : `The work did not pass: ${notes} Ask for the inspection again once it is fixed.`, 'PermitDetail', id);
    return r;
  }
  async certificate(council: string, id: string, opts: { residentCustomerId?: string } = {}) {
    const i = await this.getInspection(council, id); this.mine(i.customerId, opts);
    if (!i.certificateNumber) throw new BadRequestException('No certificate has been issued for this inspection.');
    const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[ch]);
    const issued = ymd(new Date(i.certificateIssuedAt));
    return {
      certificateNumber: i.certificateNumber, permitNumber: i.permitNumber, typeName: i.typeName, location: i.location, issuedOn: issued, inspectedOn: i.completedDate,
      html: `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Certificate of compliance ${esc(i.certificateNumber)}</title><style>body{font-family:Arial,sans-serif;margin:40px;color:#222}h1{font-size:22px}table{border-collapse:collapse;margin-top:16px}td{padding:6px 12px 6px 0;vertical-align:top}td:first-child{font-weight:bold}</style></head><body>
<h1>Certificate of compliance</h1><p>The council certifies that the work under the approval below was inspected and found to comply with the approval.</p>
<table><tr><td>Certificate</td><td>${esc(i.certificateNumber)}</td></tr><tr><td>Approval</td><td>${esc(i.permitNumber)}, ${esc(i.typeName)}</td></tr><tr><td>Location</td><td>${esc(i.location)}</td></tr>
<tr><td>Inspected</td><td>${esc(i.completedDate)}${i.officerName ? ` by ${esc(i.officerName)}` : ''}</td></tr><tr><td>Issued</td><td>${esc(issued)}</td></tr>${i.notes ? `<tr><td>Notes</td><td>${esc(i.notes)}</td></tr>` : ''}</table></body></html>`,
    };
  }
  async residentInspections(council: string, customerId: string, permitId: string) {
    const pm = (await this.tenant.query<any>(council, `SELECT pm.id, pm.status, t.requires_inspection FROM property.permit pm JOIN property.permit_type t ON t.id=pm.permit_type_id WHERE pm.id=$1 AND pm.applicant_customer_id=$2`, [isUuid(permitId) ? permitId : null, customerId]))[0];
    if (!pm) throw new NotFoundException('That permit is not on your account');
    const inspections = (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.fiCols} FROM ${CouncilFormsService.fiFrom} WHERE i.permit_id=$1 ORDER BY i.created_at DESC`, [pm.id]))
      .map(CouncilFormsService.fiShape).map((i) => ({ id: i.id, inspectionType: i.inspectionType, state: i.state, preferredDate: i.preferredDate, scheduledDate: i.scheduledDate, completedDate: i.completedDate, outcome: i.outcome, notes: i.outcome === 'fail' ? i.notes : null, certificateNumber: i.certificateNumber }));
    const canAsk = pm.requires_inspection && ['approved', 'issued', 'active'].includes(pm.status) && !inspections.some((i) => !i.completedDate || i.state === 'passed');
    return { needsInspection: !!pm.requires_inspection, canAsk, inspections };
  }

  // =====================================================================================
  //  RATING CATEGORY APPLICATIONS (Rates)
  // =====================================================================================
  private static rcCols = `d.id, d.reference_number AS "referenceNumber", d.assessment_id AS "assessmentId", a.assessment_number AS "assessmentNumber", p.formatted_address AS address,
    d.customer_id AS "customerId", cu.full_name AS "applicantName", d.previous_category_id AS "previousCategoryId", pc.name AS "previousCategory", d.requested_category_id AS "requestedCategoryId", rc.name AS "requestedCategory",
    d.description AS reasons, d.status, d.lodged_date AS "lodgedDate", d.due_on AS "dueOn", d.outcome, d.effective_from AS "effectiveFrom", d.resolved_date AS "resolvedDate", d.lodged_in_app AS "lodgedInApp"`;
  private static rcFrom = `property.rate_dispute d JOIN property.rate_assessment a ON a.id=d.assessment_id LEFT JOIN property.property p ON p.id=a.property_id LEFT JOIN property.customer cu ON cu.id=d.customer_id
    LEFT JOIN property.rating_category pc ON pc.id=d.previous_category_id LEFT JOIN property.rating_category rc ON rc.id=d.requested_category_id`;
  private static rcShape(r: any) { return { ...r, lodgedDate: asYmd(r.lodgedDate), dueOn: asYmd(r.dueOn), effectiveFrom: asYmd(r.effectiveFrom), resolvedDate: asYmd(r.resolvedDate) }; }
  async getCategoryApp(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.rcCols} FROM ${CouncilFormsService.rcFrom} WHERE d.id=$1 AND d.dispute_type='rating_category' AND d.requested_category_id IS NOT NULL`, [isUuid(id) ? id : null]))[0];
    if (!r) throw new NotFoundException('Application not found.');
    return CouncilFormsService.rcShape(r);
  }
  async listCategoryApps(council: string, status?: string) {
    const params: any[] = []; let extra = '';
    if (status) { params.push(status); extra = 'AND d.status=$1'; }
    return (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.rcCols} FROM ${CouncilFormsService.rcFrom} WHERE d.dispute_type='rating_category' AND d.requested_category_id IS NOT NULL ${extra} ORDER BY d.status IN ('open','under_review') DESC, d.due_on NULLS LAST, d.created_at DESC LIMIT 500`, params)).map(CouncilFormsService.rcShape);
  }
  /** The assessments a resident pays or owns. */
  private async myAssessments(council: string, customerId: string) {
    return this.tenant.query<any>(council,
      `SELECT DISTINCT a.id, a.assessment_number AS "assessmentNumber", p.formatted_address AS address, a.rating_category_id AS "categoryId", coalesce(rc.name, a.rating_category) AS category, a.rebate_id AS "rebateId"
         FROM property.rate_assessment a LEFT JOIN property.property p ON p.id=a.property_id LEFT JOIN property.rating_category rc ON rc.id=a.rating_category_id
        WHERE a.is_active AND (a.ratepayer_customer_id=$1 OR a.property_id IN (SELECT property_id FROM property.resident_property_access WHERE customer_id=$1)) ORDER BY 2`, [customerId]);
  }
  async lodgeCategoryApp(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const assessmentId = isUuid(dto?.assessmentId) ? dto.assessmentId : null;
    if (opts.residentCustomerId && !(await this.myAssessments(council, opts.residentCustomerId)).some((a: any) => a.id === assessmentId)) throw new ForbiddenException('That assessment is not on your account.');
    const a = (await this.tenant.query<any>(council, `SELECT id, rating_category_id FROM property.rate_assessment WHERE id=$1`, [assessmentId]))[0];
    if (!a) throw new BadRequestException('Choose the assessment.');
    const cat = (await this.tenant.query<any>(council, `SELECT id FROM property.rating_category WHERE id=$1 AND is_active`, [isUuid(dto?.requestedCategoryId) ? dto.requestedCategoryId : null]))[0];
    if (!cat) throw new BadRequestException('Choose the category you are asking for.');
    if (cat.id === a.rating_category_id) throw new BadRequestException('The land is already in that category.');
    const reasons = trim(dto?.reasons, 4000);
    if (!reasons || reasons.length < 20) throw new BadRequestException('Explain how the land is used and why it should be in that category.');
    if ((await this.tenant.query<any>(council, `SELECT 1 FROM property.rate_dispute WHERE assessment_id=$1 AND dispute_type='rating_category' AND status IN ('open','under_review')`, [a.id]))[0]) throw new BadRequestException('There is already an application waiting for this assessment.');
    const days = await this.rule(council, 'rating_category_days');
    const customerId = this.who(dto, opts);
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.rate_dispute (assessment_id, dispute_type, status, lodged_date, description, reference_number, customer_id, requested_category_id, previous_category_id, due_on, lodged_in_app)
       VALUES ($1,'rating_category','open',current_date,$2,(SELECT meta.next_sequence_value('RATING_CATEGORY_APP')),$3,$4,$5,$6,$7) RETURNING id`,
      [a.id, reasons, customerId, cat.id, a.rating_category_id, days == null ? null : addDays(today(), days), !!opts.residentCustomerId])).rows[0].id);
    return this.getCategoryApp(council, id);
  }
  async decideCategoryApp(council: string, user: string | null, id: string, dto: any) {
    const d = await this.getCategoryApp(council, id);
    if (!['open', 'under_review'].includes(d.status)) throw new BadRequestException('This application is already decided.');
    const uphold = dto?.decision === 'uphold'; const note = trim(dto?.note, 2000);
    if (!['uphold', 'reject'].includes(dto?.decision)) throw new BadRequestException('Uphold or reject the application.');
    if (!note) throw new BadRequestException('Give the reasons for the decision, as they go to the owner.');
    const from = uphold ? (asYmd(dto?.effectiveFrom) || today()) : null;
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.rate_dispute SET status=$2, outcome=$3, effective_from=$4, resolved_date=current_date, decided_by=$5, updated_at=now() WHERE id=$1`, [id, uphold ? 'upheld' : 'rejected', note, from, user]);
      if (uphold) await c.query(`UPDATE property.rate_assessment SET rating_category_id=$2, rating_category=(SELECT code FROM property.rating_category WHERE id=$2), updated_at=now() WHERE id=$1`, [d.assessmentId, d.requestedCategoryId]);
    });
    await this.tell(council, d.customerId, `${d.referenceNumber}: rating category ${uphold ? 'changed' : 'not changed'}`, uphold ? `Your land is in the ${d.requestedCategory} category from ${from}. ${note}` : note, 'RatingCategory', id);
    return this.getCategoryApp(council, id);
  }
  async withdrawCategoryApp(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const d = await this.getCategoryApp(council, id); this.mine(d.customerId, opts);
    if (!['open', 'under_review'].includes(d.status)) throw new BadRequestException('Only a waiting application is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.rate_dispute SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getCategoryApp(council, id);
  }
  async residentCategory(council: string, customerId: string) {
    const applications = (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.rcCols} FROM ${CouncilFormsService.rcFrom} WHERE d.customer_id=$1 AND d.dispute_type='rating_category' AND d.requested_category_id IS NOT NULL ORDER BY d.created_at DESC`, [customerId]))
      .map(CouncilFormsService.rcShape).map((d) => { const { customerId: _c, applicantName: _n, ...rest } = d; return { ...rest, canWithdraw: ['open', 'under_review'].includes(d.status) }; });
    const categories = await this.tenant.query<any>(council, `SELECT id, name FROM property.rating_category WHERE is_active ORDER BY sort_order, name`);
    return { assessments: (await this.myAssessments(council, customerId)).map(({ rebateId: _r, ...a }: any) => a), categories, applications };
  }

  // =====================================================================================
  //  VOLUNTARY REBATES OFFERED IN THE APP (Rates)
  // =====================================================================================
  async voluntaryRebates(council: string) {
    return this.tenant.query<any>(council,
      `SELECT id, code, name, rebate_type AS "rebateType", calc_basis AS "calcBasis", percent, flat_amount AS "flatAmount", max_amount AS "maxAmount", is_active AS "isActive",
              offered_in_app AS "offeredInApp", evidence_kind AS "evidenceKind", app_description AS "appDescription"
         FROM property.rate_rebate WHERE rebate_type IN ('special','senior') ORDER BY name`);
  }
  async offerRebate(council: string, user: string | null, id: string, dto: any) {
    const r = (await this.tenant.query<any>(council, `SELECT id, is_active, rebate_type FROM property.rate_rebate WHERE id=$1`, [isUuid(id) ? id : null]))[0];
    if (!r || !['special', 'senior'].includes(r.rebate_type)) throw new NotFoundException('Rebate not found.');
    const on = dto?.offeredInApp === true;
    if (on && !r.is_active) throw new BadRequestException('Switch the rebate on under Rates, Classifications first.');
    const ev = dto?.evidenceKind === undefined ? undefined : ['none', 'card', 'organisation'].includes(dto.evidenceKind) ? dto.evidenceKind : null;
    if (ev === null) throw new BadRequestException('Evidence is none, a concession card, or the organisation\'s details.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.rate_rebate SET offered_in_app=$2, evidence_kind=coalesce($3, evidence_kind), app_description=coalesce($4, app_description), updated_at=now() WHERE id=$1`, [id, on, ev ?? null, trim(dto?.appDescription, 500)]));
    return this.voluntaryRebates(council);
  }
  private static raCols = `x.id, x.application_number AS "applicationNumber", x.rebate_id AS "rebateId", rb.name AS rebate, rb.evidence_kind AS "evidenceKind", x.assessment_id AS "assessmentId", a.assessment_number AS "assessmentNumber",
    p.formatted_address AS address, x.customer_id AS "customerId", x.applicant_name AS "applicantName", x.card_number AS "cardNumber", x.card_expiry AS "cardExpiry", x.organisation_name AS "organisationName",
    x.organisation_abn AS "organisationAbn", x.organisation_purpose AS "organisationPurpose", x.status, x.decision_note AS "decisionNote", x.lodged_in_app AS "lodgedInApp", x.created_at AS "lodgedAt",
    a.rebate_id AS "currentRebateId", cr.name AS "currentRebate"`;
  private static raFrom = `property.rate_rebate_application x JOIN property.rate_rebate rb ON rb.id=x.rebate_id JOIN property.rate_assessment a ON a.id=x.assessment_id LEFT JOIN property.property p ON p.id=a.property_id LEFT JOIN property.rate_rebate cr ON cr.id=a.rebate_id`;
  private static raShape(r: any) { return { ...r, cardExpiry: asYmd(r.cardExpiry) }; }
  async getRebateApp(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.raCols} FROM ${CouncilFormsService.raFrom} WHERE x.id=$1`, [isUuid(id) ? id : null]))[0];
    if (!r) throw new NotFoundException('Application not found.');
    return CouncilFormsService.raShape(r);
  }
  async listRebateApps(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status) { params.push(status); where = 'WHERE x.status=$1'; }
    return (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.raCols} FROM ${CouncilFormsService.raFrom} ${where} ORDER BY x.status='lodged' DESC, x.created_at DESC LIMIT 500`, params)).map(CouncilFormsService.raShape);
  }
  async lodgeRebateApp(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const rb = (await this.tenant.query<any>(council, `SELECT id, evidence_kind, offered_in_app, is_active FROM property.rate_rebate WHERE id=$1 AND rebate_type IN ('special','senior')`, [isUuid(dto?.rebateId) ? dto.rebateId : null]))[0];
    if (!rb || !rb.is_active || (opts.residentCustomerId && !rb.offered_in_app)) throw new BadRequestException('Choose one of the rebates the council offers.');
    const assessmentId = isUuid(dto?.assessmentId) ? dto.assessmentId : null;
    if (opts.residentCustomerId && !(await this.myAssessments(council, opts.residentCustomerId)).some((a: any) => a.id === assessmentId)) throw new ForbiddenException('That assessment is not on your account.');
    if (!(await this.tenant.query<any>(council, `SELECT 1 FROM property.rate_assessment WHERE id=$1`, [assessmentId]))[0]) throw new BadRequestException('Choose the assessment.');
    let card: string | null = null, expiry: string | null = null, org: string | null = null, abn: string | null = null, purpose: string | null = null;
    if (rb.evidence_kind === 'card') {
      card = String(dto?.cardNumber || '').toUpperCase().replace(/[\s-]/g, '');
      if (!/^\d{9}[A-Z]$/.test(card)) throw new BadRequestException('Enter the number on the card: nine digits and a letter, for example 123456789A.');
      expiry = asYmd(dto?.cardExpiry); if (!expiry || expiry < today()) throw new BadRequestException('Enter the expiry date on the card; an expired card cannot be used.');
    }
    if (rb.evidence_kind === 'organisation') {
      org = trim(dto?.organisationName, 200); purpose = trim(dto?.organisationPurpose, 2000);
      abn = dto?.organisationAbn ? String(dto.organisationAbn).replace(/\s/g, '') : null;
      if (!org) throw new BadRequestException('Enter the organisation\'s name.');
      if (abn && !/^\d{11}$/.test(abn)) throw new BadRequestException('An ABN is 11 digits.');
      if (!purpose || purpose.length < 20) throw new BadRequestException('Describe what the organisation does and how it uses the land.');
    }
    if (dto?.declared !== true) throw new BadRequestException('Confirm the details are true and that the council may check them.');
    const customerId = this.who(dto, opts);
    const name = await this.nameOf(council, customerId, dto?.applicantName);
    try {
      const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
        `INSERT INTO property.rate_rebate_application (application_number, rebate_id, assessment_id, customer_id, applicant_name, card_number, card_expiry, organisation_name, organisation_abn, organisation_purpose, declared, lodged_in_app, created_by)
         VALUES ((SELECT meta.next_sequence_value('REBATE_APP')),$1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10,$11) RETURNING id`,
        [rb.id, assessmentId, customerId, name, card, expiry, org, abn, purpose, !!opts.residentCustomerId, user])).rows[0].id);
      return this.getRebateApp(council, id);
    } catch (e: any) {
      if (String(e?.code) === '23505') throw new BadRequestException('There is already an application for this rebate on this assessment.');
      throw e;
    }
  }
  async decideRebateApp(council: string, user: string | null, id: string, dto: any) {
    const x = await this.getRebateApp(council, id);
    if (x.status !== 'lodged') throw new BadRequestException('This application is already decided.');
    const approve = dto?.decision === 'approve'; const note = trim(dto?.note, 2000);
    if (!['approve', 'decline'].includes(dto?.decision)) throw new BadRequestException('Approve or decline the application.');
    if (!approve && !note) throw new BadRequestException('Give the reasons, as they go to the applicant.');
    if (approve && x.currentRebateId && x.currentRebateId !== x.rebateId) throw new BadRequestException(`This assessment already has the ${x.currentRebate}. An assessment carries one rebate; end that one first if this should replace it.`);
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.rate_rebate_application SET status=$2, decision_note=$3, decided_by=$4, decided_at=now(), updated_at=now() WHERE id=$1`, [id, approve ? 'approved' : 'declined', note, user]);
      if (approve) await c.query(`UPDATE property.rate_assessment SET rebate_id=$2, updated_at=now() WHERE id=$1`, [x.assessmentId, x.rebateId]);
    });
    await this.tell(council, x.customerId, `${x.applicationNumber}: ${x.rebate} ${approve ? 'approved' : 'not approved'}`, approve ? `The rebate is on assessment ${x.assessmentNumber} and shows on your next rates notice.${note ? ' ' + note : ''}` : note!, 'RateRebates', id);
    return this.getRebateApp(council, id);
  }
  async withdrawRebateApp(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const x = await this.getRebateApp(council, id); this.mine(x.customerId, opts);
    if (x.status !== 'lodged') throw new BadRequestException('Only a waiting application is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.rate_rebate_application SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getRebateApp(council, id);
  }
  async residentRebates(council: string, customerId: string) {
    const rebates = await this.tenant.query<any>(council, `SELECT id, name, app_description AS description, evidence_kind AS "evidenceKind" FROM property.rate_rebate WHERE is_active AND offered_in_app AND rebate_type IN ('special','senior') ORDER BY name`);
    const applications = (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.raCols} FROM ${CouncilFormsService.raFrom} WHERE x.customer_id=$1 ORDER BY x.created_at DESC`, [customerId]))
      .map(CouncilFormsService.raShape).map((x) => ({ id: x.id, applicationNumber: x.applicationNumber, rebate: x.rebate, assessmentNumber: x.assessmentNumber, address: x.address, cardNumber: mask(x.cardNumber), organisationName: x.organisationName, status: x.status, decisionNote: x.decisionNote, canWithdraw: x.status === 'lodged' }));
    return { rebates, assessments: (await this.myAssessments(council, customerId)).map(({ rebateId: _r, categoryId: _c, ...a }: any) => a), applications };
  }

  // =====================================================================================
  //  BINS FOR A PROPERTY (Waste)
  // =====================================================================================
  private static brCols = `r.id, r.request_number AS "requestNumber", r.property_id AS "propertyId", p.formatted_address AS address, r.customer_id AS "customerId", r.applicant_name AS "applicantName",
    r.kind, r.bin_type_id AS "binTypeId", bt.name AS "binType", bt.short_name AS "binShort", r.size_litres AS "sizeLitres", r.quantity, r.reason, r.status, r.annual_charge AS "annualCharge", r.delivery_fee AS "deliveryFee",
    r.invoice_id AS "invoiceId", r.delivered_on AS "deliveredOn", r.decision_note AS "decisionNote", r.lodged_in_app AS "lodgedInApp", r.created_at AS "lodgedAt"`;
  private static brFrom = `property.waste_bin_request r JOIN property.property p ON p.id=r.property_id JOIN property.waste_bin_type bt ON bt.id=r.bin_type_id`;
  private static brShape(r: any) { return { ...r, annualCharge: money(r.annualCharge), deliveryFee: money(r.deliveryFee), deliveredOn: asYmd(r.deliveredOn), kindLabel: BIN_KIND[r.kind] || r.kind }; }
  async getBinRequest(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.brCols} FROM ${CouncilFormsService.brFrom} WHERE r.id=$1`, [isUuid(id) ? id : null]))[0];
    if (!r) throw new NotFoundException('Request not found.');
    return CouncilFormsService.brShape(r);
  }
  async listBinRequests(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status) { params.push(status); where = 'WHERE r.status=$1'; }
    return (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.brCols} FROM ${CouncilFormsService.brFrom} ${where} ORDER BY r.status IN ('lodged','approved') DESC, r.created_at DESC LIMIT 500`, params)).map(CouncilFormsService.brShape);
  }
  async binTypes(council: string) {
    return this.tenant.query<any>(council, `SELECT id, name, short_name AS "shortName", lid_colour_name AS "lidColour" FROM property.waste_bin_type WHERE is_active ORDER BY sort_order, name`);
  }
  async lodgeBinRequest(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const propertyId = String(dto?.propertyId || '');
    if (opts.residentCustomerId && !(await this.ownsProperty(council, opts.residentCustomerId, propertyId))) throw new ForbiddenException('That property is not on your account.');
    if (!(await this.tenant.query<any>(council, `SELECT 1 FROM property.property WHERE id=$1`, [isUuid(propertyId) ? propertyId : null]))[0]) throw new BadRequestException('Choose the property.');
    const kind = Object.keys(BIN_KIND).includes(dto?.kind) ? dto.kind : null;
    if (!kind) throw new BadRequestException('Choose what you need: an extra bin, a larger or smaller bin, or to give an extra bin back.');
    const bt = (await this.tenant.query<any>(council, `SELECT id FROM property.waste_bin_type WHERE id=$1 AND is_active`, [isUuid(dto?.binTypeId) ? dto.binTypeId : null]))[0];
    if (!bt) throw new BadRequestException('Choose the bin.');
    const qty = dto?.quantity == null || dto.quantity === '' ? 1 : Number(dto.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 10) throw new BadRequestException('Between 1 and 10 bins.');
    const size = dto?.sizeLitres == null || dto.sizeLitres === '' ? null : Number(dto.sizeLitres);
    if (['larger', 'smaller'].includes(kind) && (!Number.isInteger(size) || size! < 40 || size! > 1500)) throw new BadRequestException('Give the bin size you need, in litres.');
    if (kind === 'return_additional') {
      const have = (await this.tenant.query<any>(council, `SELECT extra_quantity FROM property.waste_property_bin WHERE property_id=$1 AND bin_type_id=$2`, [propertyId, bt.id]))[0]?.extra_quantity || 0;
      if (have < qty) throw new BadRequestException(have ? `The property has ${have} extra bin${have === 1 ? '' : 's'} of that kind.` : 'The property has no extra bin of that kind to give back.');
    }
    const customerId = this.who(dto, opts);
    const name = await this.nameOf(council, customerId, dto?.applicantName);
    try {
      const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
        `INSERT INTO property.waste_bin_request (request_number, property_id, customer_id, applicant_name, kind, bin_type_id, size_litres, quantity, reason, lodged_in_app, created_by)
         VALUES ((SELECT meta.next_sequence_value('BIN_REQUEST')),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [propertyId, customerId, name, kind, bt.id, ['larger', 'smaller'].includes(kind) ? size : null, qty, trim(dto?.reason, 1000), !!opts.residentCustomerId, user])).rows[0].id);
      return this.getBinRequest(council, id);
    } catch (e: any) {
      if (String(e?.code) === '23505') throw new BadRequestException('There is already a request waiting for that bin at this property.');
      throw e;
    }
  }
  async approveBinRequest(council: string, user: string | null, id: string, dto: any) {
    const r = await this.getBinRequest(council, id);
    if (r.status !== 'lodged') throw new BadRequestException('Only a new request is approved.');
    const annual = r.kind === 'additional' ? await this.rule(council, 'waste_extra_bin_annual') : null;
    if (r.kind === 'additional' && annual == null) throw new BadRequestException('Set and confirm the annual charge for an extra bin.');
    const fee = r.kind === 'return_additional' ? 0 : await this.rule(council, 'waste_bin_delivery_fee');
    if (fee == null) throw new BadRequestException('Set and confirm the bin delivery fee (it can be 0).');
    const waive = dto?.waiveDelivery === true;
    if (waive && !trim(dto?.note)) throw new BadRequestException('Record why the delivery fee is waived.');
    let invoiceId: string | null = null;
    const deliveryTotal = waive ? 0 : Math.round(fee * r.quantity * 100) / 100;
    if (deliveryTotal > 0.005 && r.customerId) {
      const debtor = await this.debtorFor(council, user, r.customerId);
      invoiceId = (await this.ar.createInvoice(council, user, { debtorId: debtor, description: `Bin delivery, ${r.requestNumber}`, lines: [{ description: `${r.kindLabel}: ${r.binType}, delivery`, quantity: r.quantity, unitPrice: fee, taxable: false }] })).id;
    }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.waste_bin_request SET status='approved', annual_charge=$2, delivery_fee=$3, invoice_id=$4, decision_note=$5, decided_by=$6, decided_at=now(), updated_at=now() WHERE id=$1`,
      [id, annual == null ? null : annual * r.quantity, deliveryTotal, invoiceId, trim(dto?.note, 1000), user]));
    await this.tell(council, r.customerId, `${r.requestNumber}: approved`, `${r.kindLabel} (${r.binType}) for ${r.address} is approved.${deliveryTotal > 0 ? ` The delivery fee of $${deliveryTotal.toFixed(2)} is on an invoice in the app.` : ''}${annual != null ? ` The annual charge of $${(annual * r.quantity).toFixed(2)} is added to your rates.` : ''}`, 'BinChanges', id);
    return this.getBinRequest(council, id);
  }
  async deliverBinRequest(council: string, user: string | null, id: string, dto: any) {
    const r = await this.getBinRequest(council, id);
    if (r.status !== 'approved') throw new BadRequestException('Only an approved request is delivered.');
    const on = asYmd(dto?.deliveredOn) || today();
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.waste_bin_request SET status='delivered', delivered_on=$2, updated_at=now() WHERE id=$1`, [id, on]);
      if (r.kind === 'additional') {
        await c.query(`INSERT INTO property.waste_property_bin (property_id, bin_type_id, extra_quantity, annual_charge, from_date, request_id) VALUES ($1,$2,$3,$4,$5,$6)
                        ON CONFLICT (property_id, bin_type_id) DO UPDATE SET extra_quantity = property.waste_property_bin.extra_quantity + EXCLUDED.extra_quantity,
                          annual_charge = coalesce(property.waste_property_bin.annual_charge, 0) + coalesce(EXCLUDED.annual_charge, 0), request_id=EXCLUDED.request_id, updated_at=now()`,
          [r.propertyId, r.binTypeId, r.quantity, r.annualCharge, on, id]);
      } else if (r.kind === 'return_additional') {
        await c.query(`UPDATE property.waste_property_bin SET annual_charge = CASE WHEN extra_quantity > 0 THEN round(coalesce(annual_charge, 0) * greatest(extra_quantity - $3, 0) / extra_quantity, 2) END,
                              extra_quantity = greatest(extra_quantity - $3, 0), request_id=$4, updated_at=now() WHERE property_id=$1 AND bin_type_id=$2`, [r.propertyId, r.binTypeId, r.quantity, id]);
      } else {
        await c.query(`INSERT INTO property.waste_property_bin (property_id, bin_type_id, size_litres, from_date, request_id) VALUES ($1,$2,$3,$4,$5)
                        ON CONFLICT (property_id, bin_type_id) DO UPDATE SET size_litres=EXCLUDED.size_litres, request_id=EXCLUDED.request_id, updated_at=now()`, [r.propertyId, r.binTypeId, r.sizeLitres, on, id]);
      }
    });
    await this.tell(council, r.customerId, `${r.requestNumber}: done`, r.kind === 'return_additional' ? `The extra bin has been collected from ${r.address}.` : `The bin has been delivered to ${r.address}.`, 'BinChanges', id);
    return this.getBinRequest(council, id);
  }
  async declineBinRequest(council: string, user: string | null, id: string, dto: any) {
    const r = await this.getBinRequest(council, id);
    if (r.status !== 'lodged') throw new BadRequestException('Only a new request is declined.');
    const note = trim(dto?.note, 2000); if (!note) throw new BadRequestException('Give the reason, as it goes to the household.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.waste_bin_request SET status='declined', decision_note=$2, decided_by=$3, decided_at=now(), updated_at=now() WHERE id=$1`, [id, note, user]));
    await this.tell(council, r.customerId, `${r.requestNumber}: not approved`, note, 'BinChanges', id);
    return this.getBinRequest(council, id);
  }
  async withdrawBinRequest(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const r = await this.getBinRequest(council, id); this.mine(r.customerId, opts);
    if (r.status !== 'lodged') throw new BadRequestException('Only a request not yet approved is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.waste_bin_request SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getBinRequest(council, id);
  }
  /** Every property with extra bins, and the annual charge, for the rates levy. */
  async binLevyList(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT b.property_id AS "propertyId", p.formatted_address AS address, a.assessment_number AS "assessmentNumber", bt.name AS "binType", b.extra_quantity AS "extraQuantity", b.size_litres AS "sizeLitres", b.annual_charge AS "annualCharge", b.from_date AS "fromDate"
         FROM property.waste_property_bin b JOIN property.property p ON p.id=b.property_id JOIN property.waste_bin_type bt ON bt.id=b.bin_type_id
         LEFT JOIN LATERAL (SELECT assessment_number FROM property.rate_assessment WHERE property_id=b.property_id AND is_active ORDER BY assessment_number LIMIT 1) a ON true
        WHERE b.extra_quantity > 0 ORDER BY p.formatted_address`)).map((r) => ({ ...r, annualCharge: money(r.annualCharge), fromDate: asYmd(r.fromDate) }));
  }
  async residentBins(council: string, customerId: string) {
    const properties = await this.myProperties(council, customerId);
    const ids = properties.map((p: any) => p.id);
    const bins = ids.length ? (await this.tenant.query<any>(council,
      `SELECT b.property_id AS "propertyId", bt.name AS "binType", b.extra_quantity AS "extraQuantity", b.size_litres AS "sizeLitres" FROM property.waste_property_bin b JOIN property.waste_bin_type bt ON bt.id=b.bin_type_id WHERE b.property_id = ANY($1::uuid[])`, [ids])) : [];
    const requests = (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.brCols} FROM ${CouncilFormsService.brFrom} WHERE r.customer_id=$1 ORDER BY r.created_at DESC`, [customerId]))
      .map(CouncilFormsService.brShape).map((r) => { const { customerId: _c, applicantName: _n, invoiceId: _i, ...rest } = r; return { ...rest, canWithdraw: r.status === 'lodged' }; });
    return { properties, binTypes: await this.binTypes(council), bins, requests, charges: { extraBinAnnual: await this.rule(council, 'waste_extra_bin_annual'), deliveryFee: await this.rule(council, 'waste_bin_delivery_fee') } };
  }

  // =====================================================================================
  //  NATURE STRIP MOWING HELP (Job Costing)
  // =====================================================================================
  private static nsCols = `n.id, n.request_number AS "requestNumber", n.property_id AS "propertyId", p.formatted_address AS address, n.customer_id AS "customerId", n.applicant_name AS "applicantName",
    n.reason, n.lives_there AS "livesThere", n.year_ends_on AS "yearEndsOn", n.status, n.evidence_sighted AS "evidenceSighted", n.job_schedule_id AS "jobScheduleId", s.next_due AS "nextMow",
    n.decision_note AS "decisionNote", n.lodged_in_app AS "lodgedInApp", n.created_at AS "lodgedAt"`;
  private static nsFrom = `property.nature_strip_assistance n JOIN property.property p ON p.id=n.property_id LEFT JOIN property.job_schedule s ON s.id=n.job_schedule_id`;
  private static nsShape(r: any) { return { ...r, yearEndsOn: asYmd(r.yearEndsOn), nextMow: asYmd(r.nextMow) }; }
  async getNatureStrip(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.nsCols} FROM ${CouncilFormsService.nsFrom} WHERE n.id=$1`, [isUuid(id) ? id : null]))[0];
    if (!r) throw new NotFoundException('Request not found.');
    return CouncilFormsService.nsShape(r);
  }
  async listNatureStrip(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status) { params.push(status); where = 'WHERE n.status=$1'; }
    return (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.nsCols} FROM ${CouncilFormsService.nsFrom} ${where} ORDER BY n.status='lodged' DESC, n.year_ends_on DESC, n.created_at DESC LIMIT 500`, params)).map(CouncilFormsService.nsShape);
  }
  async lodgeNatureStrip(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const propertyId = String(dto?.propertyId || '');
    if (opts.residentCustomerId && !(await this.ownsProperty(council, opts.residentCustomerId, propertyId))) throw new ForbiddenException('That property is not on your account.');
    if (!(await this.tenant.query<any>(council, `SELECT 1 FROM property.property WHERE id=$1`, [isUuid(propertyId) ? propertyId : null]))[0]) throw new BadRequestException('Choose the property.');
    if (dto?.livesThere !== true) throw new BadRequestException('Help is for a household that owns and lives at the property.');
    const reason = trim(dto?.reason, 2000);
    if (!reason || reason.length < 15) throw new BadRequestException('Say why the nature strip cannot be mown by the household.');
    const customerId = this.who(dto, opts);
    const name = await this.nameOf(council, customerId, dto?.applicantName);
    try {
      const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
        `INSERT INTO property.nature_strip_assistance (request_number, property_id, customer_id, applicant_name, reason, lives_there, year_ends_on, lodged_in_app, created_by)
         VALUES ((SELECT meta.next_sequence_value('NATURE_STRIP')),$1,$2,$3,$4,true,$5,$6,$7) RETURNING id`,
        [propertyId, customerId, name, reason, yearEnd(today()), !!opts.residentCustomerId, user])).rows[0].id);
      return this.getNatureStrip(council, id);
    } catch (e: any) {
      if (String(e?.code) === '23505') throw new BadRequestException('There is already a request, or help in place, for this property this financial year.');
      throw e;
    }
  }
  async approveNatureStrip(council: string, user: string | null, id: string, dto: any) {
    const n = await this.getNatureStrip(council, id);
    if (n.status !== 'lodged') throw new BadRequestException('Only a new request is approved.');
    if (dto?.evidenceSighted !== true) throw new BadRequestException('Record that the evidence of need has been seen.');
    const interval = await this.rule(council, 'nature_strip_interval_days');
    if (interval == null) throw new BadRequestException('Set and confirm how often an approved nature strip is mown.');
    const first = asYmd(dto?.firstMow) || addDays(today(), 7);
    if (first > n.yearEndsOn!) throw new BadRequestException('The first mow is before the end of the financial year.');
    await this.tenant.withUser(council, user, async (c) => {
      const s = (await c.query(
        `INSERT INTO property.job_schedule (name, description, property_id, frequency, interval_days, next_due, lead_days, duration_days, ends_on, is_active, created_by)
         VALUES ($1,$2,$3,'days',$4,$5,3,0,$6,true,$7) RETURNING id`,
        [`Nature strip mowing, ${n.address}`.slice(0, 200), `Mowing help approved under ${n.requestNumber}.`, n.propertyId, interval, first, n.yearEndsOn, user])).rows[0].id;
      await c.query(`UPDATE property.nature_strip_assistance SET status='approved', evidence_sighted=true, job_schedule_id=$2, decision_note=$3, decided_by=$4, decided_at=now(), updated_at=now() WHERE id=$1`, [id, s, trim(dto?.note, 1000), user]);
    });
    await this.tell(council, n.customerId, `${n.requestNumber}: mowing help approved`, `The council will mow the nature strip at ${n.address} about every ${interval} days from ${first} until ${n.yearEndsOn}. Ask again for the next financial year.`, 'NatureStrip', id);
    return this.getNatureStrip(council, id);
  }
  async declineNatureStrip(council: string, user: string | null, id: string, dto: any) {
    const n = await this.getNatureStrip(council, id);
    if (!['lodged', 'approved'].includes(n.status)) throw new BadRequestException('That step does not follow from where the request is.');
    const note = trim(dto?.note, 2000); if (!note) throw new BadRequestException('Give the reason, as it goes to the household.');
    const to = n.status === 'approved' ? 'ended' : 'declined';
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.nature_strip_assistance SET status=$2, decision_note=$3, decided_by=$4, decided_at=now(), updated_at=now() WHERE id=$1`, [id, to, note, user]);
      if (n.jobScheduleId) await c.query(`UPDATE property.job_schedule SET is_active=false, updated_at=now() WHERE id=$1`, [n.jobScheduleId]);
    });
    await this.tell(council, n.customerId, `${n.requestNumber}: ${to === 'ended' ? 'mowing help ended' : 'not approved'}`, note, 'NatureStrip', id);
    return this.getNatureStrip(council, id);
  }
  async withdrawNatureStrip(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const n = await this.getNatureStrip(council, id); this.mine(n.customerId, opts);
    if (!['lodged', 'approved'].includes(n.status)) throw new BadRequestException('Only a request or help in place is withdrawn.');
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.nature_strip_assistance SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]);
      if (n.jobScheduleId) await c.query(`UPDATE property.job_schedule SET is_active=false, updated_at=now() WHERE id=$1`, [n.jobScheduleId]);
    });
    return this.getNatureStrip(council, id);
  }
  async residentNatureStrip(council: string, customerId: string) {
    const requests = (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.nsCols} FROM ${CouncilFormsService.nsFrom} WHERE n.customer_id=$1 ORDER BY n.created_at DESC`, [customerId]))
      .map(CouncilFormsService.nsShape).map((n) => { const { customerId: _c, applicantName: _a, jobScheduleId: _j, evidenceSighted: _e, ...rest } = n; return { ...rest, canWithdraw: ['lodged', 'approved'].includes(n.status) }; });
    return { offered: (await this.rule(council, 'nature_strip_interval_days')) != null, properties: await this.myProperties(council, customerId), requests };
  }

  // ---- the resident's personal information requests --------------------------------------
  async residentPersonalInfo(council: string, customerId: string) {
    return (await this.tenant.query<any>(council, `SELECT ${CouncilFormsService.piCols} FROM property.personal_info_request r LEFT JOIN property.customer c ON c.id=r.customer_id WHERE r.customer_id=$1 ORDER BY r.created_at DESC`, [customerId]))
      .map(CouncilFormsService.piShape).map((r) => ({ id: r.id, requestNumber: r.requestNumber, kind: r.kind, detail: r.detail, wantedChange: r.wantedChange, status: r.status, dueOn: r.dueOn, response: r.status === 'completed' ? r.response : null, decisionNote: r.status === 'declined' ? r.decisionNote : null, lodgedAt: r.lodgedAt, canWithdraw: ['lodged', 'in_progress'].includes(r.status) }));
  }
}

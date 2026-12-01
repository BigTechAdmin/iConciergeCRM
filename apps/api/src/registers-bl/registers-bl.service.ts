import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * BUSINESS NAMES AND LIQUOR LICENCES (build 19a).
 *
 * The fourth Norfolk Island build-out: a register of business names (no two
 * live at once, holders as history, renewals and lapsing) and a register of
 * liquor licences (class, premises, nominee as history, conditions, compliance
 * inspections with breaches to be put right by a date).
 *
 * THE RULES THIS HOLDS TO
 *   - A business name is compared on its key: case, punctuation, "the", "and"
 *     or "&", and the words Pty, Ltd, Limited and Proprietary make no
 *     difference. A name live (pending or registered) for one business cannot
 *     be registered for another.
 *   - A resident can check whether a name is free; they are told yes or no,
 *     never who holds it.
 *   - A change of holder (or of nominee) ends one and starts the next.
 *   - A breach found on inspection must say what was found and the date it is
 *     to be put right by. Whether an unrectified breach stops a renewal is the
 *     council's rule.
 *   - Renewals run from the current expiry. Every fee and rule is the
 *     council's to set and confirm.
 *   - A resident sees only names they hold and licences they hold.
 * ===========================================================================*/

export const ENTITY_TYPES = ['individual', 'partnership', 'company', 'trust', 'association', 'other'] as const;
export const LIQ_CLASSES: Record<string, string> = { general: 'General', on_premises: 'On-premises', packaged: 'Packaged', club: 'Club', limited: 'Limited', producer: 'Producer' };
const trim = (v: any, max = 200): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asYmd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? ymd(v) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const addYears = (iso: string, n: number) => { const [y, m, d] = iso.split('-').map(Number); return ymd(new Date(y + n, m - 1, d)); };
/** The comparison key of a business name. */
export const nameKey = (s: string) => ` ${String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ')} `
  .replace(/ (the|and|pty|ltd|limited|proprietary|co|company) /g, ' ').replace(/ (the|and|pty|ltd|limited|proprietary|co|company) /g, ' ').replace(/\s+/g, '');

@Injectable()
export class RegistersBlService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService) {}

  // ---- fees and rules ---------------------------------------------------------
  async fees(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT code, label, amount, confirmed_at AS "confirmedAt" FROM property.reg_fee ORDER BY code`);
    return rows.map((r) => ({ ...r, amount: r.amount == null ? null : Number(r.amount), confirmed: !!r.confirmedAt }));
  }
  async saveFee(council: string, user: string | null, code: string, dto: any) {
    const amount = dto?.amount === '' || dto?.amount == null ? null : Number(dto.amount);
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) throw new BadRequestException('The amount is 0 or more.');
    if (code === 'liq_breach_blocks_renewal' && amount != null && amount !== 0 && amount !== 1) throw new BadRequestException('This rule is 1 (yes) or 0 (no).');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.reg_fee SET amount=$2,
              confirmed_at = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_at END,
              confirmed_by = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_by END, updated_at=now()
        WHERE code=$1 RETURNING code`, [code, amount]));
    if (!r.rowCount) throw new NotFoundException('That is not one of these fees or rules.');
    return this.fees(council);
  }
  async confirmFee(council: string, user: string | null, code: string) {
    const f = (await this.tenant.query<any>(council, `SELECT amount FROM property.reg_fee WHERE code=$1`, [code]))[0];
    if (!f) throw new NotFoundException('That is not one of these fees or rules.');
    if (f.amount == null) throw new BadRequestException('Set it before confirming it.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.reg_fee SET confirmed_at=now(), confirmed_by=$2, updated_at=now() WHERE code=$1`, [code, user]));
    return this.fees(council);
  }
  private async rule(council: string, code: string, what: string) {
    const f = (await this.tenant.query<any>(council, `SELECT label, amount, confirmed_at FROM property.reg_fee WHERE code=$1`, [code]))[0];
    if (!f || !f.confirmed_at) throw new BadRequestException(`The council has not confirmed the ${what} yet.`);
    return { label: f.label as string, amount: Number(f.amount) };
  }
  private async invoice(council: string, user: string | null, customerId: string | null, label: string, amount: number, ref: string) {
    if (!customerId || amount <= 0.005) return null;
    let debtor = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [customerId]))[0]?.id;
    if (!debtor) {
      const cust = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]))[0];
      debtor = (await this.ar.saveDebtor(council, user, { name: cust?.full_name || 'Customer', email: cust?.email || null, phone: cust?.phone || null, customerId })).id;
    }
    const inv = await this.ar.createInvoice(council, user, { debtorId: debtor, description: `${label} ${ref}`, lines: [{ description: `${label} (${ref})`, quantity: 1, unitPrice: r2(amount), taxable: false }] });
    return inv.id as string;
  }

  // ---- business names ---------------------------------------------------------
  async nameAvailable(council: string, name: string) {
    const key = nameKey(name);
    if (key.length < 2) throw new BadRequestException('Give the name to check.');
    const hit = (await this.tenant.query<any>(council, `SELECT 1 FROM property.biz_name WHERE name_key=$1 AND status IN ('pending','registered') LIMIT 1`, [key]))[0];
    return { name: trim(name, 160), available: !hit };
  }
  private static bnCols = `b.id, b.reg_number AS "regNumber", b.name, b.entity_type AS "entityType", b.abn, b.activity, b.address, b.status,
    b.registered_on AS "registeredOn", b.renew_by AS "renewBy", b.term_years AS "termYears", b.applied_in_app AS "appliedInApp", b.decision_note AS "decisionNote",
    h.holder_name AS holder, h.customer_id AS "holderCustomerId"`;
  private static bnShape(r: any) { return { ...r, registeredOn: asYmd(r.registeredOn), renewBy: asYmd(r.renewBy) }; }
  async listNames(council: string, status?: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ${RegistersBlService.bnCols} FROM property.biz_name b LEFT JOIN property.biz_name_holder h ON h.biz_name_id=b.id AND h.to_date IS NULL
        WHERE ($1::text IS NULL OR b.status=$1::text) ORDER BY (b.status='pending') DESC, b.name LIMIT 2000`,
      [status && ['pending', 'registered', 'lapsed', 'cancelled', 'refused'].includes(status) ? status : null]);
    return rows.map(RegistersBlService.bnShape);
  }
  async getName(council: string, id: string) {
    const b = (await this.tenant.query<any>(council, `SELECT ${RegistersBlService.bnCols} FROM property.biz_name b LEFT JOIN property.biz_name_holder h ON h.biz_name_id=b.id AND h.to_date IS NULL WHERE b.id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('That business name is not on the register.');
    const holders = await this.tenant.query<any>(council, `SELECT id, holder_name AS "holderName", customer_id AS "customerId", from_date AS "fromDate", to_date AS "toDate" FROM property.biz_name_holder WHERE biz_name_id=$1 ORDER BY from_date DESC, created_at DESC`, [id]);
    return { ...RegistersBlService.bnShape(b), holders: holders.map((h: any) => ({ ...h, fromDate: asYmd(h.fromDate), toDate: asYmd(h.toDate), current: !h.toDate })) };
  }
  /** Apply for a name. From the counter it can be registered at once; from the app it waits for an officer. */
  async applyName(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const name = trim(dto?.name, 160);
    if (!name || nameKey(name).length < 2) throw new BadRequestException('Give the business name.');
    const type = (ENTITY_TYPES as readonly string[]).includes(dto?.entityType) ? dto.entityType : null;
    if (!type) throw new BadRequestException('Choose the kind of business (individual, partnership, company, trust, association or other).');
    const abn = trim(dto?.abn, 20)?.replace(/\s+/g, '') || null;
    if (abn && !/^\d{11}$/.test(abn)) throw new BadRequestException('An ABN is 11 digits.');
    const years = Number(dto?.termYears ?? 3);
    if (years !== 1 && years !== 3) throw new BadRequestException('A business name is registered for 1 or 3 years.');
    const fee = await this.rule(council, `bn:${years}`, `fee for a business name for ${years} year${years === 1 ? '' : 's'}`);
    const customerId = opts.residentCustomerId || dto?.holderCustomerId || null;
    let holder = opts.residentCustomerId ? null : trim(dto?.holderName, 160);
    if (customerId && !holder) holder = (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [customerId]))[0]?.full_name || null;
    if (!holder) throw new BadRequestException('Name who will hold the business name.');
    const registerNow = !opts.residentCustomerId && dto?.registerNow === true;
    const today = ymd(new Date());
    const id = await this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('BN_NUMBER') AS v`)).rows[0].v;
      const r = await c.query(
        `INSERT INTO property.biz_name (reg_number, name, name_key, entity_type, abn, activity, address, status, registered_on, renew_by, applied_in_app, created_by, term_years)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [num, name, nameKey(name), type, abn, trim(dto?.activity, 300), trim(dto?.address, 200), registerNow ? 'registered' : 'pending',
          registerNow ? today : null, registerNow ? addYears(today, years) : null, !!opts.residentCustomerId, user, years]).catch((e: any) => {
        if (String(e?.code) === '23505') throw new BadRequestException(`“${name}” is already registered, or applied for, by another business. Choose a different name.`);
        throw e;
      });
      await c.query(`INSERT INTO property.biz_name_holder (biz_name_id, customer_id, holder_name, created_by) VALUES ($1,$2,$3,$4)`, [r.rows[0].id, customerId, holder, user]);
      return r.rows[0].id;
    });
    if (registerNow) {
      const inv = await this.invoice(council, user, customerId, `Business name registration, ${years} year${years === 1 ? '' : 's'}`, fee.amount, name);
      if (inv) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.biz_name SET fee_invoice_id=$2 WHERE id=$1`, [id, inv]));
    }
    return this.getName(council, id);
  }
  async decideName(council: string, user: string | null, id: string, dto: any) {
    const b = await this.getName(council, id);
    if (b.status !== 'pending') throw new BadRequestException('This application has already been decided.');
    if (dto?.decision === 'refuse') {
      const note = trim(dto?.note, 500);
      if (!note) throw new BadRequestException('Say why the name is refused. The applicant is told.');
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.biz_name SET status='refused', decision_note=$2, updated_at=now() WHERE id=$1`, [id, note]));
      return this.getName(council, id);
    }
    if (dto?.decision !== 'register') throw new BadRequestException('Register or refuse the name.');
    const years = Number(b.termYears) || 3;
    const fee = await this.rule(council, `bn:${years}`, `fee for a business name for ${years} year${years === 1 ? '' : 's'}`);
    const today = ymd(new Date());
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.biz_name SET status='registered', registered_on=$2, renew_by=$3, decision_note=NULL, updated_at=now() WHERE id=$1`, [id, today, addYears(today, years)]));
    const inv = await this.invoice(council, user, b.holderCustomerId, `Business name registration, ${years} year${years === 1 ? '' : 's'}`, fee.amount, b.name);
    if (inv) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.biz_name SET fee_invoice_id=$2 WHERE id=$1`, [id, inv]));
    return this.getName(council, id);
  }
  async renewName(council: string, user: string | null, id: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const b = await this.getName(council, id);
    if (opts.residentCustomerId && b.holderCustomerId !== opts.residentCustomerId) throw new ForbiddenException('That business name is not one you hold.');
    if (!['registered', 'lapsed'].includes(b.status)) throw new BadRequestException(`A ${b.status} business name is not renewed.`);
    if (b.status === 'lapsed') {
      const clash = (await this.tenant.query<any>(council, `SELECT 1 FROM property.biz_name WHERE name_key=$1 AND status IN ('pending','registered') AND id<>$2`, [nameKey(b.name), id]))[0];
      if (clash) throw new BadRequestException('Since this name lapsed, another business has registered it.');
    }
    const years = Number(dto?.termYears ?? 3);
    if (years !== 1 && years !== 3) throw new BadRequestException('A business name is renewed for 1 or 3 years.');
    const fee = await this.rule(council, `bn:${years}`, `fee for a business name for ${years} year${years === 1 ? '' : 's'}`);
    const today = ymd(new Date());
    const from = b.renewBy && b.renewBy >= today ? b.renewBy : today;
    const to = addYears(from, years);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.biz_name SET status='registered', renew_by=$2, updated_at=now() WHERE id=$1`, [id, to]));
    await this.invoice(council, user, b.holderCustomerId, `Business name renewal, ${years} year${years === 1 ? '' : 's'}`, fee.amount, b.name);
    return { ...(await this.getName(council, id)), renewedTo: to };
  }
  async changeHolder(council: string, user: string | null, id: string, dto: any) {
    const b = await this.getName(council, id);
    if (b.status !== 'registered') throw new BadRequestException('Only a registered name changes holder.');
    let name = trim(dto?.holderName, 160);
    if (dto?.holderCustomerId && !name) name = (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [dto.holderCustomerId]))[0]?.full_name || null;
    if (!name) throw new BadRequestException('Name the new holder.');
    const fee = await this.rule(council, 'bn_holder_change', 'fee for a change of holder');
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.biz_name_holder SET to_date = GREATEST(from_date, current_date - 1), updated_at=now() WHERE biz_name_id=$1 AND to_date IS NULL`, [id]);
      await c.query(`INSERT INTO property.biz_name_holder (biz_name_id, customer_id, holder_name, created_by) VALUES ($1,$2,$3,$4)`, [id, dto?.holderCustomerId || null, name, user]);
    });
    await this.invoice(council, user, dto?.holderCustomerId || null, 'Business name, change of holder', fee.amount, b.name);
    return this.getName(council, id);
  }
  async cancelName(council: string, user: string | null, id: string, dto: any) {
    const note = trim(dto?.note, 500);
    if (!note) throw new BadRequestException('Say why the name is cancelled.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.biz_name SET status='cancelled', decision_note=$2, updated_at=now() WHERE id=$1 AND status IN ('registered','lapsed') RETURNING id`, [id, note]));
    if (!r.rowCount) throw new BadRequestException('Only a registered or lapsed name is cancelled.');
    return this.getName(council, id);
  }

  // ---- liquor licences --------------------------------------------------------
  private static liqCols = `l.id, l.licence_number AS "licenceNumber", l.licence_class AS "licenceClass", l.customer_id AS "customerId", l.licensee_name AS "licenseeName",
    l.premises, l.trading_hours AS "tradingHours", l.status, l.status_note AS "statusNote", l.issued_on AS "issuedOn", l.expires_on AS "expiresOn"`;
  async listLicences(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ${RegistersBlService.liqCols}, n.name AS nominee,
              (SELECT count(*)::int FROM property.liq_inspection i WHERE i.licence_id=l.id AND i.outcome='breach' AND i.rectified_on IS NULL) AS "openBreaches"
         FROM property.liq_licence l LEFT JOIN property.liq_nominee n ON n.licence_id=l.id AND n.to_date IS NULL ORDER BY l.licence_number LIMIT 2000`);
    return rows.map((r) => ({ ...r, issuedOn: asYmd(r.issuedOn), expiresOn: asYmd(r.expiresOn), classLabel: LIQ_CLASSES[r.licenceClass] }));
  }
  async getLicence(council: string, id: string) {
    const l = (await this.tenant.query<any>(council, `SELECT ${RegistersBlService.liqCols} FROM property.liq_licence l WHERE l.id=$1`, [id]))[0];
    if (!l) throw new NotFoundException('That liquor licence is not on the register.');
    const nominees = await this.tenant.query<any>(council, `SELECT id, name, customer_id AS "customerId", from_date AS "fromDate", to_date AS "toDate" FROM property.liq_nominee WHERE licence_id=$1 ORDER BY from_date DESC, created_at DESC`, [id]);
    const conditions = await this.tenant.query<any>(council, `SELECT id, condition, imposed_on AS "imposedOn", removed_on AS "removedOn", removed_note AS "removedNote" FROM property.liq_condition WHERE licence_id=$1 ORDER BY imposed_on`, [id]);
    const inspections = await this.tenant.query<any>(council, `SELECT id, inspected_on AS "inspectedOn", inspector, outcome, findings, rectify_by AS "rectifyBy", rectified_on AS "rectifiedOn" FROM property.liq_inspection WHERE licence_id=$1 ORDER BY inspected_on DESC`, [id]);
    const today = ymd(new Date());
    return { ...l, issuedOn: asYmd(l.issuedOn), expiresOn: asYmd(l.expiresOn), classLabel: LIQ_CLASSES[l.licenceClass],
      nominees: nominees.map((n: any) => ({ ...n, fromDate: asYmd(n.fromDate), toDate: asYmd(n.toDate), current: !n.toDate })),
      conditions: conditions.map((c: any) => ({ ...c, imposedOn: asYmd(c.imposedOn), removedOn: asYmd(c.removedOn), current: !c.removedOn })),
      inspections: inspections.map((i: any) => ({ ...i, inspectedOn: asYmd(i.inspectedOn), rectifyBy: asYmd(i.rectifyBy), rectifiedOn: asYmd(i.rectifiedOn),
        overdue: i.outcome === 'breach' && !i.rectifiedOn && asYmd(i.rectifyBy)! < today })) };
  }
  async issueLicence(council: string, user: string | null, dto: any) {
    const cls = LIQ_CLASSES[dto?.licenceClass] ? dto.licenceClass : null;
    if (!cls) throw new BadRequestException('Choose the licence class.');
    const premises = trim(dto?.premises, 200);
    if (!premises) throw new BadRequestException('Give the licensed premises.');
    let licensee = trim(dto?.licenseeName, 160);
    if (dto?.customerId && !licensee) licensee = (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [dto.customerId]))[0]?.full_name || null;
    if (!licensee) throw new BadRequestException('Name the licensee.');
    const nominee = trim(dto?.nomineeName, 160);
    if (!nominee) throw new BadRequestException('Name the approved manager (nominee).');
    const fee = await this.rule(council, `liq:${cls}`, `fee for a ${LIQ_CLASSES[cls].toLowerCase()} liquor licence`);
    const today = ymd(new Date());
    const id = await this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('LIQ_NUMBER') AS v`)).rows[0].v;
      const r = await c.query(`INSERT INTO property.liq_licence (licence_number, licence_class, customer_id, licensee_name, premises, property_id, trading_hours, issued_on, expires_on, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [num, cls, dto?.customerId || null, licensee, premises, dto?.propertyId || null, trim(dto?.tradingHours, 300), today, addYears(today, 1), user]);
      await c.query(`INSERT INTO property.liq_nominee (licence_id, customer_id, name, created_by) VALUES ($1,$2,$3,$4)`, [r.rows[0].id, dto?.nomineeCustomerId || null, nominee, user]);
      for (const cond of (Array.isArray(dto?.conditions) ? dto.conditions : []).map((x: any) => trim(x, 500)).filter(Boolean)) {
        await c.query(`INSERT INTO property.liq_condition (licence_id, condition, created_by) VALUES ($1,$2,$3)`, [r.rows[0].id, cond, user]);
      }
      return r.rows[0].id;
    });
    await this.invoice(council, user, dto?.customerId || null, `Liquor licence (${LIQ_CLASSES[cls]})`, fee.amount, premises);
    return this.getLicence(council, id);
  }
  async renewLicence(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const l = await this.getLicence(council, id);
    if (opts.residentCustomerId && l.customerId !== opts.residentCustomerId) throw new ForbiddenException('That licence is not one you hold.');
    if (!['current', 'expired'].includes(l.status)) throw new BadRequestException(`A ${l.status} licence is not renewed.`);
    const block = await this.rule(council, 'liq_breach_blocks_renewal', 'rule on whether an unrectified breach stops a renewal');
    const open = l.inspections.filter((i: any) => i.outcome === 'breach' && !i.rectifiedOn);
    if (block.amount === 1 && open.length) throw new BadRequestException(`A breach found on ${open[0].inspectedOn} has not been put right, and under the council’s rule the licence is not renewed until it is.`);
    const fee = await this.rule(council, `liq:${l.licenceClass}`, `fee for a ${l.classLabel.toLowerCase()} liquor licence`);
    const today = ymd(new Date());
    const to = addYears(l.expiresOn >= today ? l.expiresOn : today, 1);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.liq_licence SET expires_on=$2, status='current', updated_at=now() WHERE id=$1`, [id, to]));
    await this.invoice(council, user, l.customerId, `Liquor licence renewal (${l.classLabel})`, fee.amount, l.licenceNumber);
    return { ...(await this.getLicence(council, id)), renewedTo: to };
  }
  async changeNominee(council: string, user: string | null, id: string, dto: any) {
    const l = await this.getLicence(council, id);
    if (l.status !== 'current') throw new BadRequestException('Only a current licence changes nominee.');
    const name = trim(dto?.name, 160);
    if (!name) throw new BadRequestException('Name the new approved manager (nominee).');
    const fee = await this.rule(council, 'liq_nominee_change', 'fee for a change of nominee');
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.liq_nominee SET to_date = GREATEST(from_date, current_date - 1), updated_at=now() WHERE licence_id=$1 AND to_date IS NULL`, [id]);
      await c.query(`INSERT INTO property.liq_nominee (licence_id, customer_id, name, created_by) VALUES ($1,$2,$3,$4)`, [id, dto?.customerId || null, name, user]);
    });
    await this.invoice(council, user, l.customerId, 'Liquor licence, change of nominee', fee.amount, l.licenceNumber);
    return this.getLicence(council, id);
  }
  async addCondition(council: string, user: string | null, id: string, dto: any) {
    const cond = trim(dto?.condition, 500);
    if (!cond) throw new BadRequestException('Write the condition.');
    await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.liq_condition (licence_id, condition, created_by) VALUES ($1,$2,$3)`, [id, cond, user]));
    return this.getLicence(council, id);
  }
  async removeCondition(council: string, user: string | null, conditionId: string, dto: any) {
    const note = trim(dto?.note, 300);
    if (!note) throw new BadRequestException('Say why the condition is removed.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.liq_condition SET removed_on=current_date, removed_note=$2, updated_at=now() WHERE id=$1 AND removed_on IS NULL RETURNING licence_id`, [conditionId, note]));
    if (!r.rowCount) throw new BadRequestException('That condition is not current.');
    return this.getLicence(council, r.rows[0].licence_id);
  }
  async inspect(council: string, user: string | null, id: string, dto: any) {
    const on = asYmd(dto?.inspectedOn);
    if (!on || on > ymd(new Date())) throw new BadRequestException('Give the date of the inspection (not in the future).');
    const outcome = dto?.outcome === 'breach' ? 'breach' : dto?.outcome === 'compliant' ? 'compliant' : null;
    if (!outcome) throw new BadRequestException('Record whether the premises was compliant or in breach.');
    const findings = trim(dto?.findings, 2000);
    const by = asYmd(dto?.rectifyBy);
    if (outcome === 'breach' && (!findings || !by)) throw new BadRequestException('A breach says what was found and the date it is to be put right by.');
    const inspector = trim(dto?.inspector, 120);
    if (!inspector) throw new BadRequestException('Name the inspector.');
    await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.liq_inspection (licence_id, inspected_on, inspector, outcome, findings, rectify_by, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, on, inspector, outcome, findings, outcome === 'breach' ? by : null, user]));
    return this.getLicence(council, id);
  }
  async rectified(council: string, user: string | null, inspectionId: string, dto: any) {
    const on = asYmd(dto?.rectifiedOn) || ymd(new Date());
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.liq_inspection SET rectified_on=$2, updated_at=now() WHERE id=$1 AND outcome='breach' AND rectified_on IS NULL RETURNING licence_id`, [inspectionId, on]));
    if (!r.rowCount) throw new BadRequestException('That is not an open breach.');
    return this.getLicence(council, r.rows[0].licence_id);
  }
  async setLicenceStatus(council: string, user: string | null, id: string, dto: any) {
    const status = ['suspended', 'cancelled', 'surrendered', 'current'].includes(dto?.status) ? dto.status : null;
    if (!status) throw new BadRequestException('Choose suspended, cancelled, surrendered or current.');
    const note = trim(dto?.note, 500);
    if (status !== 'current' && !note) throw new BadRequestException('Give the reason, which the licensee is told.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.liq_licence SET status=$2, status_note=$3, updated_at=now() WHERE id=$1 RETURNING id`, [id, status, status === 'current' ? null : note]));
    if (!r.rowCount) throw new NotFoundException('That liquor licence is not on the register.');
    return this.getLicence(council, id);
  }

  /** Lapse business names past their renewal date and expire liquor licences past theirs. */
  async runLapses(council: string, user: string | null = null) {
    return this.tenant.withUser(council, user, async (c) => {
      const n = await c.query(`UPDATE property.biz_name SET status='lapsed', updated_at=now() WHERE status='registered' AND renew_by < current_date`);
      const l = await c.query(`UPDATE property.liq_licence SET status='expired', updated_at=now() WHERE status='current' AND expires_on < current_date`);
      return { namesLapsed: n.rowCount || 0, licencesExpired: l.rowCount || 0 };
    });
  }

  async dashboard(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.biz_name WHERE status='registered') AS names,
              (SELECT count(*)::int FROM property.biz_name WHERE status='pending') AS "namesWaiting",
              (SELECT count(*)::int FROM property.liq_licence WHERE status='current') AS licences,
              (SELECT count(*)::int FROM property.liq_inspection WHERE outcome='breach' AND rectified_on IS NULL) AS "openBreaches",
              (SELECT count(*)::int FROM property.reg_fee WHERE confirmed_at IS NULL) AS "unconfirmedFees"`))[0];
  }

  // ---- the resident's side ----------------------------------------------------
  async residentMine(council: string, customerId: string) {
    const names = await this.tenant.query<any>(council,
      `SELECT b.id, b.reg_number AS "regNumber", b.name, b.status, b.registered_on AS "registeredOn", b.renew_by AS "renewBy", b.decision_note AS "decisionNote"
         FROM property.biz_name b JOIN property.biz_name_holder h ON h.biz_name_id=b.id AND h.to_date IS NULL WHERE h.customer_id=$1 ORDER BY b.name`, [customerId]);
    const lic = await this.tenant.query<any>(council, `SELECT id FROM property.liq_licence WHERE customer_id=$1 ORDER BY licence_number`, [customerId]);
    const licences: any[] = [];
    for (const { id } of lic) {
      const l = await this.getLicence(council, id);
      licences.push({ id: l.id, licenceNumber: l.licenceNumber, classLabel: l.classLabel, premises: l.premises, status: l.status, expiresOn: l.expiresOn, tradingHours: l.tradingHours,
        nominee: l.nominees.find((n: any) => n.current)?.name || null, statusNote: l.statusNote, conditions: l.conditions.filter((c: any) => c.current).map((c: any) => c.condition),
        openBreaches: l.inspections.filter((i: any) => i.outcome === 'breach' && !i.rectifiedOn).map((i: any) => ({ inspectedOn: i.inspectedOn, findings: i.findings, rectifyBy: i.rectifyBy })) });
    }
    return { names: names.map((n) => ({ ...n, registeredOn: asYmd(n.registeredOn), renewBy: asYmd(n.renewBy), decisionNote: n.status === 'refused' ? n.decisionNote : null })), licences };
  }
}

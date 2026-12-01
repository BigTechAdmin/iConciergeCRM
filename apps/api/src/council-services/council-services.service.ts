import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';
import { COUNCIL_PACKS, HANDLED_ELSEWHERE, SERVICE_GROUPS, PackField } from './council-packs';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * COUNCIL SERVICES (14 November 2026, Changes for Claude v4).
 *
 * The services a council runs that are not modules of their own: licences and
 * registrations, ongoing billed accounts, dated bookings and memberships. The
 * shapes are explained in migration 0473; the types each council runs come
 * from its pack (council-packs.ts) or are added by an officer.
 *
 * THE RULES THIS HOLDS TO
 *   - A type must be CONFIRMED before anything is issued, billed or offered in
 *     the resident app. Confirming is a separate act from editing, and editing
 *     the fee or the term of a confirmed type clears the confirmation, so
 *     nothing is charged on figures nobody has checked.
 *   - A resident sees and changes only their own records: every portal read
 *     and write is scoped to the signed-in customer, from the session.
 *   - Money goes through Accounts Receivable: an invoice on the customer's
 *     debtor account, which the resident pays in My Invoices like any other.
 *   - A billing run for one type and one period runs once.
 * ===========================================================================*/

/** 'request' (20 November 2026, build 29): a one-off application or notice,
 *  such as a change to a service, a notice of moving out, a return or a
 *  contractor's certificate. It is decided, actioned and marked done, with no
 *  term and no billing run. */
const KINDS = ['licence', 'account', 'booking', 'membership', 'request'] as const;
const CYCLES = ['monthly', 'quarterly', 'half_yearly', 'annual'] as const;
const CYCLE_MONTHS: Record<string, number> = { monthly: 1, quarterly: 3, half_yearly: 6, annual: 12 };
const FIELD_TYPES = ['text', 'number', 'date', 'select', 'yesno', 'textarea'];
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** A pg date (or an ISO string) as YYYY-MM-DD, built from local components. */
const asYmd = (v: any): string | null => {
  if (v == null || v === '') return null;
  if (v instanceof Date) return ymd(v);
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};
const addMonths = (iso: string, months: number) => {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1 + months, d); dt.setDate(dt.getDate() - 1);
  return ymd(dt);
};

@Injectable()
export class CouncilServicesService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService) {}

  // ---- types ----------------------------------------------------------------
  private static typeCols = `t.id, t.code, t.name, t.category, t.kind, t.description, t.pack, t.resident_online AS "residentOnline",
    t.requires_approval AS "requiresApproval", t.term_months AS "termMonths", t.billing_cycle AS "billingCycle",
    t.number_prefix AS "numberPrefix", t.fee_amount AS "feeAmount", t.fee_label AS "feeLabel", t.fee_taxable AS "feeTaxable",
    t.unit_label AS "unitLabel", t.unit_rate AS "unitRate", t.daily_capacity AS "dailyCapacity", t.fields,
    t.documents_note AS "documentsNote", t.check_note AS "checkNote", t.revenue_account AS "revenueAccount",
    t.confirmed_at AS "confirmedAt", t.is_active AS "isActive"`;
  private static shapeType(t: any) {
    return { ...t, feeAmount: t.feeAmount == null ? null : Number(t.feeAmount), unitRate: t.unitRate == null ? null : Number(t.unitRate), confirmed: !!t.confirmedAt };
  }

  async listTypes(council: string, opts: { activeOnly?: boolean } = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ${CouncilServicesService.typeCols},
              (SELECT count(*)::int FROM property.csvc_record r WHERE r.type_id = t.id AND r.status IN ('applied','active','suspended')) AS "openRecords"
         FROM property.csvc_type t WHERE ($1::boolean IS NOT TRUE OR t.is_active) ORDER BY t.category, t.name`, [!!opts.activeOnly]);
    return rows.map(CouncilServicesService.shapeType);
  }

  private async getType(council: string, id: string) {
    const t = (await this.tenant.query<any>(council, `SELECT ${CouncilServicesService.typeCols} FROM property.csvc_type t WHERE t.id = $1`, [id]))[0];
    if (!t) throw new NotFoundException('That service type is not there.');
    return CouncilServicesService.shapeType(t);
  }

  private static cleanFields(raw: any): PackField[] {
    const arr = Array.isArray(raw) ? raw : [];
    const out: PackField[] = [];
    const seen = new Set<string>();
    for (const f of arr.slice(0, 30)) {
      const key = String(f?.key || '').trim().replace(/[^A-Za-z0-9_]/g, '').slice(0, 40);
      const label = String(f?.label || '').trim().slice(0, 120);
      if (!key || !label || seen.has(key)) continue;
      seen.add(key);
      const type = FIELD_TYPES.includes(f?.type) ? f.type : 'text';
      const options = type === 'select' ? (Array.isArray(f?.options) ? f.options.map((o: any) => String(o).slice(0, 80)).filter(Boolean).slice(0, 30) : []) : undefined;
      out.push({ key, label, type, required: !!f?.required, ...(options ? { options } : {}) });
    }
    return out;
  }

  async saveType(council: string, user: string | null, dto: any) {
    const name = String(dto?.name || '').trim();
    const code = String(dto?.code || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 30);
    if (!name) throw new BadRequestException('Give the service a name.');
    if (!code) throw new BadRequestException('Give the service a short code.');
    const kind = KINDS.includes(dto?.kind) ? dto.kind : null;
    if (!kind) throw new BadRequestException('Choose what kind of service this is: a licence, an account, a booking, a membership or a one-off application.');
    const billingCycle = kind === 'account' ? (CYCLES.includes(dto?.billingCycle) ? dto.billingCycle : null) : null;
    if (kind === 'account' && !billingCycle) throw new BadRequestException('Choose how often the account is billed.');
    const term = dto?.termMonths === '' || dto?.termMonths == null ? null : Math.round(Number(dto.termMonths));
    if (term != null && (!Number.isFinite(term) || term < 1 || term > 240)) throw new BadRequestException('The term is a number of months from 1 to 240, or blank for no expiry.');
    const fee = dto?.feeAmount === '' || dto?.feeAmount == null ? null : Number(dto.feeAmount);
    if (fee != null && (!Number.isFinite(fee) || fee < 0)) throw new BadRequestException('The fee is an amount of $0 or more.');
    const rate = dto?.unitRate === '' || dto?.unitRate == null ? null : Number(dto.unitRate);
    if (rate != null && (!Number.isFinite(rate) || rate < 0)) throw new BadRequestException('The rate for each unit is an amount of $0 or more.');
    const cap = dto?.dailyCapacity === '' || dto?.dailyCapacity == null ? null : Math.round(Number(dto.dailyCapacity));
    if (cap != null && (!Number.isFinite(cap) || cap < 1)) throw new BadRequestException('The daily capacity is a whole number of 1 or more, or blank for no limit.');
    const prefix = String(dto?.numberPrefix || 'CS').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'CS';
    const fields = CouncilServicesService.cleanFields(dto?.fields);
    const vals = [code, name, String(dto?.category || 'Other services').slice(0, 80), kind, dto?.description || null, !!dto?.residentOnline,
      dto?.requiresApproval !== false, term, billingCycle, prefix, fee, dto?.feeLabel || null, dto?.feeTaxable !== false,
      dto?.unitLabel || null, rate, cap, JSON.stringify(fields), dto?.documentsNote || null, dto?.checkNote || null, dto?.revenueAccount || null, dto?.isActive !== false];
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const before = (await c.query(`SELECT fee_amount, unit_rate, term_months, billing_cycle, kind FROM property.csvc_type WHERE id=$1`, [dto.id])).rows[0];
        if (!before) throw new NotFoundException('That service type is not there.');
        /* Changing what is charged, or for how long, clears the confirmation:
           the council confirms the figures, not the row. */
        const moneyChanged = Number(before.fee_amount ?? -1) !== Number(fee ?? -1) || Number(before.unit_rate ?? -1) !== Number(rate ?? -1)
          || (before.term_months ?? null) !== term || (before.billing_cycle ?? null) !== billingCycle || before.kind !== kind;
        await c.query(
          `UPDATE property.csvc_type SET code=$2, name=$3, category=$4, kind=$5, description=$6, resident_online=$7, requires_approval=$8,
                  term_months=$9, billing_cycle=$10, number_prefix=$11, fee_amount=$12, fee_label=$13, fee_taxable=$14, unit_label=$15,
                  unit_rate=$16, daily_capacity=$17, fields=$18::jsonb, documents_note=$19, check_note=$20, revenue_account=$21, is_active=$22,
                  confirmed_at = CASE WHEN $23::boolean THEN NULL ELSE confirmed_at END,
                  confirmed_by = CASE WHEN $23::boolean THEN NULL ELSE confirmed_by END, updated_at=now()
            WHERE id=$1`, [dto.id, ...vals, moneyChanged]);
        return { id: dto.id, confirmationCleared: moneyChanged };
      }
      const r = await c.query(
        `INSERT INTO property.csvc_type (code, name, category, kind, description, resident_online, requires_approval, term_months, billing_cycle,
                number_prefix, fee_amount, fee_label, fee_taxable, unit_label, unit_rate, daily_capacity, fields, documents_note, check_note,
                revenue_account, is_active, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18,$19,$20,$21,$22) RETURNING id`, [...vals, user]).catch((e: any) => {
        if (String(e?.code) === '23505') throw new BadRequestException(`There is already a service with the code ${code}.`);
        throw e;
      });
      return { id: r.rows[0].id, confirmationCleared: false };
    });
  }

  /** The council confirms a type's fee, term and basis. Refused while the fee
   *  of a charged type is still blank. */
  async confirmType(council: string, user: string | null, id: string) {
    const t = await this.getType(council, id);
    if (t.kind === 'account' && t.feeAmount == null && t.unitRate == null) throw new BadRequestException('Set the charge for the period, or the rate for each unit, before confirming this account type.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.csvc_type SET confirmed_at=now(), confirmed_by=$2, updated_at=now() WHERE id=$1`, [id, user]));
    return { id, confirmed: true };
  }

  // ---- packs ----------------------------------------------------------------
  async listPacks(council: string) {
    const have = new Set((await this.tenant.query<any>(council, `SELECT lower(code) AS c FROM property.csvc_type`)).map((r: any) => r.c));
    return COUNCIL_PACKS.map((p) => ({ code: p.code, council: p.council, source: p.source, types: p.types.length,
      loaded: p.types.filter((t) => have.has(t.code.toLowerCase())).length,
      names: p.types.map((t) => ({ code: t.code, name: t.name, category: t.category, kind: t.kind, loaded: have.has(t.code.toLowerCase()) })),
      /* What a council might look for here that another module already does,
         so nobody sets the same service up twice. */
      handledElsewhere: HANDLED_ELSEWHERE }));
  }

  /** The groups the staff menu lists services under (Utility Accounts,
   *  Registry & Licensing, Council Enterprises). */
  groups() { return SERVICE_GROUPS.map((g) => ({ key: g.key, label: g.label, category: g.category })); }

  /** Load a council's pack: every type it lacks, unconfirmed and with no fee.
   *  A type already there (by code) is left exactly as the council has it. */
  async loadPack(council: string, user: string | null, code: string) {
    const pack = COUNCIL_PACKS.find((p) => p.code === code);
    if (!pack) throw new NotFoundException('That council pack is not there.');
    let added = 0;
    await this.tenant.withUser(council, user, async (c) => {
      for (const t of pack.types) {
        const r = await c.query(
          `INSERT INTO property.csvc_type (code, name, category, kind, description, pack, resident_online, requires_approval, term_months,
                  billing_cycle, number_prefix, fee_label, unit_label, daily_capacity, fields, documents_note, check_note, created_by)
           SELECT $1::text,$2::text,$3::text,$4::text,$5::text,$6::text,$7::boolean,$8::boolean,$9::integer,$10::text,$11::text,$12::text,$13::text,$14::integer,$15::jsonb,$16::text,$17::text,$18::uuid
            WHERE NOT EXISTS (SELECT 1 FROM property.csvc_type WHERE lower(code) = lower($1::text))`,
          [t.code, t.name, t.category, t.kind, t.description, pack.code, !!t.residentOnline, t.requiresApproval !== false, t.termMonths ?? null,
            t.billingCycle ?? null, t.prefix, t.feeLabel ?? null, t.unitLabel ?? null, t.dailyCapacity ?? null, JSON.stringify(t.fields), t.documentsNote ?? null, t.checkNote, user]);
        added += r.rowCount || 0;
      }
    });
    return { pack: pack.code, added, alreadyThere: pack.types.length - added };
  }

  // ---- records --------------------------------------------------------------
  private static recordCols = `r.id, r.reference, r.type_id AS "typeId", t.name AS "typeName", t.kind, t.category, r.customer_id AS "customerId",
    cu.full_name AS customer, r.property_id AS "propertyId", p.formatted_address AS address, r.status, r.starts_on AS "startsOn",
    r.expires_on AS "expiresOn", r.booked_for AS "bookedFor", r.quantity, r.details, r.notes, r.lodged_by AS "lodgedBy",
    r.fee_invoice_id AS "feeInvoiceId", i.invoice_number AS "invoiceNumber", i.balance AS "invoiceBalance", i.total AS "invoiceTotal",
    r.decided_at AS "decidedAt", r.decision_note AS "decisionNote", r.created_at AS "createdAt"`;
  private static recordFrom = `FROM property.csvc_record r JOIN property.csvc_type t ON t.id = r.type_id
    JOIN property.customer cu ON cu.id = r.customer_id LEFT JOIN property.property p ON p.id = r.property_id
    LEFT JOIN property.ar_invoice i ON i.id = r.fee_invoice_id`;
  private static shapeRecord(r: any) {
    return { ...r, startsOn: asYmd(r.startsOn), expiresOn: asYmd(r.expiresOn), bookedFor: asYmd(r.bookedFor),
      quantity: r.quantity == null ? null : Number(r.quantity),
      invoiceBalance: r.invoiceBalance == null ? null : Number(r.invoiceBalance), invoiceTotal: r.invoiceTotal == null ? null : Number(r.invoiceTotal) };
  }

  async listRecords(council: string, q: { typeId?: string; status?: string; search?: string; customerId?: string; group?: string } = {}) {
    // A menu group (Utility Accounts and so on) filters by its category.
    const category = q.group ? (SERVICE_GROUPS.find((g) => g.key === q.group)?.category ?? null) : null;
    if (q.group && !category) throw new BadRequestException('That group of services is not one the menu lists.');
    const rows = await this.tenant.query<any>(council,
      `SELECT ${CouncilServicesService.recordCols} ${CouncilServicesService.recordFrom}
        WHERE ($1::uuid IS NULL OR r.type_id = $1::uuid) AND ($2::text IS NULL OR r.status = $2::text)
          AND ($3::uuid IS NULL OR r.customer_id = $3::uuid)
          AND ($4::text IS NULL OR r.reference ILIKE '%' || $4::text || '%' OR cu.full_name ILIKE '%' || $4::text || '%')
          AND ($5::text IS NULL OR t.category = $5::text)
        ORDER BY r.created_at DESC LIMIT 500`, [q.typeId || null, q.status || null, q.customerId || null, q.search ? String(q.search).slice(0, 80) : null, category]);
    return rows.map(CouncilServicesService.shapeRecord);
  }

  async getRecord(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${CouncilServicesService.recordCols} ${CouncilServicesService.recordFrom} WHERE r.id = $1`, [id]))[0];
    if (!r) throw new NotFoundException('That record is not there.');
    const readings = await this.tenant.query<any>(council,
      `SELECT id, read_on AS "readOn", reading, usage, (charge_id IS NOT NULL) AS billed FROM property.csvc_reading WHERE record_id=$1 ORDER BY read_on DESC LIMIT 50`, [id]);
    const charges = await this.tenant.query<any>(council,
      `SELECT ch.id, ch.amount, ch.description, i.invoice_number AS "invoiceNumber", run.period_from AS "periodFrom", run.period_to AS "periodTo"
         FROM property.csvc_charge ch JOIN property.csvc_charge_run run ON run.id = ch.run_id LEFT JOIN property.ar_invoice i ON i.id = ch.invoice_id
        WHERE ch.record_id=$1 ORDER BY run.period_from DESC LIMIT 50`, [id]);
    /* The questions the service asks, so each answer is shown against its
       question rather than its internal key (build 29). */
    const tf = (await this.tenant.query<any>(council, `SELECT fields FROM property.csvc_type WHERE id=$1`, [r.typeId]))[0];
    const fieldLabels: Record<string, string> = {};
    for (const f of (Array.isArray(tf?.fields) ? tf.fields : [])) if (f?.key) fieldLabels[f.key] = f.label || f.key;
    return { ...CouncilServicesService.shapeRecord(r), fieldLabels,
      readings: readings.map((x: any) => ({ ...x, readOn: asYmd(x.readOn), reading: Number(x.reading), usage: Number(x.usage) })),
      charges: charges.map((x: any) => ({ ...x, amount: Number(x.amount), periodFrom: asYmd(x.periodFrom), periodTo: asYmd(x.periodTo) })) };
  }

  /** Check the answers against the type's own questions. */
  private static checkDetails(fields: PackField[], details: any) {
    const out: Record<string, any> = {};
    const src = details && typeof details === 'object' ? details : {};
    for (const f of fields) {
      let v = src[f.key];
      if (v == null || String(v).trim() === '') { if (f.required) throw new BadRequestException(`“${f.label}” is required.`); continue; }
      if (f.type === 'number') { const n = Number(v); if (!Number.isFinite(n)) throw new BadRequestException(`“${f.label}” must be a number.`); v = n; }
      else if (f.type === 'yesno') v = v === true || v === 'Yes' || v === 'yes' || v === 'true' ? 'Yes' : 'No';
      else if (f.type === 'date') { if (!asYmd(v)) throw new BadRequestException(`“${f.label}” must be a date.`); v = asYmd(v); }
      else if (f.type === 'select') { if (!(f.options || []).includes(String(v))) throw new BadRequestException(`Choose one of the answers offered for “${f.label}”.`); v = String(v); }
      else v = String(v).slice(0, 2000);
      out[f.key] = v;
    }
    return out;
  }

  private async nextReference(c: any, prefix: string) {
    const raw = String((await c.query(`SELECT meta.next_sequence_value('CSVC_NUMBER') AS n`)).rows[0].n || '');
    const digits = raw.replace(/\D/g, '') || String(Date.now() % 1000000);
    return `${prefix}-${digits}`;
  }

  /** Lodge a record, by an officer (any customer) or a resident (themselves). */
  async createRecord(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const t = await this.getType(council, String(dto?.typeId || ''));
    if (!t.isActive) throw new BadRequestException('That service is not offered at the moment.');
    if (!t.confirmed) throw new BadRequestException(`${t.name} has not been confirmed by the council yet (its fee and the rules it relies on), so nothing can be lodged against it.`);
    const resident = !!opts.residentCustomerId;
    if (resident && !t.residentOnline) throw new ForbiddenException('That service cannot be applied for in the app.');
    const customerId = resident ? opts.residentCustomerId! : String(dto?.customerId || '');
    if (!customerId) throw new BadRequestException('Choose the customer.');
    const details = CouncilServicesService.checkDetails(t.fields || [], dto?.details);
    let propertyId: string | null = dto?.propertyId || null;
    if (propertyId && resident) {
      // A resident may name only a property they are currently linked to.
      const ok = (await this.tenant.query<any>(council, `SELECT 1 FROM property.property_role WHERE customer_id=$1 AND property_id=$2 AND is_current LIMIT 1`, [customerId, propertyId]))[0];
      if (!ok) propertyId = null;
    }
    const bookedFor = t.kind === 'booking' ? asYmd(dto?.bookedFor) : null;
    if (t.kind === 'booking' && !bookedFor) throw new BadRequestException('Choose the date.');
    if (bookedFor && resident && bookedFor < ymd(new Date())) throw new BadRequestException('Choose a date from today on.');
    const quantity = dto?.quantity === '' || dto?.quantity == null ? (t.kind === 'booking' ? 1 : null) : Number(dto.quantity);
    if (quantity != null && (!Number.isFinite(quantity) || quantity <= 0 || quantity > 100000)) throw new BadRequestException('The quantity must be more than 0.');
    const startsOn = asYmd(dto?.startsOn) || ymd(new Date());
    return this.tenant.withUser(council, user, async (c) => {
      // A booking within the day's capacity, checked under a lock on the type so two
      // bookings for the last place cannot both be taken.
      if (t.kind === 'booking' && t.dailyCapacity) {
        await c.query(`SELECT id FROM property.csvc_type WHERE id=$1 FOR UPDATE`, [t.id]);
        const used = Number((await c.query(`SELECT COALESCE(sum(quantity),0) AS n FROM property.csvc_record WHERE type_id=$1 AND booked_for=$2 AND status IN ('applied','active','completed')`, [t.id, bookedFor])).rows[0].n);
        if (used + Number(quantity || 1) > t.dailyCapacity) throw new BadRequestException(`${t.name} is full on that date (${Math.max(0, t.dailyCapacity - used)} of ${t.dailyCapacity} left). Choose another date.`);
      }
      const reference = await this.nextReference(c, t.numberPrefix || 'CS');
      const status = t.requiresApproval ? 'applied' : 'active';
      const expiresOn = status === 'active' && t.termMonths ? addMonths(startsOn, t.termMonths) : null;
      const row = (await c.query(
        `INSERT INTO property.csvc_record (reference, type_id, customer_id, property_id, status, starts_on, expires_on, booked_for, quantity, details, notes, lodged_by, created_by, decided_at)
         VALUES ($1,$2,$3,$4,$5,$6::date,$7::date,$8::date,$9,$10::jsonb,$11,$12,$13, CASE WHEN $5::text='active' THEN now() END) RETURNING id`,
        [reference, t.id, customerId, propertyId, status, status === 'active' ? startsOn : null, expiresOn, bookedFor, quantity, JSON.stringify(details),
          resident ? null : (dto?.notes || null), resident ? 'resident' : 'staff', user])).rows[0];
      return { id: row.id, reference, status };
    }).then(async (res) => {
      // A service that needs no decision is charged straight away (licences,
      // memberships and bookings; an account is charged by its billing run).
      if (res.status === 'active' && t.kind !== 'account') await this.raiseFee(council, user, res.id).catch(() => undefined);
      return res;
    });
  }

  /** Approve or decline an application. Approving starts the term and raises the fee. */
  async decide(council: string, user: string | null, id: string, dto: any) {
    const rec = await this.getRecord(council, id);
    if (rec.status !== 'applied') throw new BadRequestException(`This ${rec.status} record has already been decided.`);
    const approve = dto?.decision === 'approve';
    if (!approve && dto?.decision !== 'decline') throw new BadRequestException('Approve or decline the application.');
    if (!approve && !String(dto?.note || '').trim()) throw new BadRequestException('Say why the application is declined. The customer is told.');
    const t = await this.getType(council, rec.typeId);
    const startsOn = asYmd(dto?.startsOn) || ymd(new Date());
    const expiresOn = approve && t.termMonths ? addMonths(startsOn, t.termMonths) : null;
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.csvc_record SET status=$2, starts_on=CASE WHEN $2='active' THEN $3::date ELSE starts_on END, expires_on=$4::date,
              decided_by=$5, decided_at=now(), decision_note=$6, updated_at=now() WHERE id=$1 AND status='applied'`,
      [id, approve ? 'active' : 'declined', startsOn, expiresOn, user, dto?.note || null]));
    if (approve && t.kind !== 'account') await this.raiseFee(council, user, id).catch(() => undefined);
    return this.getRecord(council, id);
  }

  async setStatus(council: string, user: string | null, id: string, dto: any) {
    const next = String(dto?.status || '');
    if (!['suspended', 'active', 'cancelled', 'completed'].includes(next)) throw new BadRequestException('That is not a status a record can be moved to.');
    const rec = await this.getRecord(council, id);
    const allowed: Record<string, string[]> = { active: ['suspended', 'cancelled', 'completed'], suspended: ['active', 'cancelled'], applied: ['cancelled'] };
    if (!(allowed[rec.status] || []).includes(next)) throw new BadRequestException(`A ${rec.status} record cannot be made ${next}.`);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.csvc_record SET status=$2, decision_note=COALESCE($3, decision_note), updated_at=now() WHERE id=$1`, [id, next, dto?.note || null]));
    return this.getRecord(council, id);
  }

  /** Renew a licence or membership: a new record for the next term, linked to this one. */
  async renew(council: string, user: string | null, id: string) {
    const rec = await this.getRecord(council, id);
    const t = await this.getType(council, rec.typeId);
    if (!['licence', 'membership'].includes(t.kind) || !t.termMonths) throw new BadRequestException('Only a licence or membership with a term is renewed.');
    if (!['active', 'expired'].includes(rec.status)) throw new BadRequestException(`A ${rec.status} record cannot be renewed.`);
    if (!t.confirmed) throw new BadRequestException(`${t.name} has not been confirmed by the council, so it cannot be renewed.`);
    const from = rec.expiresOn && rec.expiresOn >= ymd(new Date()) ? (() => { const [y, m, d] = rec.expiresOn!.split('-').map(Number); return ymd(new Date(y, m - 1, d + 1)); })() : ymd(new Date());
    const out = await this.tenant.withUser(council, user, async (c) => {
      const reference = await this.nextReference(c, t.numberPrefix || 'CS');
      const row = (await c.query(
        `INSERT INTO property.csvc_record (reference, type_id, customer_id, property_id, status, starts_on, expires_on, details, lodged_by, created_by, decided_by, decided_at, renewed_from_id)
         VALUES ($1,$2,$3,$4,'active',$5::date,$6::date,$7::jsonb,'staff',$8,$8,now(),$9) RETURNING id`,
        [reference, t.id, rec.customerId, rec.propertyId, from, addMonths(from, t.termMonths!), JSON.stringify(rec.details || {}), user, id])).rows[0];
      if (rec.status === 'expired') await c.query(`UPDATE property.csvc_record SET updated_at=now() WHERE id=$1`, [id]);
      return { id: row.id, reference };
    });
    await this.raiseFee(council, user, out.id).catch(() => undefined);
    return out;
  }

  /** Raise the record's fee as an invoice on the customer's debtor account. */
  async raiseFee(council: string, user: string | null, id: string) {
    const rec = await this.getRecord(council, id);
    if (rec.feeInvoiceId) return { invoiceId: rec.feeInvoiceId, already: true };
    const t = await this.getType(council, rec.typeId);
    if (!t.confirmed) throw new BadRequestException(`${t.name} has not been confirmed by the council, so no fee can be raised.`);
    const qty = t.kind === 'booking' ? Number(rec.quantity || 1) : 1;
    const unit = t.kind === 'booking' && t.unitRate != null ? Number(t.unitRate) : Number(t.feeAmount || 0);
    const gross = r2(unit * qty);
    if (gross <= 0.005) return { invoiceId: null, nothingToCharge: true };
    const net = t.feeTaxable ? r2(gross / 1.1) : gross;
    const inv = await this.ar.createInvoice(council, user, {
      debtorId: await this.debtorForCustomer(council, user, rec.customerId),
      description: `${t.name} ${rec.reference}`,
      lines: [{ description: `${t.feeLabel || t.name}${qty !== 1 ? ` × ${qty} ${t.unitLabel || ''}`.trimEnd() : ''} (${rec.reference})`, quantity: 1, unitPrice: net, taxable: !!t.feeTaxable, revenueAccountCode: t.revenueAccount || undefined }],
    });
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.csvc_record SET fee_invoice_id=$2, updated_at=now() WHERE id=$1 AND fee_invoice_id IS NULL`, [id, inv.id]));
    return { invoiceId: inv.id, invoiceNumber: inv.invoiceNumber };
  }

  private async debtorForCustomer(council: string, user: string | null, customerId: string): Promise<string> {
    const existing = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [customerId]))[0];
    if (existing) return existing.id;
    const cust = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]))[0];
    const d = await this.ar.saveDebtor(council, user, { name: cust?.full_name || 'Resident', email: cust?.email || null, phone: cust?.phone || null, customerId });
    return d.id;
  }

  /** A meter reading on an account. Usage is the difference from the last reading. */
  async addReading(council: string, user: string | null, id: string, dto: any) {
    const rec = await this.getRecord(council, id);
    const t = await this.getType(council, rec.typeId);
    if (t.kind !== 'account' || !t.unitLabel) throw new BadRequestException('Readings are taken only on a metered account.');
    const readOn = asYmd(dto?.readOn) || ymd(new Date());
    const reading = Number(dto?.reading);
    if (!Number.isFinite(reading) || reading < 0) throw new BadRequestException('Give the reading on the meter.');
    const last = rec.readings[0];
    if (last && readOn <= last.readOn) throw new BadRequestException(`The last reading was on ${last.readOn}. A new reading is after it.`);
    if (last && reading < last.reading && !dto?.meterReplaced) throw new BadRequestException(`That is less than the last reading (${last.reading}). If the meter was replaced, say so.`);
    const usage = last && !dto?.meterReplaced ? r2(reading - last.reading) : (dto?.meterReplaced ? 0 : 0);
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.csvc_reading (record_id, read_on, reading, usage, created_by) VALUES ($1,$2::date,$3,$4,$5)`, [id, readOn, reading, usage, user]));
    return this.getRecord(council, id);
  }

  /** What a billing run would charge, account by account, without charging it. */
  async previewRun(council: string, dto: any) {
    const t = await this.getType(council, String(dto?.typeId || ''));
    if (t.kind !== 'account') throw new BadRequestException('Billing runs are for account services.');
    const from = asYmd(dto?.periodFrom), to = asYmd(dto?.periodTo);
    if (!from || !to || to < from) throw new BadRequestException('Give the period the run is for, from and to.');
    const accounts = await this.tenant.query<any>(council,
      `SELECT r.id, r.reference, cu.full_name AS customer,
              (SELECT COALESCE(sum(usage),0) FROM property.csvc_reading x WHERE x.record_id=r.id AND x.charge_id IS NULL AND x.read_on <= $3::date) AS usage
         FROM property.csvc_record r JOIN property.customer cu ON cu.id=r.customer_id
        WHERE r.type_id=$1 AND r.status='active' AND (r.starts_on IS NULL OR r.starts_on <= $3::date)
          AND NOT EXISTS (SELECT 1 FROM property.csvc_charge ch JOIN property.csvc_charge_run run ON run.id=ch.run_id
                           WHERE ch.record_id=r.id AND run.period_from <= $3::date AND run.period_to >= $2::date)
        ORDER BY r.reference`, [t.id, from, to]);
    const lines = accounts.map((a: any) => {
      const usage = Number(a.usage) || 0;
      const supply = Number(t.feeAmount || 0);
      const usageCharge = t.unitRate != null ? r2(usage * Number(t.unitRate)) : 0;
      return { recordId: a.id, reference: a.reference, customer: a.customer, usage, supply, usageCharge, amount: r2(supply + usageCharge) };
    });
    return { type: { id: t.id, name: t.name, unitLabel: t.unitLabel, confirmed: t.confirmed }, periodFrom: from, periodTo: to, lines,
      total: r2(lines.reduce((s: number, l: any) => s + l.amount, 0)) };
  }

  /** Run the billing for one account type and one period: one invoice per account. */
  async run(council: string, user: string | null, dto: any) {
    const p = await this.previewRun(council, dto);
    if (!p.type.confirmed) throw new BadRequestException(`${p.type.name} has not been confirmed by the council, so it cannot be billed.`);
    const t = await this.getType(council, p.type.id);
    const runId = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.csvc_charge_run (type_id, period_from, period_to, run_by) VALUES ($1,$2::date,$3::date,$4) RETURNING id`,
      [t.id, p.periodFrom, p.periodTo, user]).catch((e: any) => {
      if (String(e?.code) === '23505') throw new BadRequestException(`${t.name} has already been billed for ${p.periodFrom} to ${p.periodTo}.`);
      throw e;
    })).rows[0].id);
    let total = 0, n = 0;
    const rec = new Map<string, any>();
    for (const l of p.lines) {
      if (l.amount <= 0.005) continue;
      if (!rec.has(l.recordId)) rec.set(l.recordId, await this.getRecord(council, l.recordId));
      const r = rec.get(l.recordId);
      const desc = `${t.name} ${l.reference}, ${p.periodFrom} to ${p.periodTo}`;
      const invLines: any[] = [];
      const net = (g: number) => (t.feeTaxable ? r2(g / 1.1) : r2(g));
      if (l.supply > 0) invLines.push({ description: t.feeLabel || 'Charge for the period', quantity: 1, unitPrice: net(l.supply), taxable: !!t.feeTaxable, revenueAccountCode: t.revenueAccount || undefined });
      if (l.usageCharge > 0) invLines.push({ description: `${l.usage} ${t.unitLabel || 'units'} used`, quantity: 1, unitPrice: net(l.usageCharge), taxable: !!t.feeTaxable, revenueAccountCode: t.revenueAccount || undefined });
      const inv = await this.ar.createInvoice(council, user, { debtorId: await this.debtorForCustomer(council, user, r.customerId), description: desc, lines: invLines });
      await this.tenant.withUser(council, user, async (c) => {
        const ch = (await c.query(`INSERT INTO property.csvc_charge (run_id, record_id, invoice_id, amount, description) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [runId, l.recordId, inv.id, l.amount, desc])).rows[0];
        await c.query(`UPDATE property.csvc_reading SET charge_id=$2 WHERE record_id=$1 AND charge_id IS NULL AND read_on <= $3::date`, [l.recordId, ch.id, p.periodTo]);
      });
      total += l.amount; n++;
    }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.csvc_charge_run SET records=$2, total=$3 WHERE id=$1`, [runId, n, r2(total)]));
    return { runId, accounts: n, total: r2(total) };
  }

  async runs(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT run.id, t.name AS "typeName", run.period_from AS "periodFrom", run.period_to AS "periodTo", run.records, run.total, run.run_at AS "runAt"
         FROM property.csvc_charge_run run JOIN property.csvc_type t ON t.id=run.type_id ORDER BY run.run_at DESC LIMIT 100`);
    return rows.map((x: any) => ({ ...x, periodFrom: asYmd(x.periodFrom), periodTo: asYmd(x.periodTo), total: Number(x.total) }));
  }

  /** Lapse every active licence and membership whose term has ended. */
  async expireLapsed(council: string, user: string | null = null) {
    const n = await this.tenant.withUser(council, user, async (c) =>
      (await c.query(`UPDATE property.csvc_record SET status='expired', updated_at=now() WHERE status='active' AND expires_on IS NOT NULL AND expires_on < current_date`)).rowCount || 0);
    return { expired: n };
  }

  async dashboard(council: string) {
    await this.expireLapsed(council).catch(() => undefined);
    const k = (await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE status='applied')::int AS applied,
              count(*) FILTER (WHERE status='active')::int AS active,
              count(*) FILTER (WHERE status='active' AND expires_on IS NOT NULL AND expires_on <= current_date + 30)::int AS "dueForRenewal",
              count(*) FILTER (WHERE booked_for = current_date AND status IN ('applied','active'))::int AS "bookedToday"
         FROM property.csvc_record`))[0];
    const types = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE confirmed_at IS NULL AND is_active)::int AS unconfirmed FROM property.csvc_type`);
    return { ...k, types: types[0].total, unconfirmedTypes: types[0].unconfirmed };
  }

  /** Active licences and memberships ending within the window, soonest first. */
  async dueForRenewal(council: string, days = 30) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ${CouncilServicesService.recordCols} ${CouncilServicesService.recordFrom}
        WHERE r.status='active' AND r.expires_on IS NOT NULL AND r.expires_on <= current_date + $1::int ORDER BY r.expires_on LIMIT 300`, [Math.max(1, Math.min(365, days))]);
    return rows.map(CouncilServicesService.shapeRecord);
  }

  // ---- the resident's side -----------------------------------------------------
  /** The services a resident can apply for in the app: confirmed, active and
   *  offered online. Only what the resident needs to see. */
  async residentTypes(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ${CouncilServicesService.typeCols} FROM property.csvc_type t
        WHERE t.is_active AND t.resident_online AND t.confirmed_at IS NOT NULL ORDER BY t.category, t.name`);
    return rows.map((t: any) => ({
      id: t.id, name: t.name, category: t.category, kind: t.kind, description: t.description, fields: t.fields,
      feeLabel: t.feeLabel, feeAmount: t.feeAmount == null ? null : Number(t.feeAmount), unitLabel: t.unitLabel,
      unitRate: t.unitRate == null ? null : Number(t.unitRate), termMonths: t.termMonths, billingCycle: t.billingCycle,
      requiresApproval: t.requiresApproval, documentsNote: t.documentsNote, dailyCapacity: t.dailyCapacity,
    }));
  }

  /** The signed-in resident's own records, and nobody else's. */
  async residentMine(council: string, customerId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.reference, t.name AS "typeName", t.kind, t.category, r.status, r.starts_on AS "startsOn", r.expires_on AS "expiresOn",
              r.booked_for AS "bookedFor", r.quantity, r.details, r.decision_note AS "decisionNote", p.formatted_address AS address,
              i.invoice_number AS "invoiceNumber", i.balance AS "invoiceBalance", r.created_at AS "createdAt"
         FROM property.csvc_record r JOIN property.csvc_type t ON t.id=r.type_id LEFT JOIN property.property p ON p.id=r.property_id
         LEFT JOIN property.ar_invoice i ON i.id=r.fee_invoice_id
        WHERE r.customer_id=$1 ORDER BY r.created_at DESC LIMIT 200`, [customerId]);
    return rows.map((r: any) => ({ ...r, startsOn: asYmd(r.startsOn), expiresOn: asYmd(r.expiresOn), bookedFor: asYmd(r.bookedFor),
      quantity: r.quantity == null ? null : Number(r.quantity), invoiceBalance: r.invoiceBalance == null ? null : Number(r.invoiceBalance) }));
  }

  /** Places left on each of the next days for a booking service. */
  async residentAvailability(council: string, typeId: string, days = 21) {
    const t = await this.getType(council, typeId);
    if (!t.isActive || !t.residentOnline || !t.confirmed || t.kind !== 'booking') throw new NotFoundException('That service is not offered in the app.');
    const used = await this.tenant.query<any>(council,
      `SELECT booked_for AS d, COALESCE(sum(quantity),0) AS n FROM property.csvc_record
        WHERE type_id=$1 AND booked_for BETWEEN current_date AND current_date + $2::int AND status IN ('applied','active','completed') GROUP BY booked_for`, [t.id, days]);
    const m = new Map(used.map((u: any) => [asYmd(u.d), Number(u.n)]));
    const out: Array<{ date: string; left: number | null }> = [];
    const today = new Date();
    for (let i = 0; i <= days; i++) {
      const d = ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() + i));
      out.push({ date: d, left: t.dailyCapacity ? Math.max(0, t.dailyCapacity - (m.get(d) || 0)) : null });
    }
    return out;
  }
}

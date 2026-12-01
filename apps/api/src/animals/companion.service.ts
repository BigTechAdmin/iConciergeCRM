import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AgencyExchangeService } from '../exchange/agency-exchange.service';
import { TenantService } from '../database/tenant.service';
import { FeesService } from '../fees/fees.service';

/* =============================================================================
 * COMPANION ANIMALS — the register, the money, the declaration and the pound.
 *
 * The rules in this file are why the module took the time it did. A table of
 * dogs is a day's work; what the Companion Animals Act 1998 (NSW) actually puts
 * on a council is a set of refusals, and each one below is a sentence an officer
 * is shown rather than a rule in somebody's head.
 *
 * ---- THE FIVE WORTH READING BEFORE CHANGING ANYTHING ----------------------
 *
 *   IDENTIFICATION IS NOT REGISTRATION. A microchip is implanted by twelve
 *   weeks; registration happens by six months. An animal can be identified and
 *   unregistered, which is the commonest state a ranger meets, and the module
 *   records it as a state rather than as a missing field.
 *
 *   THE CATEGORY DECIDES THE FEE, AND TWO CATEGORIES ARE NIL. A working dog on
 *   rural land and an assistance animal are exempt under the Act. The module
 *   offers them as categories with nil fees rather than leaving an officer to
 *   charge a farmer and then refund them.
 *
 *   THE HOLDING PERIOD IS NOT THE COUNCIL'S. Seven days for an animal that
 *   cannot be identified, fourteen for one that can. An outcome inside it is
 *   refused, with one exception that is the Act's and not a convenience:
 *   veterinary advice, recorded with the vet's name and what they advised.
 *
 *   A DECLARATION IS A PROCESS. A notice of intention is served, the owner has
 *   a period to object, and only then may the dog be declared. Declaring one
 *   before that period closes is refused by name, because a declaration made
 *   without the objection period is set aside on appeal and the council pays.
 *
 *   NOTHING HERE REACHES THE COMPANION ANIMALS REGISTER. A council transacts on
 *   the CAR through the Office of Local Government's own system. This module
 *   records that a named officer lodged something and the reference that came
 *   back; it transmits nothing, and every screen that touches it says so.
 * ===========================================================================*/

/** The registration categories, with the fee each one is charged under and the
 *  reason a nil one is nil. The code is stored on the registration so that an
 *  animal desexed next year does not make last year's entire-animal fee wrong. */
export const REGISTRATION_CATEGORIES: ReadonlyArray<{
  code: string; label: string; feeCode: string; kind: 'lifetime' | 'annual_permit' | 'term';
  species?: 'dog' | 'cat'; why?: string; jurisdiction?: 'NSW' | 'WA'; termYears?: number; sterilised?: boolean;
}> = [
  { code: 'desexed', label: 'Desexed', feeCode: 'CA_REG_DESEXED', kind: 'lifetime' },
  { code: 'entire', label: 'Not desexed', feeCode: 'CA_REG_ENTIRE', kind: 'lifetime' },
  { code: 'desexed_pensioner', label: 'Desexed, eligible pensioner', feeCode: 'CA_REG_DESEXED_PENS', kind: 'lifetime' },
  { code: 'desexed_from_pound', label: 'Desexed, sold by a pound or shelter', feeCode: 'CA_REG_DESEXED_POUND', kind: 'lifetime' },
  { code: 'breeder', label: 'Recognised breeder’s animal', feeCode: 'CA_REG_BREEDER', kind: 'lifetime' },
  { code: 'working_dog', label: 'Working dog on rural land', feeCode: 'CA_REG_WORKING', kind: 'lifetime', species: 'dog',
    why: 'Exempt under the Act. The category exists so the exemption is recorded and reportable rather than being a nil fee nobody can explain.' },
  { code: 'assistance', label: 'Assistance animal', feeCode: 'CA_REG_ASSISTANCE', kind: 'lifetime',
    why: 'Exempt under the Act.' },
  { code: 'racing_greyhound', label: 'Greyhound registered for racing', feeCode: 'CA_REG_GREYHOUND', kind: 'lifetime', species: 'dog',
    why: 'Registered with the racing authority rather than with the council, so the council’s fee is nil and this records why.' },
  { code: 'cat_not_desexed', label: 'Annual permit: cat not desexed', feeCode: 'CA_PERMIT_CAT_ENTIRE', kind: 'annual_permit', species: 'cat' },
  { code: 'dangerous_dog', label: 'Annual permit: dangerous or restricted dog', feeCode: 'CA_PERMIT_DOG_DANGEROUS', kind: 'annual_permit', species: 'dog' },
  /* WA: the Dog Act 1976 and the Cat Act 2011 (migration 0403). */
  { code: 'wa_dog_1y_ster', label: 'Dog, 1 year, sterilised', feeCode: 'WA_DOG_1Y_STER', kind: 'term', termYears: 1, species: 'dog', jurisdiction: 'WA', sterilised: true },
  { code: 'wa_dog_1y_unster', label: 'Dog, 1 year, not sterilised', feeCode: 'WA_DOG_1Y_UNSTER', kind: 'term', termYears: 1, species: 'dog', jurisdiction: 'WA', sterilised: false },
  { code: 'wa_dog_3y_ster', label: 'Dog, 3 years, sterilised', feeCode: 'WA_DOG_3Y_STER', kind: 'term', termYears: 3, species: 'dog', jurisdiction: 'WA', sterilised: true },
  { code: 'wa_dog_3y_unster', label: 'Dog, 3 years, not sterilised', feeCode: 'WA_DOG_3Y_UNSTER', kind: 'term', termYears: 3, species: 'dog', jurisdiction: 'WA', sterilised: false },
  { code: 'wa_dog_life_ster', label: 'Dog, lifetime, sterilised', feeCode: 'WA_DOG_LIFE_STER', kind: 'lifetime', species: 'dog', jurisdiction: 'WA', sterilised: true },
  { code: 'wa_dog_life_unster', label: 'Dog, lifetime, not sterilised', feeCode: 'WA_DOG_LIFE_UNSTER', kind: 'lifetime', species: 'dog', jurisdiction: 'WA', sterilised: false },
  { code: 'wa_cat_1y', label: 'Cat, 1 year', feeCode: 'WA_CAT_1Y', kind: 'term', termYears: 1, species: 'cat', jurisdiction: 'WA' },
  { code: 'wa_cat_3y', label: 'Cat, 3 years', feeCode: 'WA_CAT_3Y', kind: 'term', termYears: 3, species: 'cat', jurisdiction: 'WA' },
  { code: 'wa_cat_life', label: 'Cat, lifetime', feeCode: 'WA_CAT_LIFE', kind: 'lifetime', species: 'cat', jurisdiction: 'WA' },
];
const jurOf = (c: { jurisdiction?: string }) => c.jurisdiction || 'NSW';

/** WP13.01: a WA term registration runs to 31 October, the end of the
 *  registration year. A registration made in November or December belongs to
 *  the year ending the following October. */
export function waTermEnd(starts: string, years: number): string {
  const y = Number(starts.slice(0, 4)), m = Number(starts.slice(5, 7));
  const endYear = (m >= 11 ? y + 1 : y) + (years - 1);
  return `${endYear}-10-31`;
}
/** A registration where the animal is registered SQL-side: a live lifetime
 *  registration, or a WA term registration that has not run out. */
export const REG_LIVE = (r: string) => `(${r}.kind IN ('lifetime','term') AND ${r}.status='active' AND (${r}.expires_on IS NULL OR ${r}.expires_on >= current_date))`;

const CAT = (code: string) => REGISTRATION_CATEGORIES.find((c) => c.code === code);

@Injectable()
export class CompanionAnimalsService {
  constructor(private readonly tenant: TenantService, private readonly fees: FeesService, private readonly exchange: AgencyExchangeService) {}

  /* ===========================================================================
   * THE PET REGISTRY (ML-04)
   *
   * With the Pet Registry connection switched on, a registration, a change of
   * owner and a declaration are SENT the moment they are recorded, and the
   * Registry's reference is stored on the record when it accepts. Off, they are
   * recorded by an officer as before, and registryFile() lists what is still to
   * be lodged in a file the Registry can import.
   * =========================================================================*/
  onModuleInit() {
    this.exchange.onOutcome('animal', async (council, o) => {
      const p = (await this.tenant.query<any>(council, `SELECT payload FROM property.agency_message WHERE id=$1`, [o.messageId]))[0]?.payload || {};
      await this.tenant.withUser(council, null, async (c) => {
        if (o.status === 'accepted') {
          if (p.registrationId) await c.query(`UPDATE property.animal_registration SET car_lodged_at = COALESCE(car_lodged_at, now()), car_reference = COALESCE($2, car_reference), updated_at = now() WHERE id = $1`, [p.registrationId, o.reference]);
          if (p.declarationId) await c.query(`UPDATE property.dangerous_dog SET car_lodged_at = COALESCE(car_lodged_at, now()), car_reference = COALESCE($2, car_reference), updated_at = now() WHERE id = $1`, [p.declarationId, o.reference]);
          await this.event(c, o.subjectId, 'car_lodged', `Sent to the Pet Registry and accepted${o.reference ? `, reference ${o.reference}` : ''} (${String(o.kind).replace(/_/g, ' ')}).`, null, null);
        } else {
          await this.event(c, o.subjectId, 'note', `The Pet Registry did not accept the ${String(o.kind).replace(/_/g, ' ')}: ${o.message || 'no reason given'}. It can be sent again under Administration, Integrations.`, null, null);
        }
      });
    });
  }

  /** What the Registry is sent about an animal, with its owner. */
  private async registryPayload(council: string, animalId: string) {
    const [a] = await this.tenant.query<any>(council,
      `SELECT a.animal_number, a.species, a.name, a.breed, a.breed_secondary, a.colour, a.sex, a.is_desexed, a.date_of_birth::text AS dob, a.microchip_number,
              cu.full_name AS owner_name, cu.email AS owner_email, cu.phone AS owner_phone, cu.postal_address AS owner_address, p.formatted_address AS kept_at
         FROM property.animal a LEFT JOIN property.customer cu ON cu.id = a.customer_id LEFT JOIN property.property p ON p.id = a.property_id WHERE a.id = $1`, [animalId]).catch(async () =>
      this.tenant.query<any>(council,
      `SELECT a.animal_number, a.species, a.name, a.breed, a.breed_secondary, a.colour, a.sex, a.is_desexed, a.date_of_birth::text AS dob, a.microchip_number,
              cu.full_name AS owner_name, cu.email AS owner_email, NULL AS owner_phone, NULL AS owner_address, p.formatted_address AS kept_at
         FROM property.animal a LEFT JOIN property.customer cu ON cu.id = a.customer_id LEFT JOIN property.property p ON p.id = a.property_id WHERE a.id = $1`, [animalId]));
    if (!a) return null;
    return {
      animal: { councilNumber: a.animal_number, species: a.species, name: a.name, breed: [a.breed, a.breed_secondary].filter(Boolean).join(' / ') || null, colour: a.colour, sex: a.sex, desexed: !!a.is_desexed, dateOfBirth: a.dob, microchip: a.microchip_number },
      owner: { name: a.owner_name, email: a.owner_email, phone: a.owner_phone, address: a.owner_address, keptAt: a.kept_at },
    };
  }

  private async toRegistry(council: string, userId: string | null, kind: 'registration' | 'change_of_owner' | 'declaration', animalId: string | null, key: string, extra: any) {
    if (!animalId || !(await this.exchange.isOn(council, 'pet_registry'))) return null;
    const base = await this.registryPayload(council, animalId);
    if (!base) return null;
    const q = await this.exchange.enqueue(council, userId, { channel: 'pet_registry', kind, subjectType: 'animal', subjectId: animalId, subjectLabel: base.animal.councilNumber, key, payload: { lodgement: kind, ...base, ...extra } });
    return q?.id || null;
  }

  /** ML-04: everything not yet lodged with the Registry, as a CSV it can import. */
  async registryFile(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT 'registration' AS lodgement, a.animal_number, a.species, a.name, a.breed, a.colour, a.sex, a.is_desexed, a.date_of_birth::text AS dob, a.microchip_number,
              cu.full_name AS owner, p.formatted_address AS kept_at, r.kind AS detail, r.starts_on::text AS since
         FROM property.animal_registration r JOIN property.animal a ON a.id = r.animal_id
         LEFT JOIN property.customer cu ON cu.id = a.customer_id LEFT JOIN property.property p ON p.id = a.property_id
        WHERE r.car_lodged_at IS NULL AND r.status IN ('active','superseded') AND a.status = 'active'
       UNION ALL
       SELECT 'declaration', a.animal_number, a.species, a.name, a.breed, a.colour, a.sex, a.is_desexed, a.date_of_birth::text, a.microchip_number,
              cu.full_name, p.formatted_address, d.declaration_type, d.declared_date::text
         FROM property.dangerous_dog d JOIN property.animal a ON a.id = d.animal_id
         LEFT JOIN property.customer cu ON cu.id = a.customer_id LEFT JOIN property.property p ON p.id = a.property_id
        WHERE d.car_lodged_at IS NULL AND d.stage = 'declared'
        ORDER BY 2`);
    const cell = (v: any) => { const t = v == null ? '' : String(v); return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const head = ['Lodgement', 'Council animal number', 'Species', 'Name', 'Breed', 'Colour', 'Sex', 'Desexed', 'Date of birth', 'Microchip', 'Owner', 'Kept at', 'Detail', 'Since'];
    const lines = [head.join(','), ...rows.map((r) => [r.lodgement, r.animal_number, r.species, r.name, r.breed, r.colour, r.sex, r.is_desexed ? 'Yes' : 'No', r.dob, r.microchip_number, r.owner, r.kept_at, r.detail, r.since].map(cell).join(','))];
    return { fileName: `pet-registry-${new Date().toISOString().slice(0, 10)}.csv`, rows: rows.length, csv: lines.join('\r\n') + '\r\n',
      note: 'Prepared for import into the Pet Registry. Nothing has been sent. Record each lodgement against the animal once the Registry has it.' };
  }

  private trim(v: any): string | null {
    const t = String(v ?? '').trim();
    return t ? t : null;
  }

  /** A microchip number as it is compared: digits only, so spaces and dashes
   *  typed at a counter do not make two records of one animal. */
  private chip(v: any): string | null {
    const d = String(v ?? '').replace(/[^0-9A-Za-z]/g, '');
    return d ? d : null;
  }

  // ===========================================================================
  // SETTINGS
  // ===========================================================================
  async settings(council: string) {
    const [row] = await this.tenant.query<any>(council,
      `SELECT holding_days_unidentified AS "holdingDaysUnidentified",
              holding_days_identified AS "holdingDaysIdentified",
              permit_months AS "permitMonths", renewal_reminder_days AS "renewalReminderDays",
              pound_name AS "poundName", pound_address AS "poundAddress", pound_phone AS "poundPhone",
              cat_desexing_age_months AS "catDesexingAgeMonths",
              registration_age_months AS "registrationAgeMonths",
              car_wording AS "carWording", jurisdiction
         FROM property.animal_settings WHERE id = 1`);
    return row || { jurisdiction: 'NSW',
      holdingDaysUnidentified: 7, holdingDaysIdentified: 14, permitMonths: 12,
      renewalReminderDays: 30, poundName: null, poundAddress: null, poundPhone: null,
      catDesexingAgeMonths: 4, registrationAgeMonths: 6, carWording: null,
    };
  }

  async saveSettings(council: string, userId: string | null, dto: any) {
    /* THE TWO STATUTORY FLOORS, CHECKED HERE AND NOT ON THE SCREEN. A council
       may hold an animal longer than the Act requires and may not hold it for
       less: a shorter period means an animal destroyed or rehomed while its
       owner was still entitled to claim it, which is the worst thing this
       module can be used to do. */
    const un = dto.holdingDaysUnidentified;
    const id14 = dto.holdingDaysIdentified;
    if (dto.jurisdiction !== undefined && !['NSW', 'WA'].includes(dto.jurisdiction)) throw new BadRequestException('Companion animals are registered under the NSW Act or the WA Dog and Cat Acts: choose NSW or WA.');
    const jur = dto.jurisdiction || (await this.settings(council)).jurisdiction || 'NSW';
    /* WA: the Dog Act holds an impounded dog for at least 72 hours, and the Cat
       Act a cat for at least 3 working days, so 3 days is the WA floor for
       both. The NSW floors below are the Companion Animals Act's. */
    if (jur === 'WA') {
      for (const [v, what] of [[un, 'An impounded animal'], [id14, 'An impounded animal that can be identified']] as const) {
        if (v !== undefined && (!Number.isFinite(Number(v)) || Number(v) < 3)) throw new BadRequestException(`${what} is held for at least 3 days under the WA Dog Act and Cat Act. A council may hold one for longer and may not hold one for less.`);
      }
    } else if (un !== undefined && (!Number.isFinite(Number(un)) || Number(un) < 7)) {
      throw new BadRequestException(
        'An animal that cannot be identified is held for at least 7 days under the Companion Animals Act. '
        + 'A council may hold one for longer and may not hold one for less.');
    }
    if (jur !== 'WA' && id14 !== undefined && (!Number.isFinite(Number(id14)) || Number(id14) < 14)) {
      throw new BadRequestException(
        'An animal that CAN be identified is held for at least 14 days under the Companion Animals Act, '
        + 'because its owner can be told it is here. A council may hold one for longer and may not hold one for less.');
    }
    /* The reminder window is the one setting where "not given" and "set to
       nothing" are different answers: null is how a council says it prepares no
       renewal reminders. Whether the key was SENT is therefore its own
       parameter, or a screen saving some other field would turn the reminders
       off for every permit on issue. */
    const touchReminder = dto.renewalReminderDays !== undefined;
    const reminder = dto.renewalReminderDays === null || dto.renewalReminderDays === '' ? null : dto.renewalReminderDays;
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `UPDATE property.animal_settings SET
           holding_days_unidentified = COALESCE($1, holding_days_unidentified),
           holding_days_identified   = COALESCE($2, holding_days_identified),
           permit_months             = COALESCE($3, permit_months),
           renewal_reminder_days     = CASE WHEN $10::boolean THEN $4::int ELSE renewal_reminder_days END,
           pound_name                = COALESCE($5, pound_name),
           pound_address             = COALESCE($6, pound_address),
           pound_phone               = COALESCE($7, pound_phone),
           car_wording               = COALESCE($8, car_wording),
           cat_desexing_age_months   = COALESCE($9, cat_desexing_age_months),
           jurisdiction              = COALESCE($11, jurisdiction),
           updated_at = now()
         WHERE id = 1
         RETURNING holding_days_unidentified AS "holdingDaysUnidentified",
                   holding_days_identified AS "holdingDaysIdentified",
                   permit_months AS "permitMonths", renewal_reminder_days AS "renewalReminderDays",
                   pound_name AS "poundName", pound_address AS "poundAddress", pound_phone AS "poundPhone",
                   cat_desexing_age_months AS "catDesexingAgeMonths",
                   registration_age_months AS "registrationAgeMonths", car_wording AS "carWording", jurisdiction`,
        [un ?? null, id14 ?? null, dto.permitMonths ?? null, reminder,
         this.trim(dto.poundName), this.trim(dto.poundAddress), this.trim(dto.poundPhone),
         this.trim(dto.carWording), dto.catDesexingAgeMonths ?? null, touchReminder, dto.jurisdiction || null]);
      if (!r.rows[0]) throw new NotFoundException('This council has no companion animal settings row to save against.');
      return r.rows[0];
    });
  }

  // ===========================================================================
  // THE REGISTER
  // ===========================================================================
  /** The registration categories a council may charge under, with the amount
   *  each one carries this year and whether it has been priced at all. */
  async categories(council: string) {
    const fy = await this.fees.currentYearId(council);
    const rows = await this.tenant.query<any>(council,
      `SELECT f.id, f.fee_code AS "feeCode", f.name,
              sch.amount AS amount
         FROM property.fee f
         LEFT JOIN property.fee_schedule sch ON sch.fee_id = f.id AND sch.financial_year_id = $1
        WHERE f.module_code = 'animals'`, [fy]);
    const byCode = new Map(rows.map((r) => [String(r.feeCode), r]));
    const jur = (await this.settings(council)).jurisdiction || 'NSW';
    return REGISTRATION_CATEGORIES.filter((c) => jurOf(c) === jur).map((c) => {
      const f = byCode.get(c.feeCode);
      return {
        code: c.code, label: c.label, kind: c.kind, species: c.species || null, why: c.why || null, termYears: c.termYears || null, jurisdiction: jurOf(c),
        feeId: f?.id || null, feeCode: c.feeCode,
        amount: f && f.amount != null ? Number(f.amount) : null,
        /* PRICED means a figure has been set for this year, INCLUDING a nil
           one: the exempt categories are nil on purpose, and a council has to
           be able to tell "set to nothing" from "nobody has got to it". */
        priced: !!f && f.amount != null,
      };
    });
  }

  async list(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.species) { params.push(q.species); where.push(`a.species = $${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`a.status = $${params.length}`); }
    if (q.customerId) { params.push(q.customerId); where.push(`a.customer_id = $${params.length}`); }
    if (q.propertyId) { params.push(q.propertyId); where.push(`a.property_id = $${params.length}`); }
    if (q.microchip) { params.push(this.chip(q.microchip)); where.push(`a.microchip_number = $${params.length}`); }
    if (q.q) {
      params.push(`%${String(q.q).trim()}%`);
      where.push(`(a.animal_number ILIKE $${params.length} OR a.name ILIKE $${params.length}
                   OR a.breed ILIKE $${params.length} OR a.microchip_number ILIKE $${params.length}
                   OR cu.full_name ILIKE $${params.length})`);
    }
    /* UNREGISTERED is a question about the REGISTRATION and not about the
       animal, which is why it is a subquery and not a status: an animal is
       unregistered when it holds no active lifetime registration, and that is
       the list a council works through. */
    if (q.unregistered === 'true') {
      where.push(`NOT EXISTS (SELECT 1 FROM property.animal_registration r
                               WHERE r.animal_id = a.id AND ${REG_LIVE('r')})`);
    }
    if (q.declared === 'true') {
      where.push(`EXISTS (SELECT 1 FROM property.dangerous_dog d
                           WHERE d.animal_id = a.id AND d.stage = 'declared')`);
    }
    return this.tenant.query(council,
      `SELECT a.id, a.animal_number AS "animalNumber", a.species, a.name, a.breed, a.colour, a.sex,
              a.is_desexed AS "isDesexed", a.microchip_number AS "microchipNumber",
              a.date_of_birth AS "dateOfBirth", a.status,
              a.customer_id AS "customerId", cu.full_name AS "ownerName",
              a.property_id AS "propertyId", p.formatted_address AS "propertyAddress",
              lr.id IS NOT NULL AS "isRegistered", lr.category_code AS "registrationCategory",
              ap.expires_on AS "permitExpiresOn", lr.expires_on AS "registrationExpiresOn",
              (SELECT d.declaration_type FROM property.dangerous_dog d
                WHERE d.animal_id = a.id AND d.stage = 'declared' LIMIT 1) AS "declaredAs",
              (SELECT count(*)::int FROM property.animal_impound i
                WHERE i.animal_id = a.id AND i.outcome IS NULL) AS "inPound"
         FROM property.animal a
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
         LEFT JOIN property.property p ON p.id = a.property_id
         LEFT JOIN LATERAL (SELECT * FROM property.animal_registration r
                WHERE r.animal_id = a.id AND ${REG_LIVE('r')} ORDER BY r.starts_on DESC LIMIT 1) lr ON true
         LEFT JOIN property.animal_registration ap
                ON ap.animal_id = a.id AND ap.kind = 'annual_permit' AND ap.status = 'active'
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY a.animal_number
        LIMIT 500`, params);
  }

  async get(council: string, id: string) {
    const [a] = await this.tenant.query<any>(council,
      `SELECT a.*, cu.full_name AS "ownerName", cu.email AS "ownerEmail", cu.phone AS "ownerPhone",
              p.formatted_address AS "propertyAddress"
         FROM property.animal a
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
         LEFT JOIN property.property p ON p.id = a.property_id
        WHERE a.id = $1`, [id]);
    if (!a) throw new NotFoundException('That animal is not on this council’s register.');
    const registrations = await this.tenant.query(council,
      `SELECT r.id, r.kind, r.category_code AS "categoryCode", r.amount, r.starts_on AS "startsOn",
              r.expires_on AS "expiresOn", r.status, r.car_lodged_at AS "carLodgedAt", r.term_years AS "termYears", r.concession, r.exemption_reference AS "exemptionReference",
              r.car_reference AS "carReference", r.notes,
              fc.charge_number AS "chargeNumber", COALESCE(fc.amount_paid, 0) AS "amountPaid",
              COALESCE(fc.balance, 0) AS outstanding
         FROM property.animal_registration r
         LEFT JOIN property.fee_charge fc ON fc.id = r.fee_charge_id
        WHERE r.animal_id = $1 ORDER BY r.starts_on DESC`, [id]);
    const declarations = await this.tenant.query(council,
      `SELECT d.id, d.declaration_type AS "declarationType", d.stage, d.grounds,
              d.intention_served_at AS "intentionServedAt", d.objection_closes_on AS "objectionClosesOn",
              d.objection_received_at AS "objectionReceivedAt", d.objection_detail AS "objectionDetail",
              d.declared_date AS "declaredDate", d.revoked_at AS "revokedAt",
              d.revocation_reason AS "revocationReason",
              d.appeal_lodged_at AS "appealLodgedAt", d.appeal_outcome AS "appealOutcome",
              d.enclosure_required AS "enclosureRequired", d.enclosure_compliant AS "enclosureCompliant",
              d.enclosure_inspected_on AS "enclosureInspectedOn", d.collar_issued_on AS "collarIssuedOn",
              d.signage_displayed AS "signageDisplayed", d.desexing_required_by AS "desexingRequiredBy",
              d.car_lodged_at AS "carLodgedAt", d.car_reference AS "carReference", d.notes
         FROM property.dangerous_dog d WHERE d.animal_id = $1 ORDER BY d.declared_date DESC`, [id]);
    const incidents = await this.tenant.query(council,
      `SELECT i.id, i.kind, i.happened_at AS "happenedAt", i.location_text AS "locationText",
              i.victim_name AS "victimName", i.victim_is_animal AS "victimIsAnimal", i.injuries,
              i.description, i.outcome, i.outcome_detail AS "outcomeDetail", i.closed_at AS "closedAt",
              i.olg_reported_at AS "olgReportedAt"
         FROM property.animal_incident i WHERE i.animal_id = $1 ORDER BY i.happened_at DESC`, [id]);
    const impounds = await this.tenant.query(council,
      `SELECT i.id, i.impound_number AS "impoundNumber", i.seized_at AS "seizedAt", i.reason,
              i.holding_until AS "holdingUntil", i.outcome, i.outcome_at AS "outcomeAt",
              i.facility, i.officer_name AS "officerName"
         FROM property.animal_impound i WHERE i.animal_id = $1 ORDER BY i.seized_at DESC`, [id]);
    const events = await this.tenant.query(council,
      `SELECT kind, detail, happened_at AS "happenedAt", officer_name AS "officerName"
         FROM property.animal_event WHERE animal_id = $1 ORDER BY happened_at, created_at`, [id]);
    return {
      id: a.id, animalNumber: a.animal_number, species: a.species, name: a.name,
      breed: a.breed, breedSecondary: a.breed_secondary, colour: a.colour, markings: a.markings,
      sex: a.sex, isDesexed: a.is_desexed, desexedDate: a.desexed_date,
      desexingCertificate: a.desexing_certificate,
      dateOfBirth: a.date_of_birth, dobIsEstimated: a.dob_is_estimated,
      microchipNumber: a.microchip_number, microchipImplantedDate: a.microchip_implanted_date,
      microchipImplanter: a.microchip_implanter,
      customerId: a.customer_id, ownerName: a.ownerName, ownerEmail: a.ownerEmail, ownerPhone: a.ownerPhone,
      propertyId: a.property_id, propertyAddress: a.propertyAddress,
      isAssistance: a.is_assistance, isWorkingDog: a.is_working_dog,
      isBreederAnimal: a.is_breeder_animal, isRacingGreyhound: a.is_racing_greyhound,
      carNumber: a.car_number, status: a.status,
      deceasedDate: a.deceased_date, deceasedDetail: a.deceased_detail, notes: a.notes,
      registrations, declarations, incidents, impounds, events,
    };
  }

  /**
   * Create or amend an animal.
   *
   * THE MICROCHIP NUMBER IS THE ONE FIELD WITH A REFUSAL ON IT. Two animals on
   * one register sharing one is always an error, and the error that matters is
   * the one a cutover load makes: the same animal twice, once from the old
   * registration file and once from the pound's spreadsheet. So the refusal
   * names the animal that already holds it, which is the only answer that lets
   * an officer do anything about it.
   */
  async save(council: string, userId: string | null, officerName: string | null, dto: any) {
    const species = ['dog', 'cat', 'other'].includes(dto.species) ? dto.species : 'dog';
    const chip = this.chip(dto.microchipNumber);
    if (!this.trim(dto.name) && !chip) {
      throw new BadRequestException(
        'An animal needs either a name or a microchip number. One of the two is how anybody finds it again.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      if (chip) {
        const clash = (await c.query(
          `SELECT id, animal_number, name FROM property.animal
            WHERE microchip_number = $1 AND ($2::uuid IS NULL OR id <> $2)`, [chip, dto.id || null])).rows[0];
        if (clash) {
          throw new ConflictException(
            `Microchip ${chip} is already on the register against ${clash.animal_number}`
            + `${clash.name ? ` (${clash.name})` : ''}. A microchip number identifies one animal in the world, so this `
            + 'is either the same animal entered twice or a typing error. Open that record rather than creating a second one.');
        }
      }
      if (dto.id) {
        const [row] = (await c.query(`SELECT * FROM property.animal WHERE id=$1`, [dto.id])).rows;
        if (!row) throw new NotFoundException('That animal is not on this council’s register.');
        await c.query(
          `UPDATE property.animal SET
             species = $2, name = COALESCE($3, name), breed = COALESCE($4, breed),
             breed_secondary = COALESCE($5, breed_secondary), colour = COALESCE($6, colour),
             markings = COALESCE($7, markings), sex = COALESCE($8, sex),
             is_desexed = COALESCE($9, is_desexed), desexed_date = COALESCE($10, desexed_date),
             desexing_certificate = COALESCE($11, desexing_certificate),
             date_of_birth = COALESCE($12, date_of_birth),
             dob_is_estimated = COALESCE($13, dob_is_estimated),
             microchip_number = COALESCE($14, microchip_number),
             microchip_implanted_date = COALESCE($15, microchip_implanted_date),
             microchip_implanter = COALESCE($16, microchip_implanter),
             customer_id = COALESCE($17, customer_id), property_id = COALESCE($18, property_id),
             is_assistance = COALESCE($19, is_assistance), is_working_dog = COALESCE($20, is_working_dog),
             is_breeder_animal = COALESCE($21, is_breeder_animal),
             is_racing_greyhound = COALESCE($22, is_racing_greyhound),
             car_number = COALESCE($23, car_number), notes = COALESCE($24, notes),
             updated_at = now()
           WHERE id = $1`,
          [dto.id, species, this.trim(dto.name), this.trim(dto.breed), this.trim(dto.breedSecondary),
           this.trim(dto.colour), this.trim(dto.markings), this.trim(dto.sex),
           dto.isDesexed === undefined ? null : dto.isDesexed === true,
           this.trim(dto.desexedDate), this.trim(dto.desexingCertificate),
           this.trim(dto.dateOfBirth), dto.dobIsEstimated === undefined ? null : dto.dobIsEstimated === true,
           chip, this.trim(dto.microchipImplantedDate), this.trim(dto.microchipImplanter),
           dto.customerId || null, dto.propertyId || null,
           dto.isAssistance === undefined ? null : dto.isAssistance === true,
           dto.isWorkingDog === undefined ? null : dto.isWorkingDog === true,
           dto.isBreederAnimal === undefined ? null : dto.isBreederAnimal === true,
           dto.isRacingGreyhound === undefined ? null : dto.isRacingGreyhound === true,
           this.trim(dto.carNumber), this.trim(dto.notes)]);
        /* IDENTIFYING AN ANIMAL IS AN EVENT, not an edit. An animal that was on
           the register with no microchip and now has one has had something DONE
           to it, and that is what the owner will be asked about. */
        if (chip && !row.microchip_number) {
          await this.event(c, dto.id, 'identified', `Microchip ${chip} recorded.`, userId, officerName);
        }
        if (dto.isDesexed === true && !row.is_desexed) {
          await this.event(c, dto.id, 'desexed', this.trim(dto.desexedDate)
            ? `Desexed on ${this.trim(dto.desexedDate)}.` : 'Recorded as desexed.', userId, officerName);
        }
        return { id: dto.id };
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('ANIMAL_NUMBER') AS v`)).rows[0].v;
      const r = await c.query(
        `INSERT INTO property.animal
           (animal_number, species, name, breed, breed_secondary, colour, markings, sex,
            is_desexed, desexed_date, desexing_certificate, date_of_birth, dob_is_estimated,
            microchip_number, microchip_implanted_date, microchip_implanter,
            customer_id, property_id, is_assistance, is_working_dog, is_breeder_animal,
            is_racing_greyhound, car_number, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9,false),$10,$11,$12,COALESCE($13,false),
                 $14,$15,$16,$17,$18,COALESCE($19,false),COALESCE($20,false),COALESCE($21,false),
                 COALESCE($22,false),$23,$24)
         RETURNING id, animal_number AS "animalNumber"`,
        [num, species, this.trim(dto.name), this.trim(dto.breed), this.trim(dto.breedSecondary),
         this.trim(dto.colour), this.trim(dto.markings), this.trim(dto.sex),
         dto.isDesexed === true, this.trim(dto.desexedDate), this.trim(dto.desexingCertificate),
         this.trim(dto.dateOfBirth), dto.dobIsEstimated === true,
         chip, this.trim(dto.microchipImplantedDate), this.trim(dto.microchipImplanter),
         dto.customerId || null, dto.propertyId || null,
         dto.isAssistance === true, dto.isWorkingDog === true, dto.isBreederAnimal === true,
         dto.isRacingGreyhound === true, this.trim(dto.carNumber), this.trim(dto.notes)]);
      await this.event(c, r.rows[0].id, 'created',
        `Added to the register${chip ? ` with microchip ${chip}` : ' with no microchip recorded'}.`, userId, officerName);
      if (chip) await this.event(c, r.rows[0].id, 'identified', `Microchip ${chip} recorded.`, userId, officerName);
      return { id: r.rows[0].id, animalNumber: r.rows[0].animalNumber };
    });
  }

  /**
   * Transfer an animal to a new owner, which is a thing that HAPPENS to an
   * animal rather than a field on it.
   *
   * It is its own act because the register has to be able to say who held the
   * animal when: a dog that attacked somebody in March is the responsibility of
   * whoever owned it in March, and an edit that quietly overwrote the owner
   * would have destroyed the council's answer. The previous owner is named in
   * the event rather than kept in a column, because the question asked at a
   * counter is "who had it before", not "give me the ownership history as a
   * table".
   */
  async transfer(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    if (!dto.customerId && !this.trim(dto.toName)) {
      throw new BadRequestException('Name the new owner, or choose them from the customer register.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(
        `SELECT a.*, cu.full_name AS owner FROM property.animal a
           LEFT JOIN property.customer cu ON cu.id = a.customer_id WHERE a.id=$1 FOR UPDATE OF a`, [id])).rows;
      if (!row) throw new NotFoundException('That animal is not on this council’s register.');
      if (row.status !== 'active') {
        throw new ConflictException(`${row.animal_number} is recorded as ${row.status}, so it is not transferred.`);
      }
      let toName = this.trim(dto.toName);
      if (dto.customerId) {
        const [cust] = (await c.query(`SELECT full_name FROM property.customer WHERE id=$1`, [dto.customerId])).rows;
        if (!cust) throw new NotFoundException('That customer is not on the register.');
        toName = cust.full_name;
      }
      await c.query(
        `UPDATE property.animal SET customer_id = $2, property_id = COALESCE($3, property_id), updated_at = now()
          WHERE id = $1`, [id, dto.customerId || null, dto.propertyId || null]);
      await this.event(c, id, 'transferred',
        `Transferred from ${row.owner || 'an owner who was not on the register'} to ${toName}.`
        + (this.trim(dto.detail) ? ` ${this.trim(dto.detail)}` : ''), userId, officerName);
      /* THE REGISTER THE COUNCIL DOES NOT RUN. A change of owner is the single
         commonest thing that has to reach the CAR, and this is the point at
         which an officer would otherwise forget. It is flagged, not sent. */
      return { ok: true, carLodgementNeeded: true };
    }).then(async (res: any) => ({ ...res, registryMessageId: await this.toRegistry(council, userId, 'change_of_owner', id, `${id}:owner:${Date.now()}`, { previousOwner: null }) }));
  }

  /** An animal has died, which ends its registration without cancelling it. */
  async recordDeceased(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(`SELECT * FROM property.animal WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!row) throw new NotFoundException('That animal is not on this council’s register.');
      await c.query(
        `UPDATE property.animal SET status='deceased', deceased_date = COALESCE($2, current_date),
                deceased_detail = $3, updated_at = now() WHERE id=$1`,
        [id, this.trim(dto.deceasedDate), this.trim(dto.detail)]);
      /* AN ANNUAL PERMIT STOPS; A LIFETIME REGISTRATION DOES NOT GET CANCELLED.
         The registration happened and the council took the money for it, so
         cancelling it would misrepresent the past. What ends is the recurring
         obligation, and that is what `expired` says. */
      await c.query(
        `UPDATE property.animal_registration SET status='expired', updated_at=now()
          WHERE animal_id=$1 AND kind='annual_permit' AND status='active'`, [id]);
      await this.event(c, id, 'deceased', this.trim(dto.detail) || 'Recorded as deceased.', userId, officerName);
      return { ok: true };
    });
  }

  // ===========================================================================
  // REGISTRATION
  // ===========================================================================
  /**
   * What registering this animal under this category would cost, this year.
   *
   * Asked before the officer commits, because a registration fee is set by the
   * Regulation and part of it is remitted to the Companion Animals Fund: it is
   * not a figure anybody at the council should be typing. A category nobody has
   * priced is named rather than quietly charging nothing, and a NIL category is
   * told apart from an unpriced one, which is the distinction a product usually
   * loses.
   */
  async quote(council: string, animalId: string, categoryCode: string, opts: { concession?: string | null; exemptionReference?: string | null; startsOn?: string | null } = {}) {
    const cat = CAT(String(categoryCode || ''));
    if (!cat) throw new BadRequestException('Choose one of the registration categories the Regulation sets.');
    const [animal] = await this.tenant.query<any>(council,
      `SELECT id, animal_number, species, is_desexed, date_of_birth, microchip_number FROM property.animal WHERE id=$1`, [animalId]);
    if (!animal) throw new NotFoundException('That animal is not on this council’s register.');
    const jur = (await this.settings(council)).jurisdiction || 'NSW';
    if (jurOf(cat) !== jur) {
      throw new BadRequestException(`"${cat.label}" is a ${jurOf(cat)} category, and this council registers animals under the ${jur === 'WA' ? 'WA Dog Act 1976 and Cat Act 2011' : 'NSW Companion Animals Act'}.`);
    }
    if (cat.species && cat.species !== animal.species) {
      throw new BadRequestException(
        `"${cat.label}" applies to a ${cat.species} and ${animal.animal_number} is a ${animal.species}.`);
    }
    /* WP13.01, WA. A dog is microchipped before it is registered; a cat is
       microchipped and sterilised, unless an approved breeder keeps it or a vet
       has certified it should not be sterilised, and the approval or
       certificate is recorded. The sterilised and not sterilised dog fees
       follow the animal, not the officer's choice. */
    const concession = opts.concession || null;
    if (jur === 'WA') {
      if (!animal.microchip_number) throw new BadRequestException(`${animal.animal_number} has no microchip recorded. Under the ${animal.species === 'cat' ? 'Cat Act 2011' : 'Dog Act 1976'} an animal is microchipped before it is registered.`);
      if (cat.species === 'dog' && cat.sterilised === true && !animal.is_desexed) throw new BadRequestException(`${animal.animal_number} is not recorded as sterilised, so it is registered at the not sterilised fee.`);
      if (cat.species === 'dog' && cat.sterilised === false && animal.is_desexed) throw new BadRequestException(`${animal.animal_number} is recorded as sterilised, so it is registered at the sterilised fee.`);
      if (cat.species === 'cat' && !animal.is_desexed && !String(opts.exemptionReference || '').trim()) {
        throw new BadRequestException(`${animal.animal_number} is not recorded as sterilised. Under the Cat Act 2011 a cat is sterilised before it is registered, unless an approved breeder keeps it or a vet has certified it should not be: record the breeder approval or the vet certificate number.`);
      }
      if (concession && !['pensioner', 'working_dog'].includes(concession)) throw new BadRequestException('The WA concessions are for a pensioner or a working dog.');
      if (concession === 'working_dog' && cat.species !== 'dog') throw new BadRequestException('The working dog concession is for a dog.');
    } else if (concession) {
      throw new BadRequestException('Under the NSW Act a concession is its own registration category, not an option on one.');
    }
    /* A DESEXED CATEGORY ON AN ANIMAL THAT IS NOT DESEXED is the error that
       costs a council the most money, in the direction nobody notices: the
       animal pays the $75 figure instead of the $245 one and the Fund is short.
       It is refused by name rather than trusted to a screen. */
    if (/^desexed/.test(cat.code) && !animal.is_desexed) {
      throw new BadRequestException(
        `${animal.animal_number} is not recorded as desexed, so it cannot be registered under "${cat.label}". `
        + 'Record the desexing with its date or its certificate first, or register it as not desexed.');
    }
    if (cat.code === 'cat_not_desexed' && animal.is_desexed) {
      throw new BadRequestException(
        `${animal.animal_number} is recorded as desexed, so it needs no annual permit. A permit is only required for a cat that is NOT desexed.`);
    }
    const [fee] = await this.tenant.query<any>(council,
      `SELECT id, fee_code AS "feeCode", name FROM property.fee WHERE fee_code = $1`, [cat.feeCode]);
    if (!fee) {
      throw new BadRequestException(
        `The fee row for "${cat.label}" is missing from this council’s fee register, so nothing can be charged under it. `
        + 'Reload the companion animal reference data, or add the fee in Fees and Charges.');
    }
    const fy = await this.fees.currentYearId(council);
    const [sched] = await this.tenant.query<any>(council,
      `SELECT amount FROM property.fee_schedule WHERE fee_id=$1 AND financial_year_id=$2`, [fee.id, fy]);
    if (!sched || sched.amount == null) {
      throw new BadRequestException(
        `There is no amount set for "${cat.label}" in this financial year. `
        + 'A companion animal registration fee is set by the Regulation and part of it is remitted to the Companion Animals Fund, '
        + 'so the figure is entered in Fees and Charges from the current regulation rather than typed here. '
        + (cat.why ? `This category is exempt, so the figure to enter is nil: ${cat.why}` : ''));
    }
    const priced: any = await this.fees.quoteFee(council, fee.id, 1, fy || undefined);
    /* WA reductions: a pensioner pays half, a working dog a quarter, and a one
       year registration made from 1 June, with five months or less of the
       registration year left, is half price. They do not compound beyond the
       smallest: the lowest fee that applies is charged, and named. */
    let amount = Number(priced.total) || 0, applied: string | null = null;
    const starts = String(opts.startsOn || new Date().toISOString().slice(0, 10));
    if (jur === 'WA') {
      const options: Array<[string, number]> = [];
      if (concession === 'pensioner') options.push(['pensioner', 0.5]);
      if (concession === 'working_dog') options.push(['working_dog', 0.25]);
      const m = Number(starts.slice(5, 7));
      if (cat.kind === 'term' && cat.termYears === 1 && m >= 6 && m <= 10) options.push(['half_year', 0.5]);
      for (const [k, f] of options) { const v = Math.round(Number(priced.total) * f * 100) / 100; if (v < amount) { amount = v; applied = k; } }
    }
    const expiresOn = cat.kind === 'term' ? waTermEnd(starts, cat.termYears || 1) : null;
    return {
      animalId: animal.id, animalNumber: animal.animal_number,
      categoryCode: cat.code, categoryLabel: cat.label, kind: cat.kind, termYears: cat.termYears || null, jurisdiction: jur,
      feeId: fee.id, feeCode: fee.feeCode, financialYearId: fy, fullAmount: Number(priced.total) || 0, concession: applied, expiresOn,
      exemptionReference: String(opts.exemptionReference || '').trim() || null,
      amount, priced, discountAmount: Math.round((Number(priced.total) - amount) * 100) / 100, isExempt: amount === 0, why: cat.why || null,
    };
  }

  /**
   * Register an animal, or issue it an annual permit.
   *
   * THE FEE IS RAISED HERE unless the category is nil, and a nil category
   * raises no charge at all rather than a charge for nothing. A $0 fee charge
   * on a working dog is a line on a farmer's account that somebody will ring
   * about, and an exemption the council can show is worth more than a receipt
   * for nothing.
   */
  async register(council: string, userId: string | null, officerName: string | null, animalId: string, dto: any) {
    const quote = await this.quote(council, animalId, dto.categoryCode, { concession: dto.concession, exemptionReference: dto.exemptionReference, startsOn: this.trim(dto.startsOn) });
    const settings = await this.settings(council);
    return this.tenant.withUser(council, userId, async (c) => {
      const [animal] = (await c.query(
        `SELECT * FROM property.animal WHERE id=$1 FOR UPDATE`, [animalId])).rows;
      if (!animal) throw new NotFoundException('That animal is not on this council’s register.');
      if (animal.status !== 'active') {
        throw new ConflictException(`${animal.animal_number} is recorded as ${animal.status} and is not registered.`);
      }
      if (quote.kind === 'lifetime') {
        const already = (await c.query(
          `SELECT id, starts_on, category_code FROM property.animal_registration
            WHERE animal_id=$1 AND kind='lifetime' AND status='active'`, [animalId])).rows[0];
        if (already) {
          throw new ConflictException(
            `${animal.animal_number} has held a lifetime registration since ${String(already.starts_on).slice(0, 10)} `
            + `as "${already.category_code}". A lifetime registration is registered ONCE: if the category is wrong, `
            + 'change the category on that registration rather than taking the fee a second time.');
        }
      } else {
        const live = (await c.query(
          `SELECT id, kind, expires_on FROM property.animal_registration
            WHERE animal_id=$1 AND kind IN ('annual_permit','term') AND kind=$2 AND status='active' AND expires_on >= current_date`, [animalId, quote.kind])).rows[0];
        if (live) {
          throw new ConflictException(
            `${animal.animal_number} already holds ${live.kind === 'term' ? 'a registration' : 'an annual permit'} that runs to ${String(live.expires_on).slice(0, 10)}. `
            + 'Renew it when it expires rather than issuing a second one.');
        }
      }
      if (quote.kind === 'lifetime' || quote.kind === 'term') {
        const other = (await c.query(`SELECT kind, expires_on FROM property.animal_registration WHERE animal_id=$1 AND kind IN ('lifetime','term') AND kind<>$2 AND status='active' AND (expires_on IS NULL OR expires_on >= current_date)`, [animalId, quote.kind])).rows[0];
        if (other) throw new ConflictException(`${animal.animal_number} is already registered${other.expires_on ? ` to ${String(other.expires_on).slice(0, 10)}` : ' for life'}. Cancel that registration first if it is being replaced.`);
      }
      const starts = this.trim(dto.startsOn) || new Date().toISOString().slice(0, 10);
      const expires = quote.kind === 'annual_permit'
        ? new Date(new Date(starts + 'T00:00:00Z').getTime() + settings.permitMonths * 30.4375 * 86400000)
            .toISOString().slice(0, 10)
        : quote.kind === 'term' ? quote.expiresOn : null;
      /* THE NIL CASE RAISES NO CHARGE. See the note on the method. */
      let charge: any = null;
      if (quote.amount > 0) {
        charge = await this.fees.raiseFeeOn(c, userId, {
          feeId: quote.feeId, quantity: 1, customerId: animal.customer_id || undefined,
          moduleCode: 'animals', sourceRecordId: animalId,
          regarding: `${animal.animal_number} · ${quote.categoryLabel}${quote.concession ? ` (${quote.concession.replace('_', ' ')} concession)` : ''}`,
          discountAmount: quote.discountAmount || undefined,
        }, quote.financialYearId, quote.priced);
      }
      const r = await c.query(
        `INSERT INTO property.animal_registration
           (animal_id, kind, category_code, fee_id, fee_charge_id, amount, starts_on, expires_on, notes, term_years, concession, exemption_reference)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [animalId, quote.kind, quote.categoryCode, quote.feeId, charge?.id || null,
         quote.amount, starts, expires, this.trim(dto.notes), quote.termYears, quote.concession, quote.exemptionReference]);
      await this.event(c, animalId, quote.kind === 'annual_permit' ? 'permit_issued' : 'registered',
        quote.amount > 0
          ? `${quote.categoryLabel} — $${quote.amount.toFixed(2)}, charge ${charge.chargeNumber}.`
          : `${quote.categoryLabel} — no fee: ${quote.why || 'exempt'}`,
        userId, officerName);
      return {
        id: r.rows[0].id, animalNumber: animal.animal_number, kind: quote.kind,
        amount: quote.amount, isExempt: quote.amount === 0, expiresOn: expires,
        chargeNumber: charge?.chargeNumber || null,
        /* The CAR again: a new registration is the other thing that has to
           reach the register the council does not run. */
        carLodgementNeeded: quote.jurisdiction !== 'WA', concession: quote.concession,
      };
    }).then(async (res: any) => ({ ...res, registryMessageId: res.carLodgementNeeded ? await this.toRegistry(council, userId, 'registration', animalId, String(res.id), { registrationId: res.id, registrationKind: res.kind, expiresOn: res.expiresOn }) : null }));
  }

  /** WP13.01: renew a WA one or three year registration. The new term starts
   *  the day after the old one ended (or today, when it lapsed more than a
   *  year ago) and runs to the 31 October that term reaches. */
  private async renewTerm(council: string, userId: string | null, officerName: string | null, old: any, dto: any) {
    const prevEnd = String(old.expires_on instanceof Date ? old.expires_on.toISOString() : old.expires_on).slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    const next = new Date(new Date(prevEnd + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10);
    const longLapsed = (new Date(today + 'T00:00:00Z').getTime() - new Date(prevEnd + 'T00:00:00Z').getTime()) > 365 * 86400000;
    const starts = longLapsed ? today : next;
    const quote = await this.quote(council, old.animal_id, dto.categoryCode || old.category_code, { concession: dto.concession ?? old.concession, exemptionReference: dto.exemptionReference ?? old.exemption_reference, startsOn: starts });
    if (quote.kind !== 'term') throw new BadRequestException('Renew to a one or three year registration; a lifetime registration is a new registration.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [animal] = (await c.query(`SELECT * FROM property.animal WHERE id=$1`, [old.animal_id])).rows;
      let charge: any = null;
      if (quote.amount > 0) {
        charge = await this.fees.raiseFeeOn(c, userId, {
          feeId: quote.feeId, quantity: 1, customerId: animal.customer_id || undefined,
          moduleCode: 'animals', sourceRecordId: old.animal_id,
          regarding: `${old.animal_number} · ${quote.categoryLabel} renewal`,
          discountAmount: quote.discountAmount || undefined,
        }, quote.financialYearId, quote.priced);
      }
      await c.query(`UPDATE property.animal_registration SET status='superseded', updated_at=now() WHERE id=$1`, [old.id]);
      const r = await c.query(
        `INSERT INTO property.animal_registration (animal_id, kind, category_code, fee_id, fee_charge_id, amount, starts_on, expires_on, notes, term_years, concession, exemption_reference)
         VALUES ($1,'term',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [old.animal_id, quote.categoryCode, quote.feeId, charge?.id || null, quote.amount, starts, quote.expiresOn, this.trim(dto.notes), quote.termYears, quote.concession, quote.exemptionReference]);
      await this.event(c, old.animal_id, 'registered',
        `Registration renewed to ${quote.expiresOn}` + (quote.amount > 0 ? `, $${quote.amount.toFixed(2)}, charge ${charge.chargeNumber}.` : ', no fee.')
        + (longLapsed ? ' The previous registration had lapsed by more than a year, so the new term starts today.' : ''), userId, officerName);
      return { id: r.rows[0].id, expiresOn: quote.expiresOn, amount: quote.amount };
    });
  }

  /** Renew an annual permit. A renewal is a new row, not an edited one. */
  async renewPermit(council: string, userId: string | null, officerName: string | null, registrationId: string, dto: any = {}) {
    const [old] = await this.tenant.query<any>(council,
      `SELECT r.*, a.animal_number FROM property.animal_registration r
         JOIN property.animal a ON a.id = r.animal_id WHERE r.id = $1`, [registrationId]);
    if (!old) throw new NotFoundException('That registration is not on the register.');
    if (old.kind === 'lifetime') {
      throw new BadRequestException('A lifetime registration is not renewed. Only an annual permit or a WA one or three year registration expires.');
    }
    const settings = await this.settings(council);
    if (old.kind === 'term') return this.renewTerm(council, userId, officerName, old, dto);
    const quote = await this.quote(council, old.animal_id, old.category_code);
    return this.tenant.withUser(council, userId, async (c) => {
      /* THE NEW TERM STARTS WHERE THE OLD ONE ENDED, not today, so a resident
         who renews a fortnight late does not get a fortnight free and a
         resident who renews a fortnight early does not lose one. A permit that
         expired more than a year ago starts today instead, because backdating
         a year of cover nobody had is worse than the gap. */
      const prevEnd = new Date(String(old.expires_on).slice(0, 10) + 'T00:00:00Z');
      const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
      const longLapsed = (today.getTime() - prevEnd.getTime()) > 365 * 86400000;
      const starts = longLapsed ? today : prevEnd;
      const expires = new Date(starts.getTime() + settings.permitMonths * 30.4375 * 86400000);
      let charge: any = null;
      const [animal] = (await c.query(`SELECT * FROM property.animal WHERE id=$1`, [old.animal_id])).rows;
      if (quote.amount > 0) {
        charge = await this.fees.raiseFeeOn(c, userId, {
          feeId: quote.feeId, quantity: 1, customerId: animal.customer_id || undefined,
          moduleCode: 'animals', sourceRecordId: old.animal_id,
          regarding: `${old.animal_number} · ${quote.categoryLabel} renewal`,
        }, quote.financialYearId, quote.priced);
      }
      await c.query(`UPDATE property.animal_registration SET status='superseded', updated_at=now() WHERE id=$1`, [registrationId]);
      const r = await c.query(
        `INSERT INTO property.animal_registration
           (animal_id, kind, category_code, fee_id, fee_charge_id, amount, starts_on, expires_on, notes)
         VALUES ($1,'annual_permit',$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [old.animal_id, quote.categoryCode, quote.feeId, charge?.id || null, quote.amount,
         starts.toISOString().slice(0, 10), expires.toISOString().slice(0, 10), this.trim(dto.notes)]);
      await this.event(c, old.animal_id, 'permit_renewed',
        `Renewed to ${expires.toISOString().slice(0, 10)}`
        + (quote.amount > 0 ? `, $${quote.amount.toFixed(2)}, charge ${charge.chargeNumber}.` : ', no fee.')
        + (longLapsed ? ' The previous permit had lapsed by more than a year, so the new term starts today.' : ''),
        userId, officerName);
      return { id: r.rows[0].id, expiresOn: expires.toISOString().slice(0, 10), amount: quote.amount };
    });
  }

  /** The annual permits coming due, for a reminder somebody actually sends. */
  async renewalsDue(council: string) {
    const settings = await this.settings(council);
    if (settings.renewalReminderDays == null) return [];
    return this.tenant.query(council,
      `SELECT r.id, r.kind, r.expires_on AS "expiresOn", r.category_code AS "categoryCode", r.amount,
              a.id AS "animalId", a.animal_number AS "animalNumber", a.name, a.species,
              cu.full_name AS "ownerName", cu.email AS "ownerEmail",
              (r.expires_on - current_date) AS "daysLeft"
         FROM property.animal_registration r
         JOIN property.animal a ON a.id = r.animal_id
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
        WHERE r.kind IN ('annual_permit','term') AND r.status = 'active'
          AND a.status = 'active'
          AND r.expires_on <= current_date + ($1::int)
        ORDER BY r.expires_on`, [settings.renewalReminderDays]);
  }

  /** Record that a registration or a declaration was entered on the CAR. */
  async recordCarLodgement(council: string, userId: string | null, officerName: string | null, dto: any) {
    const what = this.trim(dto.what);
    if (!['registration', 'declaration'].includes(String(what))) {
      throw new BadRequestException('Say what was lodged: a registration or a declaration.');
    }
    if (!dto.id) throw new BadRequestException('Name the record that was lodged.');
    return this.tenant.withUser(council, userId, async (c) => {
      const table = what === 'registration' ? 'property.animal_registration' : 'property.dangerous_dog';
      const r = await c.query(
        `UPDATE ${table} SET car_lodged_at = now(), car_reference = $2, updated_at = now()
          WHERE id = $1 RETURNING animal_id`, [dto.id, this.trim(dto.reference)]);
      if (!r.rowCount) throw new NotFoundException('That record is not on the register.');
      if (what === 'registration') {
        await c.query(`UPDATE property.animal_registration SET car_lodged_by = $2 WHERE id = $1`, [dto.id, userId]);
      }
      if (r.rows[0].animal_id) {
        await this.event(c, r.rows[0].animal_id, 'car_lodged',
          `Entered on the NSW Companion Animals Register${this.trim(dto.reference) ? ` (${this.trim(dto.reference)})` : ''}. `
          + 'iConciergeCRM does not transmit: this records that a person lodged it.', userId, officerName);
      }
      return { ok: true };
    });
  }

  // ===========================================================================
  // THE DECLARATION
  // ===========================================================================
  /**
   * Serve a notice of intention to declare.
   *
   * This is the step a product usually leaves out, and leaving it out is what
   * loses the appeal. The Act does not let a council declare a dog dangerous
   * out of the blue: it serves notice of what it intends to do, the owner has a
   * period in which to object, and the council considers any objection. A
   * declaration with no notice behind it is set aside, the dog goes back to
   * being an ordinary dog, and the council pays the costs.
   */
  async serveIntention(council: string, userId: string | null, officerName: string | null, animalId: string, dto: any) {
    const kind = ['dangerous', 'menacing', 'restricted'].includes(dto.declarationType) ? dto.declarationType : null;
    if (!kind) throw new BadRequestException('Say which declaration is intended: dangerous, menacing or restricted.');
    const grounds = this.trim(dto.grounds);
    if (!grounds) {
      throw new BadRequestException(
        'Give the grounds. They go on the notice the owner is served with, they are what the owner objects to, '
        + 'and they are the first thing a court asks for if the declaration is appealed.');
    }
    const served = this.trim(dto.intentionServedAt) || new Date().toISOString().slice(0, 10);
    /* SEVEN DAYS TO OBJECT, counted from service and not from today, so a
       notice posted on Friday and recorded on Monday still gives the owner the
       days they are entitled to. A council may give longer. */
    const days = Number(dto.objectionDays);
    const objectionDays = Number.isFinite(days) && days >= 7 ? days : 7;
    return this.tenant.withUser(council, userId, async (c) => {
      const [animal] = (await c.query(`SELECT * FROM property.animal WHERE id=$1`, [animalId])).rows;
      if (!animal) throw new NotFoundException('That animal is not on this council’s register.');
      if (animal.species !== 'dog') {
        throw new BadRequestException(
          'A dangerous, menacing or restricted declaration is made about a DOG. '
          + `${animal.animal_number} is recorded as a ${animal.species}.`);
      }
      const open = (await c.query(
        `SELECT id, stage FROM property.dangerous_dog
          WHERE animal_id=$1 AND stage IN ('notice_of_intention','declared')`, [animalId])).rows[0];
      if (open) {
        throw new ConflictException(open.stage === 'declared'
          ? `${animal.animal_number} is already declared. Revoke that declaration before starting another.`
          : `A notice of intention for ${animal.animal_number} is already open and undecided.`);
      }
      const closes = new Date(new Date(served + 'T00:00:00Z').getTime() + objectionDays * 86400000)
        .toISOString().slice(0, 10);
      const r = await c.query(
        `INSERT INTO property.dangerous_dog
           (property_id, animal_id, is_dangerous, dog_name, breed, colour, microchip_number,
            declaration_type, stage, grounds, intention_served_at, objection_closes_on,
            declared_date, notes)
         VALUES ($1,$2,true,$3,$4,$5,$6,$7,'notice_of_intention',$8,$9::date,$10::date,$9::date,$11)
         RETURNING id`,
        [animal.property_id, animalId, animal.name, animal.breed, animal.colour, animal.microchip_number,
         kind, grounds, served, closes, this.trim(dto.notes)]);
      await this.event(c, animalId, 'intention_served',
        `Notice of intention to declare ${kind} served on ${served}. The owner may object until ${closes}.`,
        userId, officerName);
      return { id: r.rows[0].id, objectionClosesOn: closes };
    });
  }

  /** Record an objection the owner has made to a notice of intention. */
  async recordObjection(council: string, userId: string | null, officerName: string | null, declarationId: string, dto: any) {
    const detail = this.trim(dto.detail);
    if (!detail) throw new BadRequestException('Record what the owner said. It is what the council has to consider.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [d] = (await c.query(`SELECT * FROM property.dangerous_dog WHERE id=$1 FOR UPDATE`, [declarationId])).rows;
      if (!d) throw new NotFoundException('That declaration is not on the register.');
      if (d.stage !== 'notice_of_intention') {
        throw new ConflictException('An objection is made to a notice of intention. This one is already ' + d.stage + '.');
      }
      await c.query(
        `UPDATE property.dangerous_dog SET objection_received_at = COALESCE($2::date, current_date),
                objection_detail = $3, updated_at = now() WHERE id=$1`,
        [declarationId, this.trim(dto.receivedAt), detail]);
      if (d.animal_id) {
        await this.event(c, d.animal_id, 'note', `The owner objected to the notice of intention: ${detail}`, userId, officerName);
      }
      return { ok: true };
    });
  }

  /**
   * Make the declaration.
   *
   * REFUSED BEFORE THE OBJECTION PERIOD CLOSES, by name. That is the one
   * refusal in this module that saves a council money rather than embarrassment:
   * a declaration made inside the period is invalid, and the owner's solicitor
   * knows it.
   */
  async declare(council: string, userId: string | null, officerName: string | null, declarationId: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [d] = (await c.query(
        `SELECT d.*, a.animal_number FROM property.dangerous_dog d
           LEFT JOIN property.animal a ON a.id = d.animal_id
          WHERE d.id = $1 FOR UPDATE OF d`, [declarationId])).rows;
      if (!d) throw new NotFoundException('That declaration is not on the register.');
      if (d.stage === 'declared') throw new ConflictException('That dog is already declared.');
      if (d.stage !== 'notice_of_intention') {
        throw new ConflictException(
          `This record is ${d.stage}. A declaration is made from an open notice of intention, so serve one first.`);
      }
      const closes = d.objection_closes_on ? String(d.objection_closes_on).slice(0, 10) : null;
      const today = new Date().toISOString().slice(0, 10);
      if (closes && today < closes && dto.force !== true) {
        throw new ConflictException(
          `The owner has until ${closes} to object to this notice. A declaration made before the objection period `
          + 'closes is invalid and is set aside on appeal, with costs. Wait until the period has closed, or record '
          + 'the owner’s objection and then decide it.');
      }
      /* THE CONTROL REQUIREMENTS ARE SET WHEN THE DECLARATION IS MADE, because
         they start running from it: the owner has a fixed time to have a
         compliant enclosure and to have the dog desexed, and "when did that
         clock start" is the question asked when it is not done. */
      const desexBy = this.trim(dto.desexingRequiredBy)
        || new Date(Date.now() + 28 * 86400000).toISOString().slice(0, 10);
      await c.query(
        `UPDATE property.dangerous_dog SET
           stage = 'declared', status = 'active', declared_date = COALESCE($2::date, current_date),
           declared_by = $3, desexing_required_by = $4::date,
           enclosure_required = COALESCE($5, enclosure_required),
           notes = COALESCE($6, notes), updated_at = now()
         WHERE id = $1`,
        [declarationId, this.trim(dto.declaredDate), userId, desexBy,
         dto.enclosureRequired === undefined ? null : dto.enclosureRequired === true, this.trim(dto.notes)]);
      if (d.animal_id) {
        await this.event(c, d.animal_id, 'declared',
          `Declared ${d.declaration_type}. The enclosure, the collar, the signage and desexing by ${desexBy} are now required, `
          + 'and the dog needs an annual permit.', userId, officerName);
      }
      return {
        id: declarationId, declarationType: d.declaration_type, desexingRequiredBy: desexBy,
        /* A declared dog needs an annual permit, which is a separate act and a
           separate fee. Said here so the screen can offer it rather than
           leaving a council to find out at audit. */
        annualPermitRequired: true, carLodgementNeeded: true,
      };
    }).then(async (res: any) => { const [d] = await this.tenant.query<any>(council, `SELECT animal_id, declared_date::text AS declared FROM property.dangerous_dog WHERE id=$1`, [declarationId]); return { ...res, registryMessageId: await this.toRegistry(council, userId, 'declaration', d?.animal_id || null, declarationId, { declarationId, declarationType: res.declarationType, declaredOn: d?.declared }) }; });
  }

  /** Record what an officer found when they inspected the control requirements. */
  async recordControls(council: string, userId: string | null, officerName: string | null, declarationId: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [d] = (await c.query(`SELECT * FROM property.dangerous_dog WHERE id=$1`, [declarationId])).rows;
      if (!d) throw new NotFoundException('That declaration is not on the register.');
      await c.query(
        `UPDATE property.dangerous_dog SET
           enclosure_compliant = COALESCE($2, enclosure_compliant),
           enclosure_inspected_on = COALESCE($3::date, enclosure_inspected_on),
           collar_issued_on = COALESCE($4::date, collar_issued_on),
           signage_displayed = COALESCE($5, signage_displayed),
           notes = COALESCE($6, notes), updated_at = now()
         WHERE id = $1`,
        [declarationId,
         dto.enclosureCompliant === undefined ? null : dto.enclosureCompliant === true,
         this.trim(dto.enclosureInspectedOn), this.trim(dto.collarIssuedOn),
         dto.signageDisplayed === undefined ? null : dto.signageDisplayed === true,
         this.trim(dto.notes)]);
      if (d.animal_id) {
        const bits: string[] = [];
        if (dto.enclosureCompliant !== undefined) bits.push(`enclosure ${dto.enclosureCompliant === true ? 'compliant' : 'NOT compliant'}`);
        if (dto.collarIssuedOn) bits.push('collar issued');
        if (dto.signageDisplayed !== undefined) bits.push(`signage ${dto.signageDisplayed === true ? 'displayed' : 'NOT displayed'}`);
        await this.event(c, d.animal_id, 'note',
          `Control requirements inspected: ${bits.join(', ') || 'no change recorded'}.`, userId, officerName);
      }
      return { ok: true };
    });
  }

  /** Revoke a declaration. The reason is required and it stays on the record. */
  async revoke(council: string, userId: string | null, officerName: string | null, declarationId: string, dto: any) {
    const reason = this.trim(dto.reason);
    if (!reason) {
      throw new BadRequestException(
        'Say why the declaration is being revoked. A dog that stops being dangerous on paper with no reason given is '
        + 'the entry a neighbour who was bitten will ask about.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [d] = (await c.query(`SELECT * FROM property.dangerous_dog WHERE id=$1 FOR UPDATE`, [declarationId])).rows;
      if (!d) throw new NotFoundException('That declaration is not on the register.');
      if (d.stage === 'revoked') throw new ConflictException('That declaration has already been revoked.');
      await c.query(
        `UPDATE property.dangerous_dog SET stage='revoked', status='revoked', revoked_at = COALESCE($2::date, current_date),
                revocation_reason = $3, updated_at = now() WHERE id=$1`,
        [declarationId, this.trim(dto.revokedAt), reason]);
      /* THE ANNUAL PERMIT GOES WITH IT. A dangerous dog needs one because it is
         declared; once it is not declared, continuing to charge for the permit
         is charging for an obligation that no longer exists. */
      if (d.animal_id) {
        await c.query(
          `UPDATE property.animal_registration SET status='expired', updated_at=now()
            WHERE animal_id=$1 AND kind='annual_permit' AND category_code='dangerous_dog' AND status='active'`, [d.animal_id]);
        await this.event(c, d.animal_id, 'declaration_revoked', reason, userId, officerName);
      }
      return { ok: true };
    });
  }

  /** The owner has appealed to the Local Court. */
  async recordAppeal(council: string, userId: string | null, officerName: string | null, declarationId: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [d] = (await c.query(`SELECT * FROM property.dangerous_dog WHERE id=$1 FOR UPDATE`, [declarationId])).rows;
      if (!d) throw new NotFoundException('That declaration is not on the register.');
      const outcome = this.trim(dto.outcome);
      if (outcome && !['upheld', 'set_aside', 'varied', 'withdrawn'].includes(outcome)) {
        throw new BadRequestException('The outcome of an appeal is upheld, set aside, varied or withdrawn.');
      }
      await c.query(
        `UPDATE property.dangerous_dog SET appeal_lodged_at = COALESCE($2::date, appeal_lodged_at, current_date),
                appeal_outcome = COALESCE($3, appeal_outcome),
                stage = CASE WHEN $3 = 'set_aside' THEN 'set_aside' ELSE stage END,
                status = CASE WHEN $3 = 'set_aside' THEN 'revoked' ELSE status END,
                updated_at = now()
          WHERE id=$1`, [declarationId, this.trim(dto.lodgedAt), outcome]);
      if (d.animal_id) {
        await this.event(c, d.animal_id, 'note',
          outcome ? `Appeal ${outcome.replace('_', ' ')}.` : 'An appeal was lodged against the declaration.',
          userId, officerName);
      }
      return { ok: true };
    });
  }

  /**
   * WARNINGS AND HISTORY FOR A PERSON OR A PROPERTY (WP13.09): the animals,
   * any dangerous, menacing or restricted declaration, the incidents and every
   * penalty notice and caution, in one view, so a ranger deciding what to do
   * next sees the whole history rather than one register at a time.
   */
  async history(council: string, q: any = {}) {
    const customerId = q.customerId || null; const propertyId = q.propertyId || null;
    if (!customerId && !propertyId) throw new BadRequestException('Choose the person or the property.');
    const animals = await this.tenant.query<any>(council,
      `SELECT a.id, a.animal_number AS "animalNumber", a.species, a.name, a.breed, a.status,
              cu.full_name AS "ownerName", p.formatted_address AS address
         FROM property.animal a LEFT JOIN property.customer cu ON cu.id=a.customer_id LEFT JOIN property.property p ON p.id=a.property_id
        WHERE ($1::uuid IS NOT NULL AND a.customer_id=$1::uuid) OR ($2::uuid IS NOT NULL AND a.property_id=$2::uuid)
        ORDER BY a.status, a.animal_number`, [customerId, propertyId]);
    const ids = animals.map((a: any) => a.id);
    const declarations = await this.tenant.query<any>(council,
      `SELECT d.id, d.declaration_type AS "declarationType", d.stage, d.declared_date AS "declaredDate", d.revoked_at AS "revokedAt",
              COALESCE(a.name, d.dog_name) AS "animalName", a.animal_number AS "animalNumber"
         FROM property.dangerous_dog d LEFT JOIN property.animal a ON a.id=d.animal_id
        WHERE d.animal_id = ANY($1::uuid[]) OR ($2::uuid IS NOT NULL AND d.property_id=$2::uuid)
        ORDER BY COALESCE(d.declared_date, d.intention_served_at) DESC NULLS LAST`, [ids, propertyId]);
    const incidents = await this.tenant.query<any>(council,
      `SELECT i.id, i.kind, i.happened_at AS "happenedAt", i.location_text AS "locationText", i.outcome, i.closed_at AS "closedAt",
              a.animal_number AS "animalNumber", a.name AS "animalName"
         FROM property.animal_incident i LEFT JOIN property.animal a ON a.id=i.animal_id
        WHERE i.animal_id = ANY($1::uuid[]) OR ($2::uuid IS NOT NULL AND i.property_id=$2::uuid)
        ORDER BY i.happened_at DESC LIMIT 200`, [ids, propertyId]);
    const infringements = await this.tenant.query<any>(council,
      `SELECT n.id, n.notice_number AS "noticeNumber", n.status, n.offence_at AS "offenceAt", o.short_title AS offence, o.category,
              n.amount, n.cautioned_at AS "cautionedAt", n.location_text AS "locationText"
         FROM property.infringement n JOIN property.offence o ON o.id=n.offence_id
        WHERE ($1::uuid IS NOT NULL AND n.customer_id=$1::uuid) OR ($2::uuid IS NOT NULL AND n.property_id=$2::uuid)
        ORDER BY n.offence_at DESC LIMIT 200`, [customerId, propertyId]);
    const live = declarations.filter((d: any) => !d.revokedAt && ['declared', 'notice_of_intention'].includes(d.stage));
    const warnings: string[] = [];
    for (const d of live) warnings.push(`${String(d.declarationType).replace(/_/g, ' ')} ${d.stage === 'notice_of_intention' ? 'declaration proposed' : 'declared'}: ${d.animalName || d.animalNumber || 'an animal'}`);
    const attacks = incidents.filter((i: any) => /^attack/.test(i.kind)).length;
    if (attacks) warnings.push(`${attacks} attack${attacks === 1 ? '' : 's'} recorded`);
    const cautions = infringements.filter((n: any) => n.status === 'cautioned' || n.cautionedAt).length;
    if (cautions) warnings.push(`${cautions} caution${cautions === 1 ? '' : 's'} given`);
    const unpaid = infringements.filter((n: any) => ['issued', 'served', 'under_review', 'court_elected', 'referred', 'final_demand', 'fer_registered'].includes(n.status)).length;
    if (unpaid) warnings.push(`${unpaid} penalty notice${unpaid === 1 ? '' : 's'} outstanding`);
    return {
      warnings, animals, declarations, incidents,
      infringements: infringements.map((n: any) => ({ ...n, amount: n.amount == null ? null : Number(n.amount) })),
    };
  }

  async listDeclarations(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.stage) { params.push(q.stage); where.push(`d.stage = $${params.length}`); }
    if (q.declarationType) { params.push(q.declarationType); where.push(`d.declaration_type = $${params.length}`); }
    return this.tenant.query(council,
      `SELECT d.id, d.declaration_type AS "declarationType", d.stage,
              d.intention_served_at AS "intentionServedAt", d.objection_closes_on AS "objectionClosesOn",
              d.declared_date AS "declaredDate", d.revoked_at AS "revokedAt",
              d.enclosure_compliant AS "enclosureCompliant", d.desexing_required_by AS "desexingRequiredBy",
              d.dog_name AS "dogName", d.breed, d.microchip_number AS "microchipNumber",
              d.animal_id AS "animalId", a.animal_number AS "animalNumber",
              cu.full_name AS "ownerName",
              p.formatted_address AS "propertyAddress"
         FROM property.dangerous_dog d
         LEFT JOIN property.animal a ON a.id = d.animal_id
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
         LEFT JOIN property.property p ON p.id = COALESCE(a.property_id, d.property_id)
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY COALESCE(d.declared_date, d.intention_served_at) DESC NULLS LAST
        LIMIT 500`, params);
  }

  // ===========================================================================
  // INCIDENTS
  // ===========================================================================
  async saveIncident(council: string, userId: string | null, officerName: string | null, dto: any) {
    const kinds = ['attack_person', 'attack_animal', 'rush', 'nuisance_barking', 'nuisance_roaming', 'faeces', 'other'];
    const kind = kinds.includes(dto.kind) ? dto.kind : null;
    if (!kind) throw new BadRequestException('Say what happened: an attack on a person or an animal, a rush, a nuisance, or other.');
    if (!this.trim(dto.description)) {
      throw new BadRequestException('Describe what happened. It is the whole of the record, and it is what a declaration rests on.');
    }
    /* AN ATTACK ON A PERSON NEEDS THE PERSON. Not for the council's
       convenience: an attack report with no victim is a report the council
       cannot act on, cannot report to the Office of Local Government, and
       cannot defend a declaration with. */
    if (kind === 'attack_person' && !this.trim(dto.victimName) && !dto.victimCustomerId) {
      throw new BadRequestException(
        'An attack on a person needs the person named, or chosen from the customer register. '
        + 'A report with no victim cannot be acted on and cannot support a declaration.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      if (dto.id) {
        const [row] = (await c.query(`SELECT * FROM property.animal_incident WHERE id=$1`, [dto.id])).rows;
        if (!row) throw new NotFoundException('That incident is not on the register.');
        await c.query(
          `UPDATE property.animal_incident SET
             animal_id = COALESCE($2, animal_id), kind = $3,
             happened_at = COALESCE($4, happened_at), location_text = COALESCE($5, location_text),
             property_id = COALESCE($6, property_id), animal_described = COALESCE($7, animal_described),
             owner_described = COALESCE($8, owner_described),
             victim_customer_id = COALESCE($9, victim_customer_id), victim_name = COALESCE($10, victim_name),
             victim_is_animal = COALESCE($11, victim_is_animal),
             injuries = COALESCE($12, injuries), medical_treatment = COALESCE($13, medical_treatment),
             description = COALESCE($14, description), outcome = COALESCE($15, outcome),
             outcome_detail = COALESCE($16, outcome_detail), updated_at = now()
           WHERE id = $1`,
          [dto.id, dto.animalId || null, kind, this.trim(dto.happenedAt), this.trim(dto.locationText),
           dto.propertyId || null, this.trim(dto.animalDescribed), this.trim(dto.ownerDescribed),
           dto.victimCustomerId || null, this.trim(dto.victimName),
           dto.victimIsAnimal === undefined ? null : dto.victimIsAnimal === true,
           this.trim(dto.injuries), this.trim(dto.medicalTreatment), this.trim(dto.description),
           this.trim(dto.outcome), this.trim(dto.outcomeDetail)]);
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.animal_incident
           (animal_id, kind, happened_at, location_text, property_id, animal_described, owner_described,
            victim_customer_id, victim_name, victim_is_animal, injuries, medical_treatment,
            description, outcome, outcome_detail, created_by)
         VALUES ($1,$2,COALESCE($3, now()),$4,$5,$6,$7,$8,$9,COALESCE($10,false),$11,$12,$13,$14,$15,$16)
         RETURNING id`,
        [dto.animalId || null, kind, this.trim(dto.happenedAt), this.trim(dto.locationText),
         dto.propertyId || null, this.trim(dto.animalDescribed), this.trim(dto.ownerDescribed),
         dto.victimCustomerId || null, this.trim(dto.victimName), dto.victimIsAnimal === true,
         this.trim(dto.injuries), this.trim(dto.medicalTreatment), this.trim(dto.description),
         this.trim(dto.outcome), this.trim(dto.outcomeDetail), userId]);
      if (dto.animalId) {
        await this.event(c, dto.animalId, 'incident',
          `${kind.replace(/_/g, ' ')}: ${this.trim(dto.description)!.slice(0, 160)}`, userId, officerName);
      }
      return { id: r.rows[0].id };
    });
  }

  async listIncidents(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.kind) { params.push(q.kind); where.push(`i.kind = $${params.length}`); }
    if (q.animalId) { params.push(q.animalId); where.push(`i.animal_id = $${params.length}`); }
    if (q.open === 'true') where.push('i.closed_at IS NULL');
    return this.tenant.query(council,
      `SELECT i.id, i.kind, i.happened_at AS "happenedAt", i.reported_at AS "reportedAt",
              i.location_text AS "locationText", i.animal_described AS "animalDescribed",
              i.victim_name AS "victimName", i.victim_is_animal AS "victimIsAnimal", i.injuries,
              i.description, i.outcome, i.closed_at AS "closedAt",
              i.olg_reported_at AS "olgReportedAt", i.declaration_id AS "declarationId",
              i.animal_id AS "animalId", a.animal_number AS "animalNumber", a.name AS "animalName",
              cu.full_name AS "ownerName"
         FROM property.animal_incident i
         LEFT JOIN property.animal a ON a.id = i.animal_id
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY i.happened_at DESC LIMIT 500`, params);
  }

  /** Close an incident, with what the council did about it. */
  async closeIncident(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const outcomes = ['no_action', 'warning', 'penalty_notice', 'declaration', 'seizure', 'court', 'referred', 'other'];
    const outcome = outcomes.includes(dto.outcome) ? dto.outcome : null;
    if (!outcome) throw new BadRequestException('Say what the council did: no action, a warning, a penalty notice, a declaration, a seizure, court, or a referral.');
    if (!this.trim(dto.detail)) throw new BadRequestException('Say what was done, in a sentence. "No action" with no reason is the entry a complainant asks about.');
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `UPDATE property.animal_incident SET outcome=$2, outcome_detail=$3, closed_at=now(), updated_at=now()
          WHERE id=$1 AND closed_at IS NULL RETURNING animal_id`, [id, outcome, this.trim(dto.detail)]);
      if (!r.rowCount) throw new ConflictException('That incident is not open, or is not on the register.');
      if (r.rows[0].animal_id) {
        await this.event(c, r.rows[0].animal_id, 'note',
          `Incident closed: ${outcome.replace(/_/g, ' ')} — ${this.trim(dto.detail)}`, userId, officerName);
      }
      return { ok: true };
    });
  }

  /** Record that an attack was reported to the Office of Local Government. */
  async recordOlgReport(council: string, userId: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `UPDATE property.animal_incident SET olg_reported_at = now(), olg_reference = $2, updated_at = now()
          WHERE id = $1 RETURNING id`, [id, this.trim(dto.reference)]);
      if (!r.rowCount) throw new NotFoundException('That incident is not on the register.');
      return { ok: true, note: 'Recorded. iConciergeCRM does not transmit to the Office of Local Government.' };
    });
  }

  // ===========================================================================
  // THE POUND
  // ===========================================================================
  /**
   * Impound an animal.
   *
   * THE HOLDING PERIOD IS COMPUTED HERE and written on the row, from the
   * council's settings and from whether the animal can be identified. It is
   * not computed at read time, because the period an animal was held under is a
   * fact about the past: an animal identified on day six was not identified for
   * the first five, and the question asked later is what the clock said then.
   */
  async impound(council: string, userId: string | null, officerName: string | null, dto: any) {
    const reasons = ['roaming', 'attack', 'nuisance', 'surrendered', 'abandoned', 'unregistered', 'court_order', 'other'];
    const reason = reasons.includes(dto.reason) ? dto.reason : null;
    if (!reason) throw new BadRequestException('Say why the animal was seized.');
    const species = ['dog', 'cat', 'other'].includes(dto.species) ? dto.species : 'dog';
    const settings = await this.settings(council);
    const chip = this.chip(dto.microchipScanned);
    return this.tenant.withUser(council, userId, async (c) => {
      /* THE SCAN IS WHAT IDENTIFIES IT, so a scanned chip that is already on
         the register attaches the animal without anybody typing a name. That is
         the single most useful thing this module does at a pound door. */
      let animalId: string | null = dto.animalId || null;
      if (!animalId && chip) {
        animalId = (await c.query(`SELECT id FROM property.animal WHERE microchip_number=$1`, [chip])).rows[0]?.id || null;
      }
      const identified = !!animalId;
      const seized = this.trim(dto.seizedAt) || new Date().toISOString();
      const days = identified ? settings.holdingDaysIdentified : settings.holdingDaysUnidentified;
      const holdingUntil = new Date(new Date(seized).getTime() + days * 86400000).toISOString().slice(0, 10);
      const num = (await c.query(`SELECT meta.next_sequence_value('IMPOUND_NUMBER') AS v`)).rows[0].v;
      const r = await c.query(
        `INSERT INTO property.animal_impound
           (impound_number, animal_id, species, breed, colour, sex, microchip_scanned, description,
            seized_at, seized_from, property_id, reason, officer_id, officer_name, incident_id,
            facility, is_identified, identified_at, holding_until, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::date,$20)
         RETURNING id, impound_number AS "impoundNumber"`,
        [num, animalId, species, this.trim(dto.breed), this.trim(dto.colour), this.trim(dto.sex),
         chip, this.trim(dto.description), seized, this.trim(dto.seizedFrom), dto.propertyId || null,
         reason, userId, officerName, dto.incidentId || null,
         this.trim(dto.facility) || settings.poundName, identified, identified ? seized : null,
         holdingUntil, this.trim(dto.notes)]);
      if (animalId) {
        await this.event(c, animalId, 'impounded',
          `Impounded as ${num}: ${reason.replace('_', ' ')}. Held until ${holdingUntil}.`, userId, officerName);
      }
      return {
        id: r.rows[0].id, impoundNumber: r.rows[0].impoundNumber,
        animalId, isIdentified: identified, holdingUntil, holdingDays: days,
        /* Said back, because it is the sentence an officer at a pound door most
           needs: whether the clock is seven days or fourteen, and why. */
        holdingNote: identified
          ? `This animal can be identified, so it is held for ${days} days and its owner is told it is here.`
          : `This animal cannot be identified, so it is held for ${days} days. If a scan or a claim identifies it later, the period becomes ${settings.holdingDaysIdentified} days.`,
      };
    });
  }

  /**
   * Identify an animal already in the pound, which LENGTHENS the holding period.
   *
   * This is the method the whole table is shaped around. An animal that arrives
   * with no chip is held for seven days; the moment somebody works out whose it
   * is, the Act gives the owner fourteen. A product that left the original date
   * in place would destroy an animal on day eight that its owner was entitled
   * to claim until day fifteen. So the period is RECOMPUTED, and it only ever
   * moves outwards: a later identification never shortens a period an animal
   * has already been held under.
   */
  async identifyImpounded(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const settings = await this.settings(council);
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(`SELECT * FROM property.animal_impound WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!row) throw new NotFoundException('That impounding is not on the register.');
      if (row.outcome) throw new ConflictException(`${row.impound_number} is already ${row.outcome}.`);
      let animalId: string | null = dto.animalId || null;
      const chip = this.chip(dto.microchipScanned) || row.microchip_scanned;
      if (!animalId && chip) {
        animalId = (await c.query(`SELECT id FROM property.animal WHERE microchip_number=$1`, [chip])).rows[0]?.id || null;
      }
      if (!animalId) {
        throw new BadRequestException(
          'To identify an animal, give the animal on the register or a microchip number that is on it. '
          + 'If the animal is not on the register yet, add it first and then identify this impounding against it.');
      }
      const base = new Date(row.seized_at).getTime();
      const longer = new Date(base + settings.holdingDaysIdentified * 86400000).toISOString().slice(0, 10);
      const existing = row.holding_until ? String(row.holding_until).slice(0, 10) : null;
      /* OUTWARDS ONLY. See the note on the method. */
      const holdingUntil = existing && existing > longer ? existing : longer;
      await c.query(
        `UPDATE property.animal_impound SET animal_id=$2, is_identified=true,
                identified_at = COALESCE(identified_at, now()), microchip_scanned = COALESCE($3, microchip_scanned),
                holding_until = $4::date, updated_at = now()
          WHERE id=$1`, [id, animalId, chip, holdingUntil]);
      await this.event(c, animalId, 'identified',
        `Identified in the pound as ${row.impound_number}. The holding period is now ${settings.holdingDaysIdentified} days, to ${holdingUntil}.`,
        userId, officerName);
      return { ok: true, animalId, holdingUntil, holdingDays: settings.holdingDaysIdentified };
    });
  }

  /** Record that the owner has been told their animal is here. */
  async notifyOwner(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const method = this.trim(dto.method);
    if (!method) throw new BadRequestException('Say how the owner was told: in person, by telephone, by post or by email.');
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `UPDATE property.animal_impound SET owner_notified_at = COALESCE($2, now()),
                notification_method = $3, updated_at = now()
          WHERE id=$1 AND outcome IS NULL RETURNING animal_id, impound_number`,
        [id, this.trim(dto.notifiedAt), method]);
      if (!r.rowCount) throw new ConflictException('That impounding is closed, or is not on the register.');
      if (r.rows[0].animal_id) {
        await this.event(c, r.rows[0].animal_id, 'note',
          `The owner was told the animal is impounded (${method}).`, userId, officerName);
      }
      return { ok: true };
    });
  }

  /** What the pound would charge to release this animal today. */
  async reclaimQuote(council: string, id: string) {
    const [row] = await this.tenant.query<any>(council,
      `SELECT i.*, a.animal_number, a.name FROM property.animal_impound i
         LEFT JOIN property.animal a ON a.id = i.animal_id WHERE i.id=$1`, [id]);
    if (!row) throw new NotFoundException('That impounding is not on the register.');
    const fy = await this.fees.currentYearId(council);
    const days = Math.max(1, Math.ceil((Date.now() - new Date(row.seized_at).getTime()) / 86400000));
    const lines: any[] = [];
    for (const [code, qty, label] of [['CA_POUND_RELEASE', 1, 'Release fee'], ['CA_POUND_DAILY', days, `Maintenance, ${days} day(s)`]] as const) {
      const [fee] = await this.tenant.query<any>(council, `SELECT id FROM property.fee WHERE fee_code=$1`, [code]);
      if (!fee) continue;
      const [sched] = await this.tenant.query<any>(council,
        `SELECT amount FROM property.fee_schedule WHERE fee_id=$1 AND financial_year_id=$2`, [fee.id, fy]);
      if (!sched || sched.amount == null) { lines.push({ code, label, amount: null, priced: false }); continue; }
      const q = await this.fees.quoteFee(council, fee.id, qty, fy || undefined);
      lines.push({ code, label, feeId: fee.id, quantity: qty, amount: Number(q.total), priced: true });
    }
    const unpriced = lines.filter((l) => !l.priced).map((l) => l.label);
    return {
      impoundNumber: row.impound_number, animalNumber: row.animal_number, days,
      lines, total: lines.reduce((t, l) => t + (Number(l.amount) || 0), 0),
      unpriced,
      note: unpriced.length
        ? `${unpriced.join(' and ')} has no amount set for this year, so it is not on the release. Set it in Fees and Charges.`
        : null,
    };
  }

  /**
   * Release the animal to its owner, and raise what the pound is owed.
   *
   * The money is raised as fee charges rather than collected here, so a counter
   * can take it through the one payments path and a council that waives it can
   * waive it the way it waives everything else.
   */
  async reclaim(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const quote = await this.reclaimQuote(council, id);
    const fy = await this.fees.currentYearId(council);
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(`SELECT * FROM property.animal_impound WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!row) throw new NotFoundException('That impounding is not on the register.');
      if (row.outcome) throw new ConflictException(`${row.impound_number} is already ${row.outcome}.`);
      if (!this.trim(dto.releasedTo) && !row.animal_id) {
        throw new BadRequestException('Name the person the animal was released to.');
      }
      let firstCharge: any = null;
      if (dto.waiveFees !== true) {
        for (const line of quote.lines) {
          if (!line.priced || !(Number(line.amount) > 0)) continue;
          const priced = await this.fees.quoteFee(council, line.feeId, line.quantity, fy || undefined);
          const ch = await this.fees.raiseFeeOn(c, userId, {
            feeId: line.feeId, quantity: line.quantity,
            customerId: (await c.query(`SELECT customer_id FROM property.animal WHERE id=$1`, [row.animal_id])).rows[0]?.customer_id || undefined,
            moduleCode: 'animals', sourceRecordId: id,
            regarding: `${row.impound_number} · ${line.label}`,
          }, fy, priced);
          if (!firstCharge) firstCharge = ch;
        }
      }
      await c.query(
        `UPDATE property.animal_impound SET outcome='reclaimed', outcome_at=now(),
                outcome_detail=$2, released_to=$3, fee_charge_id=COALESCE($4, fee_charge_id), updated_at=now()
          WHERE id=$1`,
        [id, this.trim(dto.detail) || (dto.waiveFees === true ? 'Released; fees waived.' : null),
         this.trim(dto.releasedTo), firstCharge?.id || null]);
      if (row.animal_id) {
        await this.event(c, row.animal_id, 'reclaimed',
          `Released from ${row.impound_number}`
          + (dto.waiveFees === true ? ', fees waived.' : quote.total > 0 ? `, $${quote.total.toFixed(2)} charged.` : '.'),
          userId, officerName);
      }
      return { ok: true, charged: dto.waiveFees === true ? 0 : quote.total, chargeNumber: firstCharge?.chargeNumber || null };
    });
  }

  /**
   * Record the outcome of an impounding other than a reclaim.
   *
   * THE HOLDING PERIOD IS ENFORCED HERE, and this is the refusal that matters
   * most in the module. Rehoming, transferring or destroying an animal before
   * its period has run is doing something irreversible while its owner is still
   * entitled to claim it.
   *
   * The ONE exception is the Act's: veterinary advice. An animal that is
   * suffering may be euthanased inside the period, and recording that requires
   * the vet's name and what they advised, so the decision has somebody's name
   * on it rather than a tick.
   */
  async closeImpound(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const outcomes = ['rehomed', 'transferred', 'euthanased', 'died', 'escaped', 'released_no_fee'];
    const outcome = outcomes.includes(dto.outcome) ? dto.outcome : null;
    if (!outcome) {
      throw new BadRequestException(
        'Say what happened to the animal: rehomed, transferred, euthanased, died, escaped, or released with no fee. '
        + 'Releasing it to its owner is the reclaim path, which raises what the pound is owed.');
    }
    if (outcome === 'euthanased') {
      if (!this.trim(dto.euthanasiaReason)) {
        throw new BadRequestException('Say why the animal was euthanased. It is the record the council answers for and the figure its annual return is built from.');
      }
      if (!this.trim(dto.euthanasiaAuthorisedBy)) {
        throw new BadRequestException('Name who authorised it. An animal destroyed with nobody named on the record is the entry an audit stops on.');
      }
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(`SELECT * FROM property.animal_impound WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!row) throw new NotFoundException('That impounding is not on the register.');
      if (row.outcome) throw new ConflictException(`${row.impound_number} is already ${row.outcome}.`);
      const until = row.holding_until ? String(row.holding_until).slice(0, 10) : null;
      const today = new Date().toISOString().slice(0, 10);
      /* `died` and `escaped` are not DECISIONS, they are things that happened,
         so the holding period has nothing to say about them. */
      const irreversible = ['rehomed', 'transferred', 'euthanased'].includes(outcome);
      if (irreversible && until && today < until) {
        const vet = this.trim(dto.vetName) && this.trim(dto.vetAdvice);
        if (!(outcome === 'euthanased' && vet)) {
          throw new ConflictException(
            `${row.impound_number} is held until ${until}, which is the period the Companion Animals Act gives its owner to `
            + `claim it (${row.is_identified ? 'it can be identified, so fourteen days' : 'it cannot be identified, so seven days'}). `
            + 'Nothing irreversible is done before then. The one exception is euthanasia on veterinary advice, which needs the '
            + 'vet’s name and what they advised recorded against it.');
        }
      }
      await c.query(
        `UPDATE property.animal_impound SET outcome=$2, outcome_at=now(), outcome_detail=$3,
                released_to=COALESCE($4, released_to),
                euthanasia_reason=$5, euthanasia_authorised_by=$6, euthanasia_method=$7,
                vet_name=COALESCE($8, vet_name), vet_advice=COALESCE($9, vet_advice), updated_at=now()
          WHERE id=$1`,
        [id, outcome, this.trim(dto.detail), this.trim(dto.releasedTo),
         this.trim(dto.euthanasiaReason), this.trim(dto.euthanasiaAuthorisedBy), this.trim(dto.euthanasiaMethod),
         this.trim(dto.vetName), this.trim(dto.vetAdvice)]);
      if (row.animal_id) {
        /* THE ANIMAL'S OWN STATUS FOLLOWS. An animal rehomed from a pound is no
           longer the previous owner's, and one that has been destroyed is not
           going to be registered again. A register that left them `active`
           would keep sending renewal reminders about them. */
        const status = outcome === 'rehomed' ? 'rehomed'
          : outcome === 'transferred' ? 'transferred_out'
          : ['euthanased', 'died'].includes(outcome) ? 'deceased' : null;
        if (status) {
          await c.query(
            `UPDATE property.animal SET status=$2,
                    deceased_date = CASE WHEN $2 = 'deceased' THEN current_date ELSE deceased_date END,
                    updated_at = now() WHERE id=$1`, [row.animal_id, status]);
          await c.query(
            `UPDATE property.animal_registration SET status='expired', updated_at=now()
              WHERE animal_id=$1 AND kind='annual_permit' AND status='active'`, [row.animal_id]);
        }
        await this.event(c, row.animal_id,
          outcome === 'rehomed' ? 'rehomed' : outcome === 'euthanased' ? 'euthanased' : 'note',
          outcome === 'euthanased'
            ? `Euthanased: ${this.trim(dto.euthanasiaReason)}. Authorised by ${this.trim(dto.euthanasiaAuthorisedBy)}.`
            : `${outcome.replace('_', ' ')}${this.trim(dto.detail) ? `: ${this.trim(dto.detail)}` : ''}.`,
          userId, officerName);
      }
      return { ok: true };
    });
  }

  async listImpounds(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.open === 'true') where.push('i.outcome IS NULL');
    if (q.outcome) { params.push(q.outcome); where.push(`i.outcome = $${params.length}`); }
    if (q.species) { params.push(q.species); where.push(`i.species = $${params.length}`); }
    return this.tenant.query(council,
      `SELECT i.id, i.impound_number AS "impoundNumber", i.species, i.breed, i.colour, i.sex,
              i.microchip_scanned AS "microchipScanned", i.description,
              i.seized_at AS "seizedAt", i.seized_from AS "seizedFrom", i.reason,
              i.officer_name AS "officerName", i.facility,
              i.is_identified AS "isIdentified", i.owner_notified_at AS "ownerNotifiedAt",
              i.holding_until AS "holdingUntil", i.outcome, i.outcome_at AS "outcomeAt",
              (i.holding_until - current_date) AS "daysLeft",
              i.animal_id AS "animalId", a.animal_number AS "animalNumber", a.name AS "animalName",
              cu.full_name AS "ownerName", cu.phone AS "ownerPhone"
         FROM property.animal_impound i
         LEFT JOIN property.animal a ON a.id = i.animal_id
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY i.seized_at DESC LIMIT 500`, params);
  }

  // ===========================================================================
  // THE DASHBOARD, AND THE RETURN THE ACT ASKS FOR
  // ===========================================================================
  async summary(council: string) {
    const [counts] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE a.status='active')::int AS "active",
              count(*) FILTER (WHERE a.status='active' AND a.species='dog')::int AS "dogs",
              count(*) FILTER (WHERE a.status='active' AND a.species='cat')::int AS "cats",
              count(*) FILTER (WHERE a.status='active' AND a.microchip_number IS NULL)::int AS "notIdentified",
              count(*) FILTER (WHERE a.status='active' AND NOT EXISTS (
                SELECT 1 FROM property.animal_registration r
                 WHERE r.animal_id=a.id AND ${REG_LIVE('r')}))::int AS "notRegistered"
         FROM property.animal a`);
    const [pound] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE outcome IS NULL)::int AS "inPound",
              count(*) FILTER (WHERE outcome IS NULL AND holding_until < current_date)::int AS "pastHolding",
              count(*) FILTER (WHERE outcome IS NULL AND owner_notified_at IS NULL AND is_identified)::int AS "toNotify"
         FROM property.animal_impound`);
    const [decl] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE stage='declared')::int AS "declared",
              count(*) FILTER (WHERE stage='notice_of_intention')::int AS "intentions",
              count(*) FILTER (WHERE stage='declared' AND enclosure_compliant IS NOT TRUE)::int AS "enclosureOutstanding"
         FROM property.dangerous_dog`);
    const [inc] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE closed_at IS NULL)::int AS "openIncidents",
              count(*) FILTER (WHERE kind='attack_person' AND happened_at > now() - interval '12 months')::int AS "attacksOnPeople",
              count(*) FILTER (WHERE kind IN ('attack_person','attack_animal')
                               AND happened_at > now() - interval '12 months'
                               AND olg_reported_at IS NULL)::int AS "attacksNotReported"
         FROM property.animal_incident`);
    const [permits] = await this.tenant.query<any>(council,
      /* EVERY COLUMN HERE IS QUALIFIED. The join brings in property.fee_charge,
         which has a `status` of its own, so an unqualified one is either
         ambiguous, as this was, or silently the other table's. */
      `SELECT count(*) FILTER (WHERE r.kind='annual_permit' AND r.status='active' AND r.expires_on >= current_date)::int AS "permitsLive",
              count(*) FILTER (WHERE r.kind='annual_permit' AND r.status='active' AND r.expires_on < current_date)::int AS "permitsExpired",
              COALESCE(sum(COALESCE(fc.balance,0)) FILTER (WHERE fc.status IN ('outstanding','part_paid')), 0) AS outstanding
         FROM property.animal_registration r
         LEFT JOIN property.fee_charge fc ON fc.id = r.fee_charge_id`);
    return { ...counts, ...pound, ...decl, ...inc, ...permits };
  }

  /**
   * The annual return the Act asks a council for.
   *
   * This is the report a council has to produce whether or not it has a system,
   * and the reason the pound table records exactly one outcome per impounding:
   * the return is a count by outcome, and a product that let an animal be both
   * rehomed and euthanased could not produce it.
   *
   * It is a READ. Nothing here is lodged with anybody: the figures are prepared
   * so a council can enter them where the Office of Local Government asks for
   * them, and the screen says so.
   */
  async annualReturn(council: string, year?: string) {
    const y = Number(String(year || '').slice(0, 4));
    const start = Number.isFinite(y) && y > 2000 ? `${y}-07-01` : null;
    const [range] = start
      ? [{ start, end: `${y + 1}-06-30`, label: `${y}/${String(y + 1).slice(2)}` }]
      : await this.tenant.query<any>(council,
          `SELECT start_date::text AS start, end_date::text AS end, label
             FROM property.financial_year WHERE is_current LIMIT 1`);
    if (!range) throw new BadRequestException('This council has no current financial year, so there is no period to report on.');
    const [registrations] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE kind='lifetime')::int AS "lifetime",
              count(*) FILTER (WHERE kind='annual_permit')::int AS "annualPermits",
              count(*) FILTER (WHERE kind='term')::int AS "termRegistrations",
              count(*) FILTER (WHERE amount = 0)::int AS "exempt",
              COALESCE(sum(amount), 0) AS "feesRaised"
         FROM property.animal_registration
        WHERE starts_on BETWEEN $1::date AND $2::date`, [range.start, range.end]);
    const byCategory = await this.tenant.query(council,
      `SELECT category_code AS "categoryCode", count(*)::int AS n, COALESCE(sum(amount),0) AS amount
         FROM property.animal_registration
        WHERE starts_on BETWEEN $1::date AND $2::date
        GROUP BY category_code ORDER BY n DESC`, [range.start, range.end]);
    const [declarations] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE declaration_type='dangerous')::int AS "dangerous",
              count(*) FILTER (WHERE declaration_type='menacing')::int AS "menacing",
              count(*) FILTER (WHERE declaration_type='restricted')::int AS "restricted",
              count(*) FILTER (WHERE revoked_at BETWEEN $1::date AND $2::date)::int AS "revoked"
         FROM property.dangerous_dog
        WHERE declared_date BETWEEN $1::date AND $2::date AND stage IN ('declared','revoked')`,
      [range.start, range.end]);
    const [incidents] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE kind='attack_person')::int AS "attacksOnPeople",
              count(*) FILTER (WHERE kind='attack_animal')::int AS "attacksOnAnimals",
              count(*) FILTER (WHERE kind IN ('nuisance_barking','nuisance_roaming'))::int AS "nuisance",
              count(*) FILTER (WHERE kind IN ('attack_person','attack_animal') AND olg_reported_at IS NOT NULL)::int AS "reportedToOlg"
         FROM property.animal_incident
        WHERE happened_at::date BETWEEN $1::date AND $2::date`, [range.start, range.end]);
    const byOutcome = await this.tenant.query(council,
      `SELECT COALESCE(outcome, 'still_held') AS outcome, species, count(*)::int AS n
         FROM property.animal_impound
        WHERE seized_at::date BETWEEN $1::date AND $2::date
        GROUP BY 1, 2 ORDER BY 1, 2`, [range.start, range.end]);
    const [pound] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS seized,
              count(*) FILTER (WHERE outcome='reclaimed')::int AS reclaimed,
              count(*) FILTER (WHERE outcome='rehomed')::int AS rehomed,
              count(*) FILTER (WHERE outcome='euthanased')::int AS euthanased,
              count(*) FILTER (WHERE outcome='transferred')::int AS transferred,
              count(*) FILTER (WHERE outcome IS NULL)::int AS "stillHeld"
         FROM property.animal_impound
        WHERE seized_at::date BETWEEN $1::date AND $2::date`, [range.start, range.end]);
    return {
      period: { start: range.start, end: range.end, label: range.label },
      registrations, byCategory, declarations, incidents, pound, byOutcome,
      /* Said in the response and not only on the screen, because a figure
         handed to somebody with no caveat attached is a figure that ends up in
         a lodgement nobody checked. */
      lodgement: 'Prepared, not lodged. iConciergeCRM does not transmit anything to the Office of Local Government: '
        + 'these are the figures to enter where the OLG asks for them.',
    };
  }

  // ===========================================================================
  private async event(c: any, animalId: string, kind: string, detail: string | null,
                      userId: string | null, officerName: string | null) {
    await c.query(
      `INSERT INTO property.animal_event (animal_id, kind, detail, officer_id, officer_name)
       VALUES ($1,$2,$3,$4,$5)`, [animalId, kind, detail, userId, officerName]);
  }
}

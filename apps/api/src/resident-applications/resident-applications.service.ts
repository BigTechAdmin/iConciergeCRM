import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CompanionAnimalsService } from '../animals/companion.service';
import { PoolsService } from '../poolfire/pools.service';
import { FireSafetyService } from '../poolfire/firesafety.service';
import { HealthPremisesService } from '../health/health-premises.service';

/* =============================================================================
 * APPLYING FROM THE RESIDENT APP (16 November 2026).
 *
 * Gloria: Animals, My pool, My premises and Fire safety "should allow a
 * customer to create applications/make registrations through the app if it's
 * visible to the customer". Each screen showed only what was already on the
 * resident's account, and nothing when that was empty.
 *
 * THE RULES THIS HOLDS TO
 *   - Nothing a resident types goes straight onto a council register. The
 *     application waits until an officer, in the module that owns it, checks
 *     it and approves it. Approving creates the record through that module's
 *     own service (so its numbering, due dates and history are the module's),
 *     linked to the resident so it then shows on their screen.
 *   - A resident sees and changes only their own applications. Every portal
 *     read and write takes the customer from the session.
 *   - A property is only one the council's own records link to the resident
 *     (a current property_role). Otherwise the resident types the address,
 *     and the officer matches it. A self-declared link is never the council's
 *     record.
 *   - Declining needs a reason, because the resident is shown it.
 *   - Each kind belongs to one module, and is offered only where the council
 *     has switched that module on for residents.
 * ===========================================================================*/

export const APP_KINDS = ['animal', 'pool', 'pool_inspection', 'premises', 'fire_building'] as const;
export type AppKind = typeof APP_KINDS[number];
/** The resident module switch each kind sits behind, and its name. */
export const KIND_MODULE: Record<AppKind, { key: string; label: string }> = {
  animal: { key: 'animals', label: 'Animals' },
  pool: { key: 'pools', label: 'Swimming pools' },
  pool_inspection: { key: 'pools', label: 'Swimming pools' },
  premises: { key: 'health', label: 'My premises' },
  fire_building: { key: 'fire_safety', label: 'Fire safety' },
};
/** The staff queues: each lists the kinds its module approves. */
export const QUEUE_KINDS: Record<string, AppKind[]> = {
  animals: ['animal'],
  pools: ['pool', 'pool_inspection'],
  premises: ['premises'],
  fire: ['fire_building'],
};
export const KIND_LABEL: Record<AppKind, string> = {
  animal: 'Register an animal',
  pool: 'Add a pool to the register',
  pool_inspection: 'Book a pool barrier inspection',
  premises: 'Register a food or health business',
  fire_building: 'Add a building for fire safety statements',
};

const SPECIES = ['dog', 'cat', 'other'];
const SEXES = ['male', 'female', 'unknown'];
const POOL_KINDS = ['in_ground', 'above_ground', 'indoor', 'spa_pool', 'swim_spa', 'portable', 'other'];
const PREMISES_KINDS = ['food_retail', 'food_temporary', 'mobile_food', 'food_home', 'skin_penetration', 'hairdresser_beauty', 'public_pool',
  'cooling_tower', 'mortuary', 'caravan_park', 'boarding_house', 'other'];
const SCHEDULE_SOURCES = ['development_consent', 'cdc', 'construction_certificate', 'fire_safety_order', 'undertaking', 'legacy'];

const trim = (v: any, max = 200): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const isYmd = (v: any) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asYmd = (v: any): string | null => (v == null ? null : v instanceof Date ? ymd(v) : String(v).slice(0, 10));

@Injectable()
export class ResidentApplicationsService {
  constructor(
    private readonly tenant: TenantService,
    private readonly animals: CompanionAnimalsService,
    private readonly pools: PoolsService,
    private readonly fire: FireSafetyService,
    private readonly premises: HealthPremisesService,
  ) {}

  /** What the resident may choose from when applying: only properties the
   *  council's own records link them to, and only their own pools. */
  async residentOptions(council: string, customerId: string) {
    const properties = await this.tenant.query<any>(council,
      `SELECT DISTINCT p.id, p.formatted_address AS address
         FROM property.property_role r JOIN property.property p ON p.id = r.property_id
        WHERE r.customer_id = $1 AND r.is_current ORDER BY 2 LIMIT 50`, [customerId]);
    const pools = await this.tenant.query<any>(council,
      `SELECT pl.id, pl.pool_number AS "poolNumber", COALESCE(prop.formatted_address, pl.address_text) AS address
         FROM property.pool pl LEFT JOIN property.property prop ON prop.id = pl.property_id
        WHERE pl.customer_id = $1 AND pl.status = 'active' ORDER BY pl.pool_number`, [customerId]);
    return { properties, pools, kinds: APP_KINDS.map((k) => ({ kind: k, label: KIND_LABEL[k] })),
      choices: { species: SPECIES, sex: SEXES, poolKinds: POOL_KINDS, premisesKinds: PREMISES_KINDS } };
  }

  /** The resident's checked details for one kind. Anything not asked for is
   *  dropped, so the record is never fed fields nobody looked at. */
  private static cleanDetails(kind: AppKind, d: any) {
    const yes = (v: any) => (v === true || v === 'true' || v === 'Yes' ? true : v === false || v === 'false' || v === 'No' ? false : null);
    if (kind === 'animal') {
      const species = SPECIES.includes(d?.species) ? d.species : null;
      if (!species) throw new BadRequestException('Choose whether it is a dog, a cat or another animal.');
      const name = trim(d?.name, 80), microchip = trim(d?.microchip, 20)?.replace(/\s+/g, '') || null;
      if (!name && !microchip) throw new BadRequestException('Give the animal’s name or its microchip number, so the council can find it again.');
      if (microchip && !/^\d{9,15}$/.test(microchip)) throw new BadRequestException('A microchip number is 15 digits (older chips have 9 or 10). Check it against the chip certificate.');
      const sex = d?.sex ? (SEXES.includes(d.sex) ? d.sex : null) : null;
      if (d?.sex && !sex) throw new BadRequestException('Choose male, female or unknown.');
      const dob = d?.dateOfBirth ? (isYmd(d.dateOfBirth) ? d.dateOfBirth : null) : null;
      if (d?.dateOfBirth && !dob) throw new BadRequestException('Give the date of birth as a date.');
      if (dob && dob > ymd(new Date())) throw new BadRequestException('The date of birth cannot be in the future.');
      return { species, name, microchip, breed: trim(d?.breed, 80), colour: trim(d?.colour, 80), sex, desexed: yes(d?.desexed), dateOfBirth: dob };
    }
    if (kind === 'pool') {
      const poolKind = POOL_KINDS.includes(d?.poolKind) ? d.poolKind : null;
      if (!poolKind) throw new BadRequestException('Choose the kind of pool.');
      return { poolKind, stateRegisterRef: trim(d?.stateRegisterRef, 40), barrierDetail: trim(d?.barrierDetail, 500), wantInspection: yes(d?.wantInspection) === true };
    }
    if (kind === 'pool_inspection') {
      const preferred = d?.preferredFrom ? (isYmd(d.preferredFrom) ? d.preferredFrom : null) : null;
      if (d?.preferredFrom && !preferred) throw new BadRequestException('Give the earliest date that suits as a date.');
      return { preferredFrom: preferred, reason: trim(d?.reason, 80), access: trim(d?.access, 500) };
    }
    if (kind === 'premises') {
      const tradingName = trim(d?.tradingName, 120);
      if (!tradingName) throw new BadRequestException('Give the business its trading name, the name on the door.');
      const premisesKind = PREMISES_KINDS.includes(d?.premisesKind) ? d.premisesKind : null;
      if (!premisesKind) throw new BadRequestException('Choose what kind of business it is.');
      const abn = trim(d?.abn, 20)?.replace(/\s+/g, '') || null;
      if (abn && !/^\d{11}$/.test(abn)) throw new BadRequestException('An ABN is 11 digits.');
      const openedOn = d?.openedOn ? (isYmd(d.openedOn) ? d.openedOn : null) : null;
      if (d?.openedOn && !openedOn) throw new BadRequestException('Give the opening date as a date.');
      return { tradingName, premisesKind, abn, proprietorName: trim(d?.proprietorName, 120), openedOn, activities: trim(d?.activities, 500) };
    }
    const name = trim(d?.name, 120);
    if (!name) throw new BadRequestException('Give the building a name (for example the strata plan or the business in it).');
    const scheduleDated = d?.scheduleDated ? (isYmd(d.scheduleDated) ? d.scheduleDated : null) : null;
    if (d?.scheduleDated && !scheduleDated) throw new BadRequestException('Give the date of the fire safety schedule as a date.');
    return { name, buildingClass: trim(d?.buildingClass, 20), scheduleReference: trim(d?.scheduleReference, 60), scheduleDated,
      managingAgent: trim(d?.managingAgent, 120), agentEmail: trim(d?.agentEmail, 160) };
  }

  // ---- the resident's side ----------------------------------------------------
  async residentSubmit(council: string, customerId: string, body: any) {
    const kind = APP_KINDS.includes(body?.kind) ? (body.kind as AppKind) : null;
    if (!kind) throw new BadRequestException('Choose what you are applying for.');
    const details = ResidentApplicationsService.cleanDetails(kind, body?.details || {});
    let propertyId: string | null = null, addressText: string | null = null, poolId: string | null = null;
    if (kind === 'pool_inspection') {
      const pool = (await this.tenant.query<any>(council, `SELECT id FROM property.pool WHERE id = $1 AND customer_id = $2 AND status = 'active'`, [body?.poolId || null, customerId]).catch(() => []))[0];
      if (!pool) throw new NotFoundException('That pool is not one listed on your account.');
      const open = (await this.tenant.query<any>(council, `SELECT reference FROM property.resident_application WHERE kind = 'pool_inspection' AND pool_id = $1 AND status = 'submitted'`, [pool.id]))[0];
      if (open) throw new BadRequestException(`You have already asked for an inspection of this pool (${open.reference}). The council will be in touch about a time.`);
      poolId = pool.id;
    } else if (body?.propertyId) {
      // Only a property the council's own records link to this resident.
      const own = (await this.tenant.query<any>(council, `SELECT 1 FROM property.property_role WHERE customer_id = $1 AND property_id = $2 AND is_current LIMIT 1`, [customerId, body.propertyId]).catch(() => []))[0];
      if (!own) throw new ForbiddenException('That property is not one the council’s records link to you. Type the address instead.');
      propertyId = body.propertyId;
    } else {
      addressText = trim(body?.addressText, 200);
      if (!addressText) throw new BadRequestException('Choose your property, or type the address.');
    }
    return this.tenant.withUser(council, null, async (c) => {
      const reference = (await c.query(`SELECT meta.next_sequence_value('RESAPP_NUMBER') AS v`)).rows[0].v;
      const r = await c.query(
        `INSERT INTO property.resident_application (reference, kind, customer_id, property_id, address_text, pool_id, details)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING id, reference, status`,
        [reference, kind, customerId, propertyId, addressText, poolId, JSON.stringify(details)]);
      return { ...r.rows[0], kind, label: KIND_LABEL[kind] };
    });
  }

  async residentMine(council: string, customerId: string, kinds?: AppKind[]) {
    const rows = await this.tenant.query<any>(council,
      `SELECT a.id, a.reference, a.kind, a.status, a.details, a.decision_note AS "decisionNote", a.booked_for AS "bookedFor",
              a.created_record_ref AS "createdRecordRef", a.created_at AS "createdAt", a.decided_at AS "decidedAt",
              COALESCE(p.formatted_address, a.address_text, pp.formatted_address, pl.address_text) AS address
         FROM property.resident_application a
         LEFT JOIN property.property p ON p.id = a.property_id
         LEFT JOIN property.pool pl ON pl.id = a.pool_id
         LEFT JOIN property.property pp ON pp.id = pl.property_id
        WHERE a.customer_id = $1 AND ($2::text[] IS NULL OR a.kind = ANY($2::text[]))
        ORDER BY a.created_at DESC LIMIT 100`, [customerId, kinds && kinds.length ? kinds : null]);
    return rows.map((r) => ({ ...r, label: KIND_LABEL[r.kind as AppKind], bookedFor: asYmd(r.bookedFor) }));
  }

  async residentWithdraw(council: string, customerId: string, id: string) {
    return this.tenant.withUser(council, null, async (c) => {
      const r = await c.query(
        `UPDATE property.resident_application SET status = 'withdrawn', updated_at = now()
          WHERE id = $1 AND customer_id = $2 AND status = 'submitted' RETURNING id, reference, status`, [id, customerId]);
      if (!r.rowCount) throw new BadRequestException('Only an application of yours that the council has not decided yet can be withdrawn.');
      return r.rows[0];
    });
  }

  // ---- the officer's side -----------------------------------------------------
  private static listCols = `a.id, a.reference, a.kind, a.status, a.details, a.decision_note AS "decisionNote", a.booked_for AS "bookedFor",
    a.created_record_id AS "createdRecordId", a.created_record_ref AS "createdRecordRef", a.created_at AS "createdAt", a.decided_at AS "decidedAt",
    a.customer_id AS "customerId", cu.full_name AS customer, cu.email, cu.mobile, a.property_id AS "propertyId", a.pool_id AS "poolId",
    pl.pool_number AS "poolNumber",
    COALESCE(p.formatted_address, a.address_text, pp.formatted_address, pl.address_text) AS address, (a.property_id IS NOT NULL) AS "councilProperty"`;
  private static listFrom = `FROM property.resident_application a
    JOIN property.customer cu ON cu.id = a.customer_id
    LEFT JOIN property.property p ON p.id = a.property_id
    LEFT JOIN property.pool pl ON pl.id = a.pool_id
    LEFT JOIN property.property pp ON pp.id = pl.property_id`;
  private static shape(r: any) { return { ...r, label: KIND_LABEL[r.kind as AppKind], bookedFor: asYmd(r.bookedFor) }; }

  async list(council: string, queue: string, status?: string) {
    const kinds = QUEUE_KINDS[queue];
    if (!kinds) throw new BadRequestException('That is not a queue of applications.');
    const st = status && ['submitted', 'approved', 'declined', 'withdrawn'].includes(status) ? status : null;
    const rows = await this.tenant.query<any>(council,
      `SELECT ${ResidentApplicationsService.listCols} ${ResidentApplicationsService.listFrom}
        WHERE a.kind = ANY($1::text[]) AND ($2::text IS NULL OR a.status = $2::text)
        ORDER BY (a.status = 'submitted') DESC, a.created_at DESC LIMIT 300`, [kinds, st]);
    return rows.map(ResidentApplicationsService.shape);
  }

  async get(council: string, queue: string, id: string) {
    const kinds = QUEUE_KINDS[queue];
    if (!kinds) throw new BadRequestException('That is not a queue of applications.');
    const r = (await this.tenant.query<any>(council,
      `SELECT ${ResidentApplicationsService.listCols} ${ResidentApplicationsService.listFrom} WHERE a.id = $1 AND a.kind = ANY($2::text[])`, [id, kinds]))[0];
    if (!r) throw new NotFoundException('That application is not in this queue.');
    return ResidentApplicationsService.shape(r);
  }

  async counts(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT kind, count(*)::int AS n FROM property.resident_application WHERE status = 'submitted' GROUP BY kind`);
    const by: Record<string, number> = {}; for (const r of rows) by[r.kind] = r.n;
    return Object.fromEntries(Object.entries(QUEUE_KINDS).map(([q, ks]) => [q, ks.reduce((n, k) => n + (by[k] || 0), 0)]));
  }

  /** Decline, with the reason the resident is shown. */
  async decline(council: string, queue: string, user: string | null, id: string, body: any) {
    const app = await this.get(council, queue, id);
    if (app.status !== 'submitted') throw new BadRequestException('This application has already been decided or withdrawn.');
    const note = trim(body?.reason, 1000);
    if (!note) throw new BadRequestException('Say why it is declined. The resident is shown this in the app.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.resident_application SET status='declined', decision_note=$2, decided_by=$3, decided_at=now(), updated_at=now() WHERE id=$1 AND status='submitted'`,
      [id, note, user]));
    return this.get(council, queue, id);
  }

  /** Approve: the officer's checked details (anything they corrected wins over
   *  what the resident typed) are created through the owning module. The
   *  application is marked approved only once that record exists. */
  async approve(council: string, queue: string, user: string | null, officerName: string | null, id: string, body: any) {
    const app = await this.get(council, queue, id);
    if (app.status !== 'submitted') throw new BadRequestException('This application has already been decided or withdrawn.');
    const kind = app.kind as AppKind;
    // The officer's corrections are checked by the same rules as the resident's.
    const d: any = ResidentApplicationsService.cleanDetails(kind, { ...(app.details || {}), ...ResidentApplicationsService.officerEdits(body?.details) });
    const place = { propertyId: body?.propertyId || app.propertyId || null, addressText: body?.propertyId || app.propertyId ? null : app.address, customerId: app.customerId };
    let created: { id: string; ref: string } | null = null;
    let bookedFor: string | null = null;
    if (kind === 'animal') {
      const r: any = await this.animals.save(council, user, officerName, {
        species: d.species, name: d.name, microchipNumber: d.microchip, breed: d.breed, colour: d.colour, sex: d.sex,
        isDesexed: d.desexed, dateOfBirth: d.dateOfBirth, customerId: place.customerId, propertyId: place.propertyId,
      });
      created = { id: r.id, ref: r.animalNumber };
    } else if (kind === 'pool') {
      const r: any = await this.pools.create(council, user, officerName, {
        poolKind: d.poolKind, stateRegisterRef: d.stateRegisterRef, barrierDetail: d.barrierDetail, poolClassId: body?.poolClassId || null,
        propertyId: place.propertyId, addressText: place.addressText, customerId: place.customerId, ownerName: app.customer,
        notes: `Added from the resident app, application ${app.reference}.`,
      });
      created = { id: r.id, ref: r.poolNumber };
    } else if (kind === 'premises') {
      const r: any = await this.premises.create(council, user, officerName, {
        tradingName: d.tradingName, premisesKind: d.premisesKind, abn: d.abn, proprietorName: d.proprietorName || app.customer,
        openedOn: d.openedOn, riskClassId: body?.riskClassId || null, propertyId: place.propertyId, addressText: place.addressText,
        customerId: place.customerId, notes: `Registered from the resident app, application ${app.reference}.${d.activities ? ` What the business does: ${d.activities}` : ''}`,
      });
      created = { id: r.id, ref: r.premisesNumber };
    } else if (kind === 'fire_building') {
      const source = SCHEDULE_SOURCES.includes(body?.scheduleSource) ? body.scheduleSource : null;
      if (!source) throw new BadRequestException('Choose where the fire safety schedule comes from (the consent, certificate or order behind it).');
      const r: any = await this.fire.create(council, user, officerName, {
        name: d.name, buildingClass: d.buildingClass, scheduleReference: d.scheduleReference, scheduleDated: d.scheduleDated,
        managingAgent: d.managingAgent, agentEmail: d.agentEmail, scheduleSource: source, propertyId: place.propertyId,
        addressText: place.addressText, customerId: place.customerId, ownerName: app.customer,
        notes: `Added from the resident app, application ${app.reference}.`,
      });
      created = { id: r.id, ref: r.buildingNumber };
    } else {
      // An inspection is booked for a day, and noted on the pool's own file.
      bookedFor = isYmd(body?.bookedFor) ? body.bookedFor : null;
      if (!bookedFor) throw new BadRequestException('Choose the day the inspection is booked for. The resident is shown it.');
      if (bookedFor < ymd(new Date())) throw new BadRequestException('Book the inspection for today or a later day.');
      created = { id: app.poolId, ref: app.poolNumber };
    }
    await this.tenant.withUser(council, user, async (c) => {
      if (kind === 'pool_inspection') {
        await c.query(`INSERT INTO property.pool_event (pool_id, kind, detail, officer_id, officer_name) VALUES ($1,'inspection_requested',$2,$3,$4)`,
          [app.poolId, `The owner asked for a barrier inspection in the resident app (${app.reference}). Booked for ${bookedFor}.`, user, officerName]);
      }
      await c.query(
        `UPDATE property.resident_application SET status='approved', decided_by=$2, decided_at=now(), created_record_id=$3, created_record_ref=$4,
                booked_for=$5, decision_note=$6, details=$7::jsonb, updated_at=now() WHERE id=$1 AND status='submitted'`,
        [id, user, created?.id || null, created?.ref || null, bookedFor, trim(body?.note, 1000), JSON.stringify(d)]);
    });
    // A pool asked to be inspected straight away gets its inspection request too.
    if (kind === 'pool' && d.wantInspection && created) {
      await this.tenant.withUser(council, null, async (c) => {
        const reference = (await c.query(`SELECT meta.next_sequence_value('RESAPP_NUMBER') AS v`)).rows[0].v;
        await c.query(`INSERT INTO property.resident_application (reference, kind, customer_id, pool_id, details) VALUES ($1,'pool_inspection',$2,$3,$4::jsonb)`,
          [reference, app.customerId, created!.id, JSON.stringify({ reason: 'Asked for when the pool was added', preferredFrom: null, access: null })]);
      });
    }
    return this.get(council, queue, id);
  }

  /** The fields an officer may correct before approving. */
  private static officerEdits(d: any) {
    if (!d || typeof d !== 'object') return {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(d)) if (typeof v === 'string' || typeof v === 'boolean' || v === null) out[k.slice(0, 40)] = typeof v === 'string' ? v.slice(0, 500) : v;
    return out;
  }
}

import { Injectable, BadRequestException, ConflictException, ForbiddenException, NotFoundException, Logger } from '@nestjs/common';
import { randomInt, createHash, timingSafeEqual } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { PermitsService } from '../permits/permits.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ParkingService, plateKey } from './parking.service';
import { AttachmentsService } from '../attachments/attachments.service';

/* =============================================================================
 * ParkingPermitService — the permit itself: proving the address, assessing the
 * entitlement, issuing, the visitor day pass, and the ranger's plate check.
 *
 * The configuration (areas, types, entitlement overrides, fee tiers) is in
 * ParkingService beside this. The split is between what a council SETS UP once
 * and what happens to a resident and an officer every day, because those two
 * are read by different people for different reasons.
 * ===========================================================================*/

/** What an eligibility assessment answers. Every refusal carries a sentence the
 *  resident is shown, because "not eligible" is a door and this module's whole
 *  argument is that a council knows enough to give a reason. */
export interface Eligibility {
  eligible: boolean;
  /** Set when the council's configuration cannot place the property. */
  needsAreaChoice: boolean;
  areaId: string | null;
  areaName: string | null;
  areaCandidates: any[];
  /** Which of the household's permits this would be, and therefore its price. */
  householdSeq: number;
  held: number;
  maxPerHousehold: number | null;
  offstreetRule: 'ignore' | 'disclose' | 'refuse' | 'reduce';
  /** On a `reduce` scheme: the maximum AFTER the declared off-street spaces
   *  have been taken off it, and how many were taken off. On the other three
   *  rules the allowance is the maximum and the reduction is nil, so a screen
   *  can read both without first asking which rule is in force. */
  allowance: number | null;
  offstreetReduction: number;
  minLeaseMonths: number | null;
  fee: { amount: number; label: string | null; tier: number | null };
  /** How the address would be proved, worked out BEFORE anything is uploaded. */
  verification: {
    method: 'rates_record' | 'register_occupier' | 'document' | 'posted_code' | 'identity_check';
    basis: string;
    documentsRequired: number;
    postedCodeRequired: boolean;
    /** Set only on the identity tier: which check the council relied on, so a
     *  verification points at the evidence rather than at a description of it. */
    identityCheckId?: string;
  } | null;
  reasons: string[];
  notices: string[];
}

/* The statuses a permit counts against a household's entitlement. A lodged
   application counts, deliberately: a resident who can lodge four applications
   and have them all assessed has defeated a maximum of two, and the officer
   assessing the fourth would be the first to find out. A refused or cancelled
   one does not count, and nor does an expired one. */
const COUNTS_AGAINST_ENTITLEMENT = ['lodged', 'under_review', 'approved', 'issued', 'active'];

/* The statuses that make a permit enforceable at the kerb. Narrower than the
   list above on purpose: an application that has been lodged and not yet
   assessed is NOT a permit, and a ranger told it was would be wrong. */
const ENFORCEABLE = ['active', 'issued'];

@Injectable()
export class ParkingPermitService {
  private readonly log = new Logger(ParkingPermitService.name);

  constructor(
    private readonly tenant: TenantService,
    private readonly permits: PermitsService,
    private readonly parking: ParkingService,
    private readonly notifications: NotificationsService,
    /* The one uploader. A residency document is a document, and a second,
       narrower one written in here would be a second allow-list of file types,
       a second checksum rule and a second answer to whether a record is
       captured for retention. */
    private readonly attachments: AttachmentsService,
  ) {}

  // ===========================================================================
  // 1. PROVING THE APPLICANT LIVES THERE
  // ===========================================================================

  /**
   * WHAT THE COUNCIL ALREADY KNOWS, asked before anything is uploaded.
   *
   * =========================================================================
   * THIS IS THE METHOD THE WHOLE MODULE IS BUILT AROUND
   * =========================================================================
   * Every standalone parking permit product begins by asking the applicant to
   * prove they live somewhere, because it has no way of knowing. A council has
   * the rates record, the ownership register and its occupier links, and in the
   * commonest case by far — an owner-occupier applying for a permit outside
   * their own house — the answer is already in the database.
   *
   * So this asks the register first, and only falls through to documents when
   * the register cannot answer. A council's own page describes doing exactly
   * this by hand: we will verify your rates information, so there is no need to
   * attach it.
   * The difference here is that it happens in a second, at the moment the
   * resident is filling the form, so they are never asked for a document the
   * council did not need.
   *
   * ---- THE ORDER IS BY STRENGTH OF EVIDENCE, NOT CONVENIENCE --------------
   *   1. The rates record names them as owner or ratepayer, currently. The
   *      strongest, because a council's rates record is maintained against the
   *      Land Registry and is the thing it sues on.
   *   2. The register holds them at the property as a tenant or occupier.
   *      Weaker, because occupier data is patchier, but still the COUNCIL'S
   *      record rather than the applicant's assertion.
   *   3. Documents, checked by an officer. The weakest, and the only one every
   *      other product has.
   *
   * A council can switch the first two off per type (`accept_rates_record`),
   * and some will for a carer permit where a health provider's letter is the
   * real evidence anyway.
   */
  async proveAddress(council: string, customerId: string, propertyId: string, permitTypeId: string): Promise<{
    method: 'rates_record' | 'register_occupier' | 'document' | 'posted_code' | 'identity_check';
    basis: string; documentsRequired: number; postedCodeRequired: boolean;
    /** Set only on the identity tier: which check the council relied on, so
     *  the verification row can point at the evidence rather than at a
     *  sentence describing it. */
    identityCheckId?: string;
  }> {
    const cfg = (await this.tenant.query<any>(council,
      `SELECT accept_rates_record AS "acceptRatesRecord", documents_required AS "documentsRequired",
              require_posted_code AS "requirePostedCode"
         FROM property.parking_type WHERE permit_type_id = $1`, [permitTypeId]))[0];
    const docsRequired = Math.max(0, Number(cfg?.documentsRequired ?? 1));
    const postedRequired = cfg?.requirePostedCode === true;

    if (cfg?.acceptRatesRecord !== false) {
      /* ---- ONE QUERY FOR BOTH REGISTER TIERS -----------------------------
       * They are the same join answered twice, and an officer-facing screen
       * should not pay two round trips to find out that neither matched.
       *
       * ---- AND THE ROLES ARE NAMED, NOT "ANY CURRENT LINK" --------------
       * This is the correctness of the whole method and it is easy to get
       * wrong. A property_role links a CUSTOMER to a PROPERTY, and several of
       * the roles it can hold are not a statement that the person lives there:
       *
       *   owner, ratepayer   the rates record. They live there or they let it,
       *                      and either way the council's strongest record
       *                      names them against the address.
       *   tenant, occupier,  the occupier link. A statement that they are AT
       *   resident           the property.
       *   agent              A MANAGING AGENT. Linked to the property, often to
       *                      dozens of them, and living at none of them. An
       *                      earlier version of this accepted any current role
       *                      and would have issued a resident parking permit to
       *                      a real estate agency for every property on its
       *                      books, each one proved from the council's own
       *                      register. That is the single worst failure
       *                      available in this module and it is why the roles
       *                      are listed rather than assumed.
       *   other              undefined by definition, so it proves nothing.
       *
       * An applicant whose only link is one of the last two falls through to
       * documents, which is the right answer: the council has a relationship
       * with them and no record that they live there. */
      const link = (await this.tenant.query<any>(council,
        `SELECT pr.role, pp.formatted_address AS address,
                (pr.role IN ('owner','ratepayer')) AS "isRates"
           FROM property.property_role pr
           JOIN property.property pp ON pp.id = pr.property_id
          WHERE pr.customer_id = $1 AND pr.property_id = $2 AND pr.is_current
            AND pr.role IN ('owner','ratepayer','tenant','occupier','resident')
          ORDER BY (pr.role IN ('owner','ratepayer')) DESC
          LIMIT 1`, [customerId, propertyId]))[0];
      if (link?.isRates) {
        return {
          method: 'rates_record',
          basis: `The council's own rates record names this applicant as the ${link.role} of ${link.address}, currently. No document was asked for because the council already holds the answer.`,
          documentsRequired: 0, postedCodeRequired: postedRequired,
        };
      }
      if (link) {
        return {
          method: 'register_occupier',
          basis: `The council's own property register holds this applicant at ${link.address} as ${link.role}, currently. Weaker than the rates record, because occupier data is less completely maintained, but it is the council's record rather than the applicant's assertion.`,
          documentsRequired: 0, postedCodeRequired: postedRequired,
        };
      }
    }
    /* ---- TIER 2b: AN IDENTITY CHECK THAT ALSO SETTLED THE ADDRESS -------
       The tenant case, and the reason this tier exists at all. A tenant is
       not in the rates record, so under the four tiers above they always fell
       to documents and an officer. If the council's identity provider checked
       the ADDRESS against a register that holds where somebody lives — in
       practice the electoral roll, where enrolment is compulsory — and that
       check matched THIS property, then the council has a government register
       placing this person here. That is stronger than the utility bill an
       officer would otherwise read, and it is already done.

       Checked AFTER the council's own records, deliberately: a council that
       holds the answer itself should never spend a paid check to find it out.
       And it is only ever read, never run, from here: `assess` must not cost
       a council money every time somebody opens the form. */
    const idCheck = (await this.tenant.query<any>(council,
      `SELECT ic.id, ic.checked_at AS "checkedAt", ic.reference, cfg.address_proves_residency AS "proves"
         FROM property.parking_identity_check ic
        CROSS JOIN property.parking_identity_config cfg
        WHERE ic.customer_id = $1
          AND ic.status = 'verified'
          AND ic.address_matched IS TRUE
          AND ic.matched_property_id = $2
          AND (ic.expires_at IS NULL OR ic.expires_at > now())
          AND cfg.address_proves_residency
        ORDER BY ic.checked_at DESC LIMIT 1`, [customerId, propertyId]))[0];
    if (idCheck?.proves) {
      return {
        method: 'identity_check',
        basis: `An identity check confirmed this applicant's enrolled address as this property on ${this.longDate(idCheck.checkedAt)}`
          + `${idCheck.reference ? `, under the provider's reference ${idCheck.reference}` : ''}. `
          + 'The electoral roll holds where a person lives and enrolment is compulsory, so this is a government register placing the applicant at the address rather than a document they supplied.',
        documentsRequired: 0, postedCodeRequired: postedRequired,
        identityCheckId: idCheck.id,
      };
    }

    return {
      method: postedRequired ? 'posted_code' : 'document',
      basis: postedRequired
        ? 'The council\'s own records do not place this applicant at the property, so a code posted to the address is required.'
        : 'The council\'s own records do not place this applicant at the property, so documents are required and an officer will check them.',
      documentsRequired: Math.max(docsRequired, 1), postedCodeRequired: postedRequired,
    };
  }

  /**
   * ASSESS THE WHOLE APPLICATION BEFORE IT IS LODGED.
   *
   * Run from the resident's form as they fill it in, and again on the server at
   * lodgement, from this one method — so the screen that says "you are eligible
   * for one permit and it will be $81" and the server that accepts the
   * application cannot disagree. The alternative, which is what a form with its
   * own copy of the rules does, is a resident who is told yes and then refused.
   *
   * Every refusal is a SENTENCE, not a flag. A council that holds the rates
   * record, the parking area and the household's existing permits can say "your
   * household already holds the two permits this area allows, issued in March
   * and in August" instead of "not eligible", and the difference is a phone call
   * that does not happen.
   */
  async assess(council: string, dto: {
    customerId: string; propertyId: string; permitTypeId: string;
    areaId?: string | null; offstreetSpaces?: number | null; leaseEndDate?: string | null;
    concession?: boolean; plate?: string | null; plateState?: string | null;
  }): Promise<Eligibility> {
    const type = (await this.tenant.query<any>(council,
      `SELECT pt.*, t.name AS "typeName", t.is_active AS "isActive"
         FROM property.parking_type pt
         JOIN property.permit_type t ON t.id = pt.permit_type_id
        WHERE pt.permit_type_id = $1`, [dto.permitTypeId]))[0];
    if (!type) throw new NotFoundException('That is not a parking permit type.');

    const reasons: string[] = [];
    const notices: string[] = [];
    if (type.isActive === false) reasons.push(`${type.typeName} is not currently being issued by the council.`);

    // ---- WHICH AREA ------------------------------------------------------
    const areas = await this.parking.areasForProperty(council, dto.propertyId);
    let areaId: string | null = null;
    let areaName: string | null = null;
    let needsAreaChoice = false;
    if (dto.areaId) {
      /* AN AREA SUPPLIED BY THE CALLER MUST BE ONE THE PROPERTY IS ACTUALLY IN.
         Otherwise the ambiguity this module is careful to report becomes a
         free choice, and a resident picking the zone with the easiest parking
         would be the obvious consequence. */
      const ok = areas.candidates.find((x) => x.areaId === dto.areaId);
      if (!ok) {
        reasons.push('That parking area is not one this property is in, so a permit for it cannot be issued here.');
      } else { areaId = ok.areaId; areaName = ok.name; }
    } else if (areas.resolved) {
      areaId = areas.resolved.areaId; areaName = areas.resolved.name;
    } else if (areas.candidates.length) {
      needsAreaChoice = true;
      notices.push(areas.reason || 'The parking area has to be chosen for this property.');
    } else {
      reasons.push(areas.reason || 'This property is not in a resident parking area.');
    }

    // ---- THE ENTITLEMENT, type defaults overridden by the area -----------
    const override = areaId ? (await this.tenant.query<any>(council,
      `SELECT max_per_household AS "maxPerHousehold", offstreet_rule AS "offstreetRule",
              min_lease_months AS "minLeaseMonths", reason
         FROM property.parking_entitlement
        WHERE permit_type_id = $1 AND area_id = $2 AND is_active`, [dto.permitTypeId, areaId]))[0] : null;
    const maxPerHousehold = override?.maxPerHousehold ?? type.max_per_household ?? null;
    const offstreetRule = (override?.offstreetRule ?? type.offstreet_rule ?? 'ignore') as 'ignore' | 'disclose' | 'refuse' | 'reduce';
    const minLeaseMonths = override?.minLeaseMonths ?? type.min_lease_months ?? null;

    // ---- HOW MANY THE HOUSEHOLD ALREADY HOLDS ----------------------------
    /* Counted against the PROPERTY and not the person, because a parking
       entitlement belongs to a dwelling: two people at one address share one
       household's allowance, which is the rule in every scheme and is
       unenforceable if the count is per applicant. */
    const existing = await this.tenant.query<any>(council,
      `SELECT p.id, p.permit_number AS "permitNumber", p.status, p.issued_date AS "issuedDate",
              p.expiry_date AS "expiryDate"
         FROM property.parking_permit pp
         JOIN property.permit p ON p.id = pp.permit_id
        WHERE pp.property_id = $1 AND pp.permit_type_id = $2
          AND p.status = ANY($3::text[])
        ORDER BY p.issued_date NULLS LAST, p.lodged_date`,
      [dto.propertyId, dto.permitTypeId, COUNTS_AGAINST_ENTITLEMENT]);
    const held = existing.length;
    const householdSeq = held + 1;

    /* ---- ONE FEWER PERMIT FOR EACH OFF-STREET SPACE ---------------------
     *
     * The published words are usually some form of "your eligibility is reduced
     * by each off-street parking space at your property". It is the commonest shape of
     * this rule in NSW and the module could not express it: there was `refuse`,
     * which is "a garage means no permit", and nothing between that and
     * ignoring the garage entirely. Modelled as `refuse` the rule was wrong in
     * the direction that matters, refusing a household that was entitled to one.
     *
     * The reduction comes off the household's cap BEFORE the cap is tested, so
     * the sentence the resident is shown is the one the council would say: it
     * names the cap, the spaces declared, and what is left.
     */
    const spacesDeclared = dto.offstreetSpaces == null ? null : Math.max(0, Math.round(Number(dto.offstreetSpaces)));
    const reduceBy = offstreetRule === 'reduce' && spacesDeclared != null ? spacesDeclared : 0;
    const allowance = maxPerHousehold == null ? null : Math.max(0, maxPerHousehold - reduceBy);
    if (reduceBy > 0 && maxPerHousehold != null) {
      notices.push(
        `This area allows ${maxPerHousehold} ${type.typeName}${maxPerHousehold === 1 ? '' : 's'} a household, `
        + `reduced by one for each off-street space. With ${reduceBy} space${reduceBy === 1 ? '' : 's'} declared, `
        + `${allowance === 0 ? 'none is available at this address' : `${allowance} ${allowance === 1 ? 'is' : 'are'} available`}.`);
    }
    if (allowance === 0 && reduceBy > 0) {
      reasons.push(override?.reason
        || `This household's ${maxPerHousehold} ${type.typeName}${maxPerHousehold === 1 ? '' : 's'} `
          + `${maxPerHousehold === 1 ? 'is' : 'are'} reduced by one for each off-street parking space, and `
          + `${reduceBy} space${reduceBy === 1 ? '' : 's'} ${reduceBy === 1 ? 'has' : 'have'} been declared.`);
    } else if (allowance != null && held >= allowance && reduceBy > 0) {
      reasons.push(
        `This household already holds ${held} ${type.typeName}${held === 1 ? '' : 's'}, which is all that is `
        + `available at an address with ${reduceBy} off-street space${reduceBy === 1 ? '' : 's'}.`);
    }

    if (maxPerHousehold != null && reduceBy === 0 && held >= maxPerHousehold) {
      const when = existing
        .map((e) => (e.issuedDate ? this.longDate(e.issuedDate) : `lodged and not yet decided`))
        .join(' and ');
      reasons.push(
        `This household already holds ${held === maxPerHousehold ? 'the' : ''} ${held} ${type.typeName}${held === 1 ? '' : 's'} `
        + `${maxPerHousehold === 1 ? 'this area allows one of' : `that this area allows (${maxPerHousehold})`}`
        + `${when ? `, ${when}` : ''}. ${override?.reason ? override.reason : ''}`.trim());
    }

    // ---- OFF-STREET PARKING ----------------------------------------------
    const spaces = spacesDeclared;
    if (offstreetRule !== 'ignore' && spaces == null) {
      notices.push('Say how many off-street parking spaces the property has. The council needs the answer to assess this.');
    }
    if (offstreetRule === 'refuse' && spaces != null && spaces > 0) {
      reasons.push(override?.reason
        || `This permit is only issued where the property has no off-street parking, and ${spaces} space${spaces === 1 ? '' : 's'} ${spaces === 1 ? 'has' : 'have'} been declared.`);
    }
    if (offstreetRule === 'disclose' && spaces != null && spaces > 0) {
      notices.push(`The council has been told this property has ${spaces} off-street space${spaces === 1 ? '' : 's'}. That does not refuse the permit, and an officer will see it.`);
    }

    // ---- THE LEASE, for a tenant ----------------------------------------
    /* Only asked of somebody the rates record does not already name. An owner
       with a six-month lease is not a sentence that means anything, and asking
       a ratepayer when their lease runs out is the kind of question that makes a
       council look like it does not know who its own ratepayers are. */
    const proof = await this.proveAddress(council, dto.customerId, dto.propertyId, dto.permitTypeId);
    if (minLeaseMonths != null && proof.method !== 'rates_record') {
      if (!dto.leaseEndDate) {
        notices.push(`A tenant's lease has to have at least ${minLeaseMonths} month${minLeaseMonths === 1 ? '' : 's'} left to run, so the council needs the date it ends.`);
      } else {
        const end = new Date(`${String(dto.leaseEndDate).slice(0, 10)}T00:00:00Z`);
        const need = new Date(); need.setUTCMonth(need.getUTCMonth() + minLeaseMonths);
        if (Number.isNaN(end.getTime())) {
          reasons.push('That lease end date could not be read.');
        } else if (end < need) {
          reasons.push(
            `The lease has to have at least ${minLeaseMonths} month${minLeaseMonths === 1 ? '' : 's'} left to run, and this one ends on ${this.longDate(dto.leaseEndDate)}. A council cannot issue a twelve-month permit against a tenancy that ends before it does.`);
        }
      }
    }

    // ---- THE VEHICLE -----------------------------------------------------
    if (type.needs_vehicle && dto.plate) {
      const key = plateKey(dto.plate);
      const state = this.plateState(dto.plateState);
      if (!key) reasons.push('That registration number could not be read.');
      else {
        /* ONE PERMIT PER VEHICLE, ACROSS THE WHOLE COUNCIL, which is the rule
           that is only checkable because a vehicle is a record. Note what is NOT
           said in the refusal: whose permit it is. A resident who typed a
           neighbour's plate must not learn from the refusal that the neighbour
           holds a permit, which is exactly the kind of disclosure this product
           refuses everywhere else. */
        const clash = (await this.tenant.query<any>(council,
          `SELECT p.expiry_date AS "expiryDate"
             FROM property.parking_vehicle v
             JOIN property.parking_permit_vehicle pv ON pv.vehicle_id = v.id AND pv.valid_to IS NULL
             JOIN property.permit p ON p.id = pv.permit_id
             JOIN property.parking_permit pp ON pp.permit_id = p.id
            WHERE v.plate_key = $1 AND v.plate_state = $2
              AND pp.permit_type_id = $3 AND p.status = ANY($4::text[])
            LIMIT 1`, [key, state, dto.permitTypeId, COUNTS_AGAINST_ENTITLEMENT]))[0];
        if (clash) {
          reasons.push(
            `A ${type.typeName} is already current for ${dto.plate.toUpperCase()}, and only one can be issued per vehicle. If that permit is yours you can change the vehicle on it rather than applying again; if it is not, please contact the council.`);
        }
        const v = (await this.tenant.query<any>(council,
          `SELECT is_trailer AS "isTrailer", tonnes FROM property.parking_vehicle
            WHERE plate_key = $1 AND plate_state = $2`, [key, state]))[0];
        if (v?.isTrailer && type.exclude_trailers) {
          reasons.push('This permit is not valid on a trailer, a caravan or a boat trailer.');
        }
        if (type.max_tonnes != null && v?.tonnes != null && Number(v.tonnes) > Number(type.max_tonnes)) {
          reasons.push(`This permit is not valid on a vehicle over ${Number(type.max_tonnes)} tonnes.`);
        }
      }
    }

    const fee = await this.parking.feeFor(council, dto.permitTypeId, householdSeq, dto.concession === true);
    if (type.eligibility_text) notices.push(type.eligibility_text);

    return {
      eligible: reasons.length === 0 && !needsAreaChoice,
      needsAreaChoice, areaId, areaName, areaCandidates: areas.candidates,
      householdSeq, held, maxPerHousehold, offstreetRule, minLeaseMonths,
      /* WHAT IS ACTUALLY AVAILABLE AT THIS ADDRESS, which is not the same as
         the area's cap once the off-street reduction has been applied. The
         resident's screen shows this one; the cap beside it is the context. */
      allowance, offstreetReduction: reduceBy,
      fee: { amount: fee.amount, label: fee.label, tier: fee.tier },
      verification: proof,
      reasons, notices,
    };
  }

  // ===========================================================================
  // 2. APPLYING
  // ===========================================================================

  /**
   * Lodge an application. Called by the resident portal and by staff at the
   * counter, with the SAME assessment either way: a permit taken over the
   * counter must not be able to skip a rule the app enforces, which is how a
   * scheme quietly becomes two schemes.
   *
   * `actingResident` is the customer the application is FOR, and the portal
   * passes the signed-in resident. Staff pass whoever is in front of them, and
   * the difference is recorded on the permit by the generic permit module.
   */
  async apply(council: string, user: string | null, dto: any): Promise<any> {
    const customerId = String(dto?.customerId || '');
    const propertyId = String(dto?.propertyId || '');
    const permitTypeId = String(dto?.permitTypeId || '');
    if (!customerId || !propertyId || !permitTypeId) {
      throw new BadRequestException('A parking permit application needs the applicant, the property and the permit type.');
    }

    const el = await this.assess(council, {
      customerId, propertyId, permitTypeId,
      areaId: dto.areaId || null,
      offstreetSpaces: dto.offstreetSpaces ?? null,
      leaseEndDate: dto.leaseEndDate || null,
      concession: dto.concession === true,
      plate: dto.plate || null, plateState: dto.plateState || null,
    });
    if (el.needsAreaChoice) {
      throw new BadRequestException(
        `${el.notices[0] || 'The parking area has to be chosen for this property.'} Choose the area and apply again.`);
    }
    if (!el.eligible) throw new BadRequestException(el.reasons.join(' '));

    const type = (await this.tenant.query<any>(council,
      `SELECT pt.*, t.name AS "typeName" FROM property.parking_type pt
         JOIN property.permit_type t ON t.id = pt.permit_type_id
        WHERE pt.permit_type_id = $1`, [permitTypeId]))[0];

    /* THE VEHICLE IS CREATED OR FOUND BEFORE THE PERMIT, so a permit is never
       written that has no vehicle to attach and a half-made application does not
       have to be cleaned up. */
    const vehicleIds: string[] = [];
    if (type.needs_vehicle) {
      const list = Array.isArray(dto.vehicles) && dto.vehicles.length
        ? dto.vehicles
        : (dto.plate ? [{ plate: dto.plate, plateState: dto.plateState, make: dto.make, model: dto.model, colour: dto.colour }] : []);
      if (!list.length) throw new BadRequestException(`A ${type.typeName} is issued against a vehicle, so the registration number is needed.`);
      if (list.length > Number(type.max_vehicles)) {
        throw new BadRequestException(`A ${type.typeName} covers up to ${type.max_vehicles} vehicle${Number(type.max_vehicles) === 1 ? '' : 's'}.`);
      }
      for (const v of list) vehicleIds.push(await this.upsertVehicle(council, user, { ...v, customerId }));
    }

    const proof = el.verification!;
    /* ---- A VISITOR BOOK IS PRICED BY ITS SIZE, NOT BY ITS SEQUENCE ------
       A resident permit costs what it costs because of which of the
       household's permits it is. A book of visitor days costs what it costs
       because of how many days are in it, and the two have nothing to do with
       one another. The applicant chooses a size the council actually sells;
       anything else is refused by name rather than priced by guesswork. */
    const bookPasses = type.kind === 'visitor'
      ? (this.intOrNull(dto.bookPasses) ?? Number(type.passes_per_book) ?? null)
      : null;
    const fee = await this.parking.feeFor(council, permitTypeId, el.householdSeq, dto.concession === true, bookPasses);

    const out = await this.tenant.withUser(council, user, async (c) => {
      /* ---- THE VERIFICATION, written first ------------------------------
         A register-backed proof is VERIFIED on creation with no person
         involved, and `decided_by` stays null because no person decided it.
         Saying an officer did would be false, and it is the kind of falsehood
         that only shows up in an audit two years later. */
      /* An IDENTITY CHECK that confirmed the enrolled address counts here
         too, and for the same reason the two register tiers do: a government
         register placed the applicant at the address, so no person has to
         decide anything and `decided_by` stays null. The evidence is pointed
         at by id rather than described, so an officer reading this in two
         years can open the check itself. */
      const registerBacked = proof.method === 'rates_record'
        || proof.method === 'register_occupier'
        || proof.method === 'identity_check';
      const ver = (await c.query(
        `INSERT INTO property.parking_verification
           (customer_id, property_id, method, status, basis, decided_at, offstreet_spaces, lease_end_date, identity_check_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [customerId, propertyId, proof.method,
          registerBacked ? 'verified' : 'pending',
          proof.basis,
          registerBacked ? new Date() : null,
          dto.offstreetSpaces ?? null, dto.leaseEndDate || null,
          proof.identityCheckId || null])).rows[0];

      return { verificationId: ver.id, registerBacked };
    });

    /* The permit itself through the generic module, so it gets a number, a
       lodged date, the fee ledger and the event history every other permit in
       this product has. */
    const created: any = await this.permits.savePermit(council, user, {
      permitTypeId, status: 'lodged',
      applicantCustomerId: customerId,
      applicantName: dto.applicantName || null,
      propertyId,
      description: dto.description || null,
      customData: {},
    });

    const displayCode = await this.mintDisplayCode(council);
    const checkCode = this.sixDigits();

    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `INSERT INTO property.parking_permit
           (permit_id, permit_type_id, area_id, property_id, household_seq, concession, concession_basis,
            verification_id, display_code, check_code)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [created.id, permitTypeId, el.areaId, propertyId, el.householdSeq,
          dto.concession === true, this.trim(dto.concessionBasis), out.verificationId, displayCode, checkCode]);

      for (const vid of vehicleIds) {
        await c.query(
          `INSERT INTO property.parking_permit_vehicle (permit_id, vehicle_id, change_reason)
           VALUES ($1,$2,'Named on the application')`, [created.id, vid]);
      }

      /* ---- THE FEE IS REPLACED, NOT ADDED TO ---------------------------
         `savePermit` writes the permit type's single fee, which is right for
         every other permit in this product and wrong for this one: a parking
         permit's price depends on which of the household's it is and on the
         concession, and the type can only carry one number. So the automatic
         row is removed and the tiered one written in its place, inside the same
         transaction, so a permit never exists with both or neither.

         Done here rather than by teaching `savePermit` about tiers, because
         tiering is parking's rule and every other permit type would then carry
         a concept it does not have. */
      await c.query(`DELETE FROM property.permit_fee WHERE permit_id = $1`, [created.id]);
      if (fee.amount > 0) {
        await c.query(
          `INSERT INTO property.permit_fee (permit_id, description, amount, gl_account_code)
           VALUES ($1,$2,$3,$4)`,
          [created.id,
            fee.label || `${type.typeName}, permit ${el.householdSeq} for this household`,
            fee.amount, fee.glAccount || '4400']);
      }
      await c.query(`UPDATE property.permit SET fee_total = $2 WHERE id = $1`, [created.id, fee.amount]);

      /* THE VISITOR BOOK, for a type that is a book of day passes. Created at
         application time with its quota and its period, so the resident can see
         what they are buying before they pay for it. */
      if (type.kind === 'visitor') {
        const period = this.financialYear();
        const alreadyThisYear = (await c.query(
          `SELECT COALESCE(sum(b.passes), 0)::int AS n
             FROM property.parking_visitor_book b
             JOIN property.permit p ON p.id = b.permit_id
            WHERE b.property_id = $1 AND b.period_start = $2 AND p.status <> 'cancelled'`,
          [propertyId, period.start])).rows[0].n;
        /* The yearly ceiling is `max_passes_per_year`, which is the column
           that says so. `max_per_household` on a visitor type means how many
           BOOKS one dwelling may hold, which is a different question and was
           being read as though it answered this one. */
        const ceiling = Number(type.max_passes_per_year ?? 0) || null;
        const passes = Number(bookPasses) || Number(type.passes_per_book);
        /* THE YEARLY CEILING IS COUNTED IN PASSES, NOT IN BOOKS. A published
           scheme allows twenty-five one-day passes per financial year and
           sell them in lots of five, ten and twenty-five; a household that
           bought five lots of five would have bought its whole entitlement, and
           one that bought six has bought more than the council allows. A system
           counting books would have let that through. */
        if (ceiling && alreadyThisYear + passes > ceiling) {
          throw new ConflictException(
            `This property has already been issued ${alreadyThisYear} visitor pass${alreadyThisYear === 1 ? '' : 'es'} for ${period.label}, and the council allows ${ceiling} a year. ${ceiling - alreadyThisYear > 0 ? `There ${ceiling - alreadyThisYear === 1 ? 'is' : 'are'} ${ceiling - alreadyThisYear} left.` : 'There are none left this year.'}`);
        }
        await c.query(
          `INSERT INTO property.parking_visitor_book
             (permit_id, property_id, area_id, passes, period_label, period_start, period_end)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [created.id, propertyId, el.areaId, passes, period.label, period.start, period.end]);
      }
    });

    await this.permits.logPermitEvent(council, user, created.id, 'parking_assessed',
      `Assessed as permit ${el.householdSeq} for this household${el.areaName ? ` in ${el.areaName}` : ''}. Address proved by: ${proof.method.replace('_', ' ')}.`);

    return {
      id: created.id, permitNumber: created.permitNumber, displayCode,
      areaId: el.areaId, areaName: el.areaName, householdSeq: el.householdSeq,
      fee: fee.amount,
      verification: { id: out.verificationId, method: proof.method, verified: out.registerBacked },
      /* WHAT HAPPENS NEXT, said in one sentence, because an application that
         ends with no words is a resident ringing the council to ask. */
      next: out.registerBacked
        ? (() => {
          /* THE SENTENCE NAMES WHICH RECORD SETTLED IT, because "our own
             records" is wrong for an identity check: that one was the
             electoral roll, and a resident who is told the council confirmed
             it from its own records when it was actually the roll has been
             told something false about where their information came from. */
          const where = proof.method === 'identity_check'
            ? 'Your identity check confirmed you are enrolled to vote at this address, so no documents are needed'
            : 'The council has confirmed your address from its own records, so no documents are needed';
          return fee.amount > 0
            ? `${where}. Pay the ${this.money(fee.amount)} fee and the permit will be issued.`
            : `${where} and there is nothing to pay.`;
        })()
        : (proof.method === 'posted_code'
          ? 'The council will post a code to the property. Enter it here when it arrives and the application will go on to be assessed.'
          : `Upload ${proof.documentsRequired === 1 ? 'one document' : `${proof.documentsRequired} documents`} proving you live at the property, and an officer will check them.`),
    };
  }

  /**
   * Create or update a vehicle, keyed on the normalised plate.
   *
   * UPSERT RATHER THAN INSERT, because a plate is a real-world identifier and
   * two residents can describe the same car: a household with two drivers, a
   * renewal, a vehicle that moves between two permits over years. A second row
   * for one plate would defeat "one permit per vehicle" through the front door.
   */
  async upsertVehicle(council: string, user: string | null, dto: any): Promise<string> {
    const plate = this.trim(dto?.plate);
    if (!plate) throw new BadRequestException('Enter the vehicle\'s registration number.');
    if (plate.length > ParkingService.PLATE_MAX) {
      throw new BadRequestException(`That registration number is too long. A plate is up to ${ParkingService.PLATE_MAX} characters.`);
    }
    const key = plateKey(plate);
    if (!key) throw new BadRequestException('A registration number has to contain letters or numbers.');
    const state = this.plateState(dto?.plateState);
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.parking_vehicle
           (customer_id, plate, plate_key, plate_state, make, model, colour, body_type,
            rego_expiry, registered_to_company, company_name, is_trailer, tonnes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (plate_key, plate_state) DO UPDATE SET
           /* COALESCE, not overwrite. A resident re-entering a plate and leaving
              the make blank must not erase a make an officer typed in from the
              registration papers. The plate itself IS refreshed, so the display
              form follows whatever the holder last typed. */
           plate = EXCLUDED.plate,
           customer_id = COALESCE(property.parking_vehicle.customer_id, EXCLUDED.customer_id),
           make = COALESCE(EXCLUDED.make, property.parking_vehicle.make),
           model = COALESCE(EXCLUDED.model, property.parking_vehicle.model),
           colour = COALESCE(EXCLUDED.colour, property.parking_vehicle.colour),
           body_type = COALESCE(EXCLUDED.body_type, property.parking_vehicle.body_type),
           rego_expiry = COALESCE(EXCLUDED.rego_expiry, property.parking_vehicle.rego_expiry),
           registered_to_company = EXCLUDED.registered_to_company OR property.parking_vehicle.registered_to_company,
           company_name = COALESCE(EXCLUDED.company_name, property.parking_vehicle.company_name),
           is_trailer = EXCLUDED.is_trailer OR property.parking_vehicle.is_trailer,
           tonnes = COALESCE(EXCLUDED.tonnes, property.parking_vehicle.tonnes)
         RETURNING id`,
        [dto.customerId || null, plate.toUpperCase(), key, state,
          this.trim(dto.make), this.trim(dto.model), this.trim(dto.colour), this.trim(dto.bodyType),
          dto.regoExpiry || null, dto.registeredToCompany === true, this.trim(dto.companyName),
          dto.isTrailer === true, dto.tonnes == null || dto.tonnes === '' ? null : Number(dto.tonnes)]);
      return r.rows[0].id as string;
    });
  }

  private plateState(v: any): string {
    const s = String(v || 'NSW').toUpperCase().trim();
    return (ParkingService.PLATE_STATES as readonly string[]).includes(s) ? s : 'OTHER';
  }

  // ===========================================================================
  // 3. THE POSTED CODE
  // ===========================================================================

  /**
   * Post a code to the property.
   *
   * =========================================================================
   * THE ONE ADDRESS CHECK A FORGED DOCUMENT CANNOT BEAT
   * =========================================================================
   * Every other proof in this module is either the council's own record (strong,
   * and usually available) or a document somebody uploaded (weak, and the only
   * tool a standalone product has). This is the third thing: a code posted to
   * the property's own address, which proves possession of something delivered
   * there. It is what a bank does, for the same reason.
   *
   * It is OFF unless a council turns it on, because it costs a letter and about
   * ten days, and most councils will not need it for most permits. A council
   * with a contested scheme, or one issuing permits worth hundreds of dollars in
   * an area where people try, will.
   *
   * The code is NOT STORED. Only a hash, exactly as a password is: a code any
   * officer could read out of the database would prove nothing about who opened
   * the letter.
   *
   * ---- WHAT THIS DOES NOT DO ---------------------------------------------
   * It does not send the letter. LGERP has no printer and no mail contract; what
   * it produces is the code and the record that it was raised, and the council's
   * own correspondence run posts it. `code_posted_at` is set by whoever
   * confirms the letter has gone, and until it is set the resident is told the
   * letter is being prepared rather than that it is in the post.
   */
  async raisePostedCode(council: string, user: string | null, verificationId: string): Promise<{ code: string; expiresAt: string; address: string }> {
    const v = (await this.tenant.query<any>(council,
      `SELECT pv.id, pv.status, pp.formatted_address AS address, c.full_name AS "customerName"
         FROM property.parking_verification pv
         JOIN property.property pp ON pp.id = pv.property_id
         JOIN property.customer c ON c.id = pv.customer_id
        WHERE pv.id = $1`, [verificationId]))[0];
    if (!v) throw new NotFoundException('That verification does not exist.');
    if (v.status === 'verified') throw new ConflictException('That address has already been verified, so there is nothing to post.');

    const code = this.sixDigits();
    const expires = new Date(Date.now() + ParkingService.POSTED_CODE_DAYS * 24 * 3600 * 1000);
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.parking_verification
            SET method='posted_code', status='pending', code_hash=$2, code_expires_at=$3,
                code_attempts=0, code_confirmed_at=NULL, code_posted_at=NULL
          WHERE id=$1`,
        [verificationId, this.hashCode(code), expires]);
    });
    /* THE CODE IS RETURNED EXACTLY ONCE, to the officer running the letter, and
       never again from any route. It is in the letter after this; if it is lost
       before the letter is printed, a new one is raised, which also invalidates
       the old. */
    return { code, expiresAt: expires.toISOString(), address: v.address };
  }

  /** Record that the letter has actually gone, which is what the resident is
   *  told about. Separate from raising the code because the gap between the two
   *  is a council's mail run and can be days. */
  async markPostedCodeSent(council: string, user: string | null, verificationId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.parking_verification SET code_posted_at = now()
          WHERE id=$1 AND code_hash IS NOT NULL RETURNING id`, [verificationId]);
      if (!r.rowCount) throw new BadRequestException('No code has been raised for that verification yet.');
      return { posted: true };
    });
  }

  /**
   * The resident types the code in.
   *
   * Compared in CONSTANT TIME against the stored hash. The attempt is counted
   * before the comparison, so a client that abandons the connection on a wrong
   * answer has still spent an attempt, and the counter is the thing that makes
   * a six-digit code safe to use at all.
   */
  async confirmPostedCode(council: string, customerId: string, verificationId: string, code: string) {
    const v = (await this.tenant.query<any>(council,
      `SELECT id, customer_id AS "customerId", status, code_hash AS "codeHash",
              code_expires_at AS "expiresAt", code_attempts AS attempts, code_posted_at AS "postedAt",
              basis
         FROM property.parking_verification WHERE id = $1`, [verificationId]))[0];
    if (!v) throw new NotFoundException('That verification does not exist.');
    /* THE OWNERSHIP CHECK FIRST, and it is not a formality: without it the code
       route is a way for any signed-in resident to brute-force somebody else's
       verification, and the attempt counter would be counting the wrong
       person's attempts. */
    if (String(v.customerId) !== String(customerId)) throw new ForbiddenException('That is not your application.');
    if (v.status === 'verified') return { verified: true, already: true };
    if (!v.codeHash) throw new BadRequestException('No code has been posted for this application.');
    if (v.expiresAt && new Date(v.expiresAt) < new Date()) {
      throw new BadRequestException('That code has expired. Ask the council to post a new one.');
    }
    if (Number(v.attempts) >= ParkingService.POSTED_CODE_ATTEMPTS) {
      throw new ConflictException('That code has been entered incorrectly too many times. Ask the council to post a new one.');
    }

    const typed = this.hashCode(String(code || '').trim());
    const ok = this.sameHash(typed, v.codeHash);
    return this.tenant.withUser(council, null, async (c) => {
      await c.query(`UPDATE property.parking_verification SET code_attempts = code_attempts + 1 WHERE id=$1`, [verificationId]);
      if (!ok) {
        const left = ParkingService.POSTED_CODE_ATTEMPTS - Number(v.attempts) - 1;
        throw new BadRequestException(
          left > 0
            ? `That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left before a new letter has to be posted.`
            : 'That code is not right, and that was the last try. Ask the council to post a new one.');
      }
      await c.query(
        `UPDATE property.parking_verification
            SET status='verified', code_confirmed_at=now(), decided_at=now(),
                basis = $2
          WHERE id=$1`,
        [verificationId,
          `A code posted to the property's own address was entered correctly${v.postedAt ? ` (letter sent ${this.longDate(v.postedAt)})` : ''}. This proves possession of something delivered to the address, which is the one address check a forged document cannot beat.`]);
      return { verified: true, already: false };
    });
  }

  // ===========================================================================
  // 4. EVIDENCE AND THE OFFICER'S DECISION
  // ===========================================================================

  listDocumentKinds(council: string, permitTypeId?: string) {
    /* The kinds this TYPE accepts, falling back to every active kind when the
       council has not narrowed it. No rows in parking_type_document means "any",
       which is the right default: a council that does not care should not have
       to fill in a join table to start issuing permits. */
    return this.tenant.query(council,
      `SELECT k.id, k.code, k.name, k.proves, k.max_age_months AS "maxAgeMonths",
              k.must_name_applicant AS "mustNameApplicant", k.guidance, k.seq,
              COALESCE(td.is_required, false) AS "isRequired"
         FROM property.parking_document_kind k
         LEFT JOIN property.parking_type_document td
                ON td.document_kind_id = k.id AND td.permit_type_id = $1
        WHERE k.is_active
          AND ($1::uuid IS NULL
               OR NOT EXISTS (SELECT 1 FROM property.parking_type_document x WHERE x.permit_type_id = $1)
               OR td.permit_type_id IS NOT NULL)
        ORDER BY k.seq, k.name`, [permitTypeId || null]);
  }

  /** Attach a document to a verification. The bytes go through the permit
   *  module's own attachment path, which carries the encryption at rest, the
   *  records classification and the disposal sentence; what is recorded here is
   *  WHAT THE DOCUMENT IS, because "a lease" and "an electricity bill" satisfy
   *  different rules and a filename does not say which. */
  async addEvidence(council: string, user: string | null, verificationId: string, dto: any) {
    const kindCode = this.trim(dto?.kind);
    if (!kindCode) throw new BadRequestException('Say what kind of document this is.');

    /* ---- EVERY REFUSAL IS DECIDED BEFORE ANYTHING IS STORED ---------------
       These three checks were inside the write transaction, which was fine
       while the only thing being written was a row. Now that a FILE may be
       stored too they have to come first: storing a resident's lease and then
       refusing the row would leave the document in the council's possession
       with nothing pointing at it and nothing to delete it by. */
    const v = (await this.tenant.query<any>(council,
      `SELECT status FROM property.parking_verification WHERE id=$1`, [verificationId]))[0];
    if (!v) throw new NotFoundException('That verification does not exist.');
    if (v.status === 'verified') {
      throw new ConflictException('That address has already been verified, so there is nothing more to prove.');
    }
    const k = (await this.tenant.query<any>(council,
      `SELECT id, name, max_age_months AS "maxAge" FROM property.parking_document_kind WHERE code=$1 AND is_active`,
      [kindCode]))[0];
    if (!k) throw new BadRequestException(`"${kindCode}" is not one of the document kinds this council accepts.`);
    /* THE AGE RULE IS ENFORCED WHERE IT IS KNOWN, and only there. A council
       that requires a utility bill no older than three months can only hold
       anybody to it if the document's date is given, so the date is asked for
       and the rule applies when it is; a missing date is left for the officer
       rather than turned into a refusal. */
    if (k.maxAge && dto.documentDate) {
      const d = new Date(`${String(dto.documentDate).slice(0, 10)}T00:00:00Z`);
      const oldest = new Date(); oldest.setUTCMonth(oldest.getUTCMonth() - Number(k.maxAge));
      if (!Number.isNaN(d.getTime()) && d < oldest) {
        throw new BadRequestException(
          `A ${k.name} has to be no more than ${k.maxAge} month${Number(k.maxAge) === 1 ? '' : 's'} old, and that one is dated ${this.longDate(dto.documentDate)}.`);
      }
    }

    /* ---- THE DOCUMENT ITSELF ----------------------------------------------
       A resident has a photograph of a lease on their phone, not an attachment
       id, so the file may arrive inline and is stored through the ONE uploader:
       its allow-list refuses HTML and SVG outright, it checksums the plaintext
       before anything is written, and it captures the record for retention. An
       `attachmentId` is still accepted, because an officer at the counter is
       attaching a file the council already holds.

       IT IS FILED ON THE PERMIT'S OWN FILE, under the `permit` register, and
       not under an entity code of its own. A new code would be a register no
       records mapping has ever offered and no retention sentence can answer —
       described, counted, exported and sentenced by nobody — which is the
       failure `fileRegisterOf` exists to prevent. The council's own filing
       category for the document is the document KIND, which is what an officer
       picking it out of the file reads.

       Erasure reaches it either way: the privacy plan deletes every attachment
       named by a parking_evidence row belonging to the person being erased, so
       a residency document does not outlive the account that supplied it. */
    let attachmentId: string | null = this.trim(dto?.attachmentId);
    const doc = dto?.document;
    if (!attachmentId && doc && (doc.dataBase64 || doc.data)) {
      const owner = (await this.tenant.query<any>(council,
        `SELECT permit_id AS id FROM property.parking_permit WHERE verification_id = $1 LIMIT 1`,
        [verificationId]))[0];
      if (!owner) {
        throw new ConflictException(
          'There is no application for this address check to attach a document to. Apply for the permit first, and the council will then ask for what it needs.');
      }
      const up = await this.attachments.upload(council, user, {
        entityCode: 'permit',
        recordId: owner.id,
        docType: kindCode,
        fileName: doc.filename || doc.fileName || 'document',
        contentType: doc.contentType || 'application/octet-stream',
        dataBase64: doc.dataBase64 || doc.data,
      });
      attachmentId = up.id;
    }

    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.parking_evidence (verification_id, kind, attachment_id, document_date)
         VALUES ($1,$2,$3,$4) RETURNING id`,
        [verificationId, kindCode, attachmentId, dto.documentDate || null]);
      return { id: r.rows[0].id, attachmentId };
    });
  }

  /** The pending verification queue, for the officer who checks documents. */
  verificationQueue(council: string) {
    return this.tenant.query(council,
      `SELECT v.id, v.method, v.status, v.created_at AS "createdAt",
              v.offstreet_spaces AS "offstreetSpaces", v.lease_end_date AS "leaseEndDate",
              v.code_posted_at AS "codePostedAt", v.code_expires_at AS "codeExpiresAt",
              v.code_attempts AS "codeAttempts",
              c.id AS "customerId", c.full_name AS "customerName",
              pp.id AS "propertyId", pp.formatted_address AS address,
              /* THE AREA, resolved here so the officer sees which zone the
                 permit would be for without opening another screen. Null when
                 the council's mapping is ambiguous, and the screen says so. */
              (SELECT a.name FROM property.parking_area_street s
                 JOIN property.parking_area a ON a.id = s.area_id AND a.is_active
                WHERE s.street_id = pp.street_id AND s.is_active
                  AND s.house_from IS NULL AND s.house_to IS NULL AND s.segment_note IS NULL
                LIMIT 1) AS "likelyArea",
              (SELECT count(*)::int FROM property.parking_evidence e WHERE e.verification_id = v.id) AS "documents",
              (SELECT count(*)::int FROM property.parking_evidence e
                WHERE e.verification_id = v.id AND e.accepted IS TRUE) AS "documentsAccepted",
              (SELECT p.permit_number FROM property.parking_permit ppp
                 JOIN property.permit p ON p.id = ppp.permit_id
                WHERE ppp.verification_id = v.id LIMIT 1) AS "permitNumber"
         FROM property.parking_verification v
         JOIN property.customer c ON c.id = v.customer_id
         JOIN property.property pp ON pp.id = v.property_id
        WHERE v.status = 'pending'
        ORDER BY v.created_at
        LIMIT ${LIST_CAP}`);
  }

  async verificationDetail(council: string, id: string) {
    const v = (await this.tenant.query<any>(council,
      `SELECT v.*, c.full_name AS "customerName", pp.formatted_address AS address
         FROM property.parking_verification v
         JOIN property.customer c ON c.id = v.customer_id
         JOIN property.property pp ON pp.id = v.property_id
        WHERE v.id = $1`, [id]))[0];
    if (!v) throw new NotFoundException('That verification does not exist.');
    /* THE CODE HASH NEVER LEAVES THE SERVER, and it is deleted from the answer
       here rather than left out of the SELECT so that a future column added to
       the table cannot arrive on this screen by accident. */
    delete v.code_hash;
    v.evidence = await this.tenant.query(council,
      `SELECT e.id, e.kind, k.name AS "kindName", k.proves, e.attachment_id AS "attachmentId",
              e.accepted, e.officer_note AS "officerNote", e.document_date AS "documentDate",
              e.created_at AS "createdAt"
         FROM property.parking_evidence e
         LEFT JOIN property.parking_document_kind k ON k.code = e.kind
        WHERE e.verification_id = $1 ORDER BY e.created_at`, [id]);
    return v;
  }

  /**
   * An officer's decision on a document-backed verification.
   *
   * Refusing requires a reason, and accepting requires a basis, for the same
   * reason the schema insists on one: a verified record with nothing written on
   * it makes the whole table decorative, and the basis is what somebody reads in
   * two years when asked why a permit was issued.
   */
  async decideVerification(council: string, user: string | null, id: string, dto: any) {
    const verify = dto?.verified === true;
    const reason = this.trim(dto?.reason);
    if (!verify && !reason) throw new BadRequestException('Say why the documents were not accepted. The applicant is shown this sentence.');
    const basis = this.trim(dto?.basis);
    if (verify && !basis) {
      throw new BadRequestException(
        'Say what you relied on. A verified address with nothing written against it cannot be audited, and this sentence is what somebody reads in two years when asked why the permit was issued.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.parking_verification
            SET status = $2, basis = $3, refused_reason = $4, decided_at = now(), decided_by = $5
          WHERE id = $1 AND status = 'pending' RETURNING id, customer_id AS "customerId"`,
        [id, verify ? 'verified' : 'refused', verify ? basis : null, verify ? null : reason, user]);
      if (!r.rowCount) {
        throw new ConflictException('That verification has already been decided. Reload the screen to see what it says.');
      }
      /* Each document's own outcome, where the officer gave one, so "the lease
         was fine and the bill named somebody else" survives as two facts rather
         than one refusal. */
      for (const d of Array.isArray(dto?.documents) ? dto.documents : []) {
        if (!d?.id) continue;
        await c.query(
          `UPDATE property.parking_evidence SET accepted = $2, officer_note = $3 WHERE id = $1 AND verification_id = $4`,
          [d.id, d.accepted === true, this.trim(d.note), id]);
      }
      return { id: r.rows[0].id, verified: verify };
    });
  }

  // ===========================================================================
  // 5. ISSUING, CHANGING AND SUSPENDING
  // ===========================================================================

  /**
   * Issue the permit.
   *
   * THE TWO THINGS THAT MUST BE TRUE FIRST, both checked here rather than left
   * to the officer's memory:
   *   • the address is verified. Issuing a parking permit to somebody whose
   *     residency was never established is the failure the whole module exists
   *     to prevent, and an officer pressing Issue on the wrong row is exactly
   *     how it would happen.
   *   • the fee is paid, unless the council waives it. A permit issued before
   *     payment is a debt the council has to chase for a thing the holder
   *     already has.
   *
   * The dates, the status, the notification and the event history are the
   * generic permit module's, so a parking permit's lifecycle is the same
   * lifecycle as every other permit in this product.
   */
  async issue(council: string, user: string | null, permitId: string, dto: any = {}) {
    const row = (await this.tenant.query<any>(council,
      `SELECT pp.permit_id, pp.display_code AS "displayCode", pp.area_id AS "areaId",
              a.name AS "areaName", v.status AS "verificationStatus", v.method AS "verificationMethod",
              p.status, p.fee_total AS "feeTotal",
              (SELECT COALESCE(sum(pf.amount), 0) FROM property.permit_fee pf
                WHERE pf.permit_id = pp.permit_id AND pf.paid_date IS NOT NULL) AS paid,
              pt.kind, pt.months_valid AS "monthsValid"
         FROM property.parking_permit pp
         JOIN property.permit p ON p.id = pp.permit_id
         JOIN property.parking_type pt ON pt.permit_type_id = pp.permit_type_id
         LEFT JOIN property.parking_area a ON a.id = pp.area_id
         LEFT JOIN property.parking_verification v ON v.id = pp.verification_id
        WHERE pp.permit_id = $1`, [permitId]))[0];
    if (!row) throw new NotFoundException('That is not a parking permit.');
    if (row.verificationStatus !== 'verified') {
      throw new ConflictException(
        row.verificationStatus === 'refused'
          ? 'The applicant\'s address was not verified, so this permit cannot be issued.'
          : 'The applicant\'s address has not been verified yet. A parking permit issued to somebody whose residency was never established is the one thing this module exists to prevent.');
    }
    if (Number(row.feeTotal) > 0 && Number(row.paid) + 0.005 < Number(row.feeTotal) && dto.waiveFee !== true) {
      throw new ConflictException(
        `The fee of ${this.money(Number(row.feeTotal))} has not been paid${Number(row.paid) > 0 ? ` (${this.money(Number(row.paid))} received)` : ''}. Take the payment first, or waive the fee deliberately.`);
    }
    /* The area is what the permit is valid IN, so a permit without one is a
       permit valid nowhere, and the sign in the street it is parked under
       belongs to some area. Checked for every kind that has one. */
    if (!row.areaId) {
      throw new ConflictException('This permit has no parking area, so it would be valid nowhere. Set the area before issuing it.');
    }
    /* ---- THE EXPIRY IS PARKING'S, NOT THE PERMIT TYPE'S -----------------
       The generic issue computes an expiry from `permit_type.term_months`, and
       a parking type carries its OWN `months_valid` because the two answer
       different questions: the permit catalogue's term is how long a council
       grants that kind of approval for, and a parking scheme's is the period
       the resident is buying. Most schemes run twelve months; a council running
       a six-month scheme would have had twelve-month permits issued silently.

       THE CLOCK STARTS ON ISSUE, NOT ON LODGEMENT. A council that takes ten
       working days to assess an application should not spend ten days of the
       resident's permit doing it, which is the rule published conditions
       state and the reason nothing writes a date until this moment. */
    const start = this.trim(dto.startDate) || new Date().toISOString().slice(0, 10);
    const months = Number(row.monthsValid) || 12;
    const expiry = this.trim(dto.expiryDate) || this.addMonths(start, months);
    const out = await this.permits.issue(council, user, permitId, { ...dto, startDate: start, expiryDate: expiry });
    await this.permits.logPermitEvent(council, user, permitId, 'parking_issued',
      `Issued for ${row.areaName}, display code ${row.displayCode}, ${this.longDate(start)} to ${this.longDate(expiry)}. `
      + `Address proved by: ${String(row.verificationMethod || '').replace('_', ' ')}.`);
    return { ...(out as any), displayCode: row.displayCode, areaName: row.areaName, startDate: start, expiryDate: expiry };
  }

  /**
   * Change the vehicle a permit covers.
   *
   * THE OLD LINK IS ENDED, NOT DELETED, which is the whole reason the link is
   * its own table. A contested infringement a month from now asks "was this
   * plate covered at 2.15 last Tuesday", and only a dated history can answer
   * it. A council that overwrote the plate would have to say "it is covered
   * now", which is not an answer to the question that was asked.
   */
  async changeVehicle(council: string, user: string | null, permitId: string, dto: any) {
    const row = (await this.tenant.query<any>(council,
      `SELECT pp.permit_id, pp.permit_type_id AS "permitTypeId", p.status, p.applicant_customer_id AS "customerId",
              pt.max_vehicles AS "maxVehicles", pt.needs_vehicle AS "needsVehicle", t.name AS "typeName"
         FROM property.parking_permit pp
         JOIN property.permit p ON p.id = pp.permit_id
         JOIN property.parking_type pt ON pt.permit_type_id = pp.permit_type_id
         JOIN property.permit_type t ON t.id = pp.permit_type_id
        WHERE pp.permit_id = $1`, [permitId]))[0];
    if (!row) throw new NotFoundException('That is not a parking permit.');
    if (!row.needsVehicle) throw new BadRequestException(`A ${row.typeName} is not issued against a vehicle.`);
    if (!['active', 'issued', 'approved', 'lodged', 'under_review'].includes(row.status)) {
      throw new ConflictException(`This permit is ${row.status}, so its vehicle cannot be changed.`);
    }
    const reason = this.trim(dto?.reason);
    if (!reason) {
      throw new BadRequestException(
        'Say why the vehicle is changing. "Sold the car" and "corrected a typing mistake" are different events, and a history that cannot tell them apart cannot explain itself later.');
    }

    /* ONE PERMIT PER VEHICLE applies to the new plate too, and it is checked
       before anything is ended: a change that failed halfway would leave the
       permit covering nothing. */
    const key = plateKey(String(dto?.plate || ''));
    if (!key) throw new BadRequestException('Enter the new vehicle\'s registration number.');
    const state = this.plateState(dto?.plateState);
    const clash = (await this.tenant.query<any>(council,
      `SELECT 1 FROM property.parking_vehicle v
         JOIN property.parking_permit_vehicle pv ON pv.vehicle_id = v.id AND pv.valid_to IS NULL
         JOIN property.permit p ON p.id = pv.permit_id
         JOIN property.parking_permit pp ON pp.permit_id = p.id
        WHERE v.plate_key = $1 AND v.plate_state = $2 AND pv.permit_id <> $3
          AND pp.permit_type_id = $4 AND p.status = ANY($5::text[]) LIMIT 1`,
      [key, state, permitId, row.permitTypeId, COUNTS_AGAINST_ENTITLEMENT]))[0];
    if (clash) {
      throw new ConflictException(
        `A ${row.typeName} is already current for ${String(dto.plate).toUpperCase()}, and only one can be issued per vehicle. If that one is yours, change the vehicle on it instead.`);
    }

    const vehicleId = await this.upsertVehicle(council, user, { ...dto, customerId: row.customerId });
    return this.tenant.withUser(council, user, async (c) => {
      const prev = (await c.query(
        `SELECT pv.id, v.plate FROM property.parking_permit_vehicle pv
           JOIN property.parking_vehicle v ON v.id = pv.vehicle_id
          WHERE pv.permit_id = $1 AND pv.valid_to IS NULL ORDER BY pv.valid_from LIMIT 1`, [permitId])).rows[0];
      if (prev) {
        /* ---- ENDED YESTERDAY, OR TODAY IF IT ONLY STARTED TODAY ----------
         *
         * The intent is that the two periods do not overlap: two rows both
         * CURRENT for one permit would make "which vehicle is covered" a
         * question with two answers and the ranger's lookup would return both.
         * So the old link ends the day before the new one starts.
         *
         * GREATEST, and not a bare `current_date - 1`, because of the case that
         * found this: a permit whose vehicle is changed ON THE DAY IT WAS
         * CREATED. The old link began today, so ending it yesterday is a period
         * that finishes before it starts, which the schema's own date check
         * refuses — correctly, because such a row would be a lie about when the
         * vehicle was covered. A link superseded the same day ends TODAY, which
         * reads as "covered today, replaced today" and is what happened.
         *
         * Either way only one row has `valid_to IS NULL`, which is what the
         * ranger's lookup filters on, so the enforcement answer is unambiguous
         * on the day of a swap as well as after it. */
        await c.query(
          `UPDATE property.parking_permit_vehicle
              SET valid_to = GREATEST(valid_from, current_date - 1), change_reason = $2
            WHERE id = $1`,
          [prev.id, reason]);
      }
      await c.query(
        `INSERT INTO property.parking_permit_vehicle (permit_id, vehicle_id, valid_from, change_reason)
         VALUES ($1,$2,current_date,$3)`, [permitId, vehicleId, reason]);
      return { changed: true, from: prev?.plate ?? null, to: String(dto.plate).toUpperCase() };
    }).then(async (r) => {
      await this.permits.logPermitEvent(council, user, permitId, 'parking_vehicle_changed',
        `Vehicle changed${r.from ? ` from ${r.from}` : ''} to ${r.to}. ${reason}`);
      return r;
    });
  }

  /**
   * CANCEL A PERMIT, OR WITHDRAW AN APPLICATION.
   *
   * One method for both, because they are the same act seen from two ends and
   * a council's file should read the same either way. What differs is who did
   * it and what the holder is told, and both of those are arguments.
   *
   * ---- WHAT CANCELLING HAS TO DO BESIDES SET A STATUS --------------------
   * Three things, and leaving any of them out is how a cancelled permit goes
   * on behaving like a live one:
   *
   *   1. THE VEHICLE LINKS ARE ENDED. The ranger's check reads the vehicle
   *      link and the permit's status together, so a status alone would be
   *      enough — but a plate whose only live link belongs to a cancelled
   *      permit is a plate that looks covered in every query written since,
   *      and "one permit per vehicle" is counted off live links. Ending them
   *      releases the vehicle for somebody else, which is the common reason a
   *      permit is cancelled at all.
   *   2. THE ENTITLEMENT IS RELEASED, which happens for free: the household
   *      count only counts the statuses in COUNTS_AGAINST_ENTITLEMENT, and
   *      'cancelled' is deliberately not one of them.
   *   3. THE REASON IS RECORDED AND SHOWN. A holder who finds their permit
   *      cancelled and is told only "cancelled" rings the council.
   *
   * ---- WHAT IT MUST NOT DO ----------------------------------------------
   * It does not touch the visitor days already activated against the permit,
   * and it does not delete the plate checks made against it. Both are history:
   * a day that was active last Tuesday WAS active last Tuesday, and an officer
   * who checked a plate was told what they were told. A cancellation that
   * rewrote either would destroy the evidence for an infringement that is
   * probably the reason somebody is reading this record.
   */
  async cancel(council: string, user: string | null, permitId: string, dto: any = {}) {
    const byResident = dto?.byResident === true;
    const reason = this.trim(dto?.reason);
    if (!byResident && !reason) {
      throw new BadRequestException('Say why the permit is being cancelled. The holder is shown this sentence, and "cancelled" on its own is a telephone call.');
    }
    const row = (await this.tenant.query<any>(council,
      `SELECT pp.permit_id, pp.display_code AS "displayCode", p.status,
              p.applicant_customer_id AS "customerId", t.name AS "typeName",
              (SELECT COALESCE(sum(pf.amount), 0) FROM property.permit_fee pf
                WHERE pf.permit_id = pp.permit_id AND pf.paid_date IS NOT NULL)::numeric AS paid
         FROM property.parking_permit pp
         JOIN property.permit p ON p.id = pp.permit_id
         JOIN property.permit_type t ON t.id = pp.permit_type_id
        WHERE pp.permit_id = $1`, [permitId]))[0];
    if (!row) throw new NotFoundException('That is not a parking permit.');
    if (row.status === 'cancelled') throw new ConflictException('This permit has already been cancelled.');
    if (row.status === 'refused') throw new ConflictException('This application was refused, so there is nothing to cancel.');
    /* A RESIDENT MAY WITHDRAW AN APPLICATION; CANCELLING AN ISSUED PERMIT IS
       THE COUNCIL'S. The holder of a current permit who no longer needs it
       may have paid for it and may be owed a refund, which is a decision only
       the council can make. So they are told who to ask rather than being
       given a button that would decide it for them. */
    if (byResident && ENFORCEABLE.includes(row.status)) {
      throw new ConflictException(
        'This permit has been issued, so it cannot be withdrawn here. Contact the council if you no longer need it: they will cancel it, and decide whether any of the fee comes back.');
    }

    const wording = byResident
      ? `Withdrawn by the permit holder${reason ? `: ${reason}` : '.'}`
      : reason!;
    await this.permits.cancel(council, user, permitId, { reason: wording });

    const ended = await this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.parking_permit_vehicle
            SET valid_to = GREATEST(valid_from, current_date), change_reason = $2
          WHERE permit_id = $1 AND valid_to IS NULL
          RETURNING id`,
        [permitId, byResident ? 'Permit withdrawn by the holder' : 'Permit cancelled by the council']);
      return r.rowCount || 0;
    });

    const owed = Number(row.paid || 0);
    await this.permits.logPermitEvent(council, user, permitId,
      byResident ? 'parking_withdrawn' : 'parking_cancelled',
      `${row.typeName} ${row.displayCode} ${byResident ? 'withdrawn by the holder' : 'cancelled'}. ${wording}`
      + (ended ? ` ${ended} vehicle link${ended === 1 ? '' : 's'} ended, so the vehicle is free for another permit.` : '')
      + (owed > 0.005 ? ` ${this.money(owed)} has been paid and is not refunded automatically.` : ''));

    return {
      id: permitId, cancelled: true, vehiclesReleased: ended,
      /* SAID BACK, because a fee already taken is the one consequence neither
         screen can work out for itself and the one the holder will ring about. */
      paidToRefund: owed,
      note: owed > 0.005
        ? `${this.money(owed)} has already been paid on this permit. Cancelling does not refund it: refund it from the payments register if the council has decided to.`
        : null,
    };
  }

  /**
   * AMEND AN APPLICATION THE COUNCIL IS STILL ASSESSING.
   *
   * The declared facts, not the permit: the area, how many off-street spaces
   * the property has, when a lease runs to, and the concession. Those four are
   * what the assessment relied on, and all four are things an applicant gets
   * wrong or an officer is corrected about over the counter.
   *
   * THE VEHICLE IS NOT HERE. It has `changeVehicle`, which ends the old link
   * and dates the new one, and routing it through an "amend" that overwrote a
   * field would quietly destroy the history that answers a contested
   * infringement. Two acts, two methods.
   *
   * CHANGING THE AREA RE-PRICES THE PERMIT, because the fee tier and the
   * household entitlement are both per area. So an area change is refused once
   * anything has been paid: re-pricing a permit somebody has already paid for
   * would leave the council holding either a debt or a credit that nothing in
   * the register explains. Everything else is amendable at any point before
   * the permit is issued.
   */
  async amend(council: string, user: string | null, permitId: string, dto: any = {}) {
    const row = (await this.tenant.query<any>(council,
      `SELECT pp.permit_id, pp.area_id AS "areaId", pp.property_id AS "propertyId",
              pp.permit_type_id AS "permitTypeId", pp.household_seq AS "householdSeq",
              pp.concession, pp.verification_id AS "verificationId",
              p.status, p.applicant_customer_id AS "customerId", t.name AS "typeName",
              (SELECT COALESCE(sum(pf.amount), 0) FROM property.permit_fee pf
                WHERE pf.permit_id = pp.permit_id AND pf.paid_date IS NOT NULL)::numeric AS paid
         FROM property.parking_permit pp
         JOIN property.permit p ON p.id = pp.permit_id
         JOIN property.permit_type t ON t.id = pp.permit_type_id
        WHERE pp.permit_id = $1`, [permitId]))[0];
    if (!row) throw new NotFoundException('That is not a parking permit.');
    if (!['lodged', 'under_review', 'approved'].includes(row.status)) {
      throw new ConflictException(
        row.status === 'cancelled' || row.status === 'refused'
          ? `This application is ${row.status}, so there is nothing to amend.`
          : 'This permit has been issued. Change the vehicle, suspend it or cancel it: the application it was issued from is now a record of what was decided.');
    }

    const changes: string[] = [];
    const paid = Number(row.paid || 0);

    // ---- THE AREA, and the re-pricing it forces ---------------------------
    let areaId = row.areaId;
    if (dto.areaId !== undefined && String(dto.areaId || '') !== String(row.areaId || '')) {
      if (paid > 0.005) {
        throw new ConflictException(
          `${this.money(paid)} has been paid on this application, and the area decides both the entitlement and the price. Refund it first, or cancel this application and lodge the right one.`);
      }
      const areas = await this.parking.areasForProperty(council, row.propertyId);
      const ok = areas.candidates.find((x) => x.areaId === dto.areaId);
      if (!ok) {
        throw new BadRequestException('That parking area is not one this property is in, so a permit for it could not be issued.');
      }
      areaId = ok.areaId;
      changes.push(`area to ${ok.name}`);
    }

    // ---- THE DECLARED FACTS the assessment relied on ----------------------
    const offstreet = dto.offstreetSpaces === undefined ? undefined : this.intOrNull(dto.offstreetSpaces);
    const leaseEnd = dto.leaseEndDate === undefined ? undefined : (this.trim(dto.leaseEndDate) || null);
    const concession = dto.concession === undefined ? undefined : dto.concession === true;
    if (offstreet !== undefined) changes.push(`off-street spaces to ${offstreet ?? 'not stated'}`);
    if (leaseEnd !== undefined) changes.push(`lease end to ${leaseEnd ? this.longDate(leaseEnd) : 'not stated'}`);
    if (concession !== undefined && concession !== row.concession) changes.push(concession ? 'concession applied' : 'concession removed');
    if (!changes.length) return { id: permitId, changed: false, changes: [] };

    /* ---- RE-ASSESS BEFORE WRITING ------------------------------------
       The amended facts have to still produce an eligible application, or a
       council would be able to edit a permit into a state it could never have
       been lodged in. The same assessment the resident's form runs, so the
       counter cannot reach an answer the app would have refused. */
    const el = await this.assess(council, {
      customerId: row.customerId, propertyId: row.propertyId, permitTypeId: row.permitTypeId,
      areaId,
      offstreetSpaces: offstreet === undefined ? null : offstreet,
      leaseEndDate: leaseEnd === undefined ? null : leaseEnd,
      concession: concession === undefined ? row.concession : concession,
    });
    /* `held` counts this permit itself, so an amendment is judged against the
       household's OTHER permits rather than against a maximum this one has
       already consumed. Without this an amendment to the only permit at an
       address with a maximum of one would always refuse. */
    const blocking = el.reasons.filter((r) => !/already holds|maximum/i.test(r));
    if (blocking.length) throw new BadRequestException(blocking.join(' '));

    const fee = await this.parking.feeFor(council, row.permitTypeId, row.householdSeq,
      concession === undefined ? row.concession : concession);

    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.parking_permit
            SET area_id = $2, concession = $3, updated_at = now()
          WHERE permit_id = $1`,
        [permitId, areaId, concession === undefined ? row.concession : concession]);
      if (row.verificationId && (offstreet !== undefined || leaseEnd !== undefined)) {
        /* COALESCE, so amending one of the two does not blank the other. The
           rule this product writes down about drafts applies hardest here,
           because the thing being edited is somebody's application. */
        await c.query(
          `UPDATE property.parking_verification
              SET offstreet_spaces = COALESCE($2, offstreet_spaces),
                  lease_end_date   = COALESCE($3, lease_end_date)
            WHERE id = $1`,
          [row.verificationId, offstreet ?? null, leaseEnd ?? null]);
      }
      /* The price follows the facts. Replaced rather than added to, exactly as
         it is on lodgement, so a permit never carries two fee rows. */
      if (paid < 0.005) {
        await c.query(`DELETE FROM property.permit_fee WHERE permit_id = $1`, [permitId]);
        if (fee.amount > 0) {
          await c.query(
            `INSERT INTO property.permit_fee (permit_id, description, amount, gl_account_code)
             VALUES ($1,$2,$3,$4)`,
            [permitId, fee.label || 'Parking permit fee', fee.amount, fee.glAccount]);
        }
        await c.query(`UPDATE property.permit SET fee_total = $2, updated_at = now() WHERE id = $1`,
          [permitId, fee.amount]);
      }
    });

    await this.permits.logPermitEvent(council, user, permitId, 'parking_amended',
      `Application amended: ${changes.join(', ')}.`
      + (paid < 0.005 && fee.amount > 0 ? ` Fee now ${this.money(fee.amount)}${fee.label ? ` (${fee.label})` : ''}.` : ''));

    return { id: permitId, changed: true, changes, fee: paid < 0.005 ? fee : null };
  }

  /**
   * Suspend a permit without cancelling it.
   *
   * Published conditions say a resident "is not entitled to use their permit
   * if a parking space within the premises becomes available", which is a
   * statement about USE and not about the permit having been wrongly issued.
   * Cancelling it would say the council was mistaken; suspending says the
   * circumstances changed, which is both true and reversible.
   */
  async suspend(council: string, user: string | null, permitId: string, dto: any) {
    const reason = this.trim(dto?.reason);
    if (!reason) throw new BadRequestException('Say why the permit is suspended. The holder is shown this sentence.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.parking_permit SET suspended_at = now(), suspended_reason = $2
          WHERE permit_id = $1 AND suspended_at IS NULL RETURNING permit_id`, [permitId, reason]);
      if (!r.rowCount) throw new ConflictException('That permit is already suspended, or is not a parking permit.');
      await this.permits.logPermitEvent(council, user, permitId, 'parking_suspended', reason);
      return { suspended: true };
    });
  }

  async unsuspend(council: string, user: string | null, permitId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.parking_permit SET suspended_at = NULL, suspended_reason = NULL
          WHERE permit_id = $1 AND suspended_at IS NOT NULL RETURNING permit_id`, [permitId]);
      if (!r.rowCount) throw new ConflictException('That permit is not suspended.');
      await this.permits.logPermitEvent(council, user, permitId, 'parking_unsuspended', 'Suspension lifted.');
      return { suspended: false };
    });
  }

  /**
   * DELETE A PARKING PERMIT OUTRIGHT.
   *
   * ==========================================================================
   * DELETING AND CANCELLING ARE NOT THE SAME THING, AND THE DIFFERENCE IS THE
   * WHOLE DESIGN OF THIS METHOD
   * ==========================================================================
   * CANCELLING says the permit existed and has stopped: the record of the
   * council's decision survives, the plate check answers correctly, the money
   * stays on the file. That is right for a permit that was issued.
   *
   * DELETING says it never happened, and there is exactly one case where that
   * is the truth: an application keyed against the wrong customer, the wrong
   * property or twice over, caught before it became anything. A register with
   * half a dozen of those in it is a register an officer stops trusting, and
   * cancelling them leaves them in the list forever wearing a status that says
   * a council decided something it never decided.
   *
   * ---- THE THREE THINGS IT REFUSES ---------------------------------------
   * Each one is a case where deleting would destroy a fact the council has to
   * be able to produce, and each refusal says what to do instead:
   *
   *   1. MONEY RECEIVED. A permit a resident paid for is the council's record
   *      of taking their money. Deleting it leaves a payment in the ledger
   *      pointing at nothing.
   *   2. AN OFFICER CHECKED A PLATE AGAINST IT. That check is evidence in a
   *      contested infringement and it names this permit.
   *   3. IT WAS ISSUED, OR IS STILL CURRENT. Something was granted to
   *      somebody. The register has to go on saying so.
   *
   * ---- AND WHAT SURVIVES ANYWAY -------------------------------------------
   * `property.permit` and `property.parking_permit` are both under the audit
   * trigger from 0317, so the deletion lands in audit.audit_log with the whole
   * row, the officer and the time. "Deleted" here means gone from every screen
   * and every count, not gone from the record of what this council's staff did.
   */
  async deletePermit(council: string, user: string | null, permitId: string, dto: any = {}) {
    const reason = this.trim(dto?.reason);
    if (!reason) {
      throw new BadRequestException('Say why this permit is being deleted. It is removed from the register entirely, so the reason is the only thing that explains the gap.');
    }
    const row = (await this.tenant.query<any>(council,
      `SELECT pp.permit_id AS "permitId", pp.display_code AS "displayCode", p.status,
              p.permit_number AS "permitNumber", p.issued_date AS "issuedDate",
              t.name AS "typeName",
              (SELECT COALESCE(sum(pf.amount), 0) FROM property.permit_fee pf
                WHERE pf.permit_id = pp.permit_id AND pf.paid_date IS NOT NULL)::numeric AS paid,
              (SELECT count(*)::int FROM property.parking_check ch
                WHERE ch.permit_id = pp.permit_id) AS checks
         FROM property.parking_permit pp
         JOIN property.permit p ON p.id = pp.permit_id
         JOIN property.permit_type t ON t.id = pp.permit_type_id
        WHERE pp.permit_id = $1`, [permitId]))[0];
    if (!row) throw new NotFoundException('That is not a parking permit.');

    if (Number(row.paid) > 0.005) {
      throw new ConflictException(
        `${this.money(Number(row.paid))} has been received on ${row.permitNumber}, so it is the council's record of taking a resident's money and cannot be deleted. Cancel it instead, which keeps the record and the payment, and refund from the payments register if the council has decided to.`);
    }
    if (Number(row.checks) > 0) {
      throw new ConflictException(
        `An officer has checked a registration against ${row.permitNumber} ${row.checks === 1 ? 'once' : `${row.checks} times`}, and those checks are evidence in a contested infringement. Cancel it instead, which keeps both.`);
    }
    if (row.issuedDate || ENFORCEABLE.includes(row.status)) {
      throw new ConflictException(
        `${row.permitNumber} was issued to somebody, so the register has to go on saying so. Cancel it instead: that stops it being valid at the kerb and keeps the record of what the council granted.`);
    }

    return this.tenant.withUser(council, user, async (c) => {
      await this.permits.logPermitEvent(council, user, permitId, 'parking_deleted',
        `${row.typeName} ${row.displayCode} deleted from the register. ${reason}`);
      /* THE PERMIT ROW, and everything hanging off it by cascade: the parking
         half, the vehicle links, the fee lines and the event history. The
         audit trigger fires per row on the way out, so the trail holds each of
         them rather than only the one this statement names. */
      const r = await c.query(`DELETE FROM property.permit WHERE id = $1`, [permitId]);
      if (!r.rowCount) throw new NotFoundException('That is not a parking permit.');
      return {
        deleted: true,
        permitNumber: row.permitNumber,
        displayCode: row.displayCode,
        note: `${row.permitNumber} has been removed from the register. It is kept in the audit trail with your name, the time and the reason you gave.`,
      };
    });
  }

  // ===========================================================================
  // 5b. REPLACING A PERMIT THAT HAS BEEN LOST
  // ===========================================================================

  /** The five reasons a permit gets printed again, and what each is called on
   *  the screen. A category rather than free text because a council reports on
   *  this: a scheme where a third of permits are "not delivered" has a problem
   *  with its post, and "lost" would hide it. */
  private static readonly REPLACE_REASONS: Record<string, string> = {
    lost: 'Lost',
    stolen: 'Stolen',
    damaged: 'Damaged or unreadable',
    not_delivered: 'Never arrived',
    council_error: 'The council printed it wrongly',
  };

  /**
   * What it would cost this holder to have their permit printed again, worked
   * out BEFORE anybody commits to it. The resident sees the number and the
   * reason for it on the same screen as the button.
   *
   * A council error is quoted at nil without an officer having to remember to
   * waive it: a resident is not charged for the council's own mistake, and
   * leaving that to a tick box means somebody is charged the day the tick box
   * is forgotten.
   */
  async replacementQuote(council: string, permitId: string, reason: string, customerId?: string | null): Promise<{
    permitId: string; displayCode: string; typeName: string; reason: string; reasonLabel: string;
    amount: number; label: string | null; configured: boolean; replacementSeq: number; allowed: boolean; refusal: string | null;
  }> {
    const key = String(reason || '').trim();
    if (!ParkingPermitService.REPLACE_REASONS[key]) {
      throw new BadRequestException(
        `Say why the permit has to be printed again: ${Object.keys(ParkingPermitService.REPLACE_REASONS).join(', ')}.`);
    }
    const row = (await this.tenant.query<any>(council,
      `SELECT pp.permit_id AS "permitId", pp.display_code AS "displayCode", pp.concession,
              pp.permit_type_id AS "permitTypeId", pp.replacement_seq AS "replacementSeq",
              pp.suspended_at AS "suspendedAt", p.status, p.expiry_date AS "expiryDate",
              p.applicant_customer_id AS "applicantId", t.name AS "typeName", pt.kind,
              pt.issues_physical AS "issuesPhysical"
         FROM property.parking_permit pp
         JOIN property.permit p ON p.id = pp.permit_id
         JOIN property.permit_type t ON t.id = pp.permit_type_id
         JOIN property.parking_type pt ON pt.permit_type_id = pp.permit_type_id
        WHERE pp.permit_id = $1`, [permitId]))[0];
    if (!row) throw new NotFoundException('That is not a parking permit.');
    /* THE RESIDENT'S OWN PERMIT AND NOBODY ELSE'S. The portal passes the
       signed-in customer and this is where it is enforced, so a resident who
       types another permit's id is refused by the same sentence as a permit
       that does not exist rather than learning that it does. */
    if (customerId && String(row.applicantId || '') !== String(customerId)) {
      throw new NotFoundException('That is not a parking permit.');
    }

    let refusal: string | null = null;
    /* ---- THERE HAS TO BE SOMETHING TO REPRINT -------------------------
       Checked FIRST, before the dates and the status, because it is the
       strongest of the refusals: on a record-only scheme there is no article
       and the question does not arise. The resident app does not draw the
       button at all in that case; this is the fence behind it. */
    if (row.issuesPhysical !== true) {
      refusal = 'This council does not post a permit for the windscreen: the permit is the record, and a parking officer confirms it from the registration number. There is nothing to replace.';
    } else if (!ENFORCEABLE.includes(row.status)) {
      refusal = row.status === 'lodged'
        ? 'This permit has not been issued yet, so there is nothing to replace. The council will send it once it is issued.'
        : 'This permit is not current, so a replacement would be valid for nothing.';
    } else if (row.expiryDate && String(row.expiryDate).slice(0, 10) < new Date().toISOString().slice(0, 10)) {
      refusal = 'This permit has expired. Renewing it costs the same as a replacement and lasts a year, so apply again rather than paying to reprint it.';
    } else if (row.kind === 'visitor') {
      /* A VISITOR BOOK IS NOT A PERMIT ON A WINDSCREEN. Its days are records in
         this system and a resident activates them from the app; there is no
         printed article to lose, and charging to replace one would be charging
         for nothing. */
      refusal = 'Visitor parking days are held in your account rather than on a printed permit, so there is nothing to replace. Open the permit to see the days you have left.';
    } else if (Number(row.replacementSeq) >= 99) {
      refusal = 'This permit has been replaced as many times as the register can record. Please contact the council.';
    }

    const free = key === 'council_error';
    const fee = free
      ? { amount: 0, label: 'No charge: the council printed the permit wrongly.', glAccount: '4400', configured: true }
      : await this.parking.replacementFee(council, row.permitTypeId, row.concession === true);
    return {
      permitId: row.permitId, displayCode: row.displayCode, typeName: row.typeName,
      reason: key, reasonLabel: ParkingPermitService.REPLACE_REASONS[key],
      amount: Number(fee.amount || 0), label: fee.label, configured: fee.configured,
      replacementSeq: Number(row.replacementSeq || 0),
      allowed: refusal === null, refusal,
    };
  }

  /**
   * Print the permit again.
   *
   * WHAT CHANGES AND WHAT DOES NOT, which is the whole design of this:
   *   • the DISPLAY CODE does not change. It is on infringement notices, in
   *     officers' notes and in the permit register, and a permit whose public
   *     identifier moved because a sticker was reprinted would break all three.
   *   • the CHECK CODE does. The lost permit is a piece of paper somebody else
   *     now holds, and the code printed on it is what validates the permit when
   *     an officer has no signal. A replacement that left it alone would be a
   *     replacement that replaced nothing.
   *   • the replacement sequence goes up, so the printing on a windscreen can
   *     be told from the one that superseded it.
   *   • the dates, the area, the vehicle and the entitlement are untouched. A
   *     resident who lost their permit has not bought another year.
   *
   * The fee is added to the permit rather than taken here, so it is paid
   * through the same route, receipted into the same register and chased by the
   * same report as every other permit fee in this product.
   */
  async replace(council: string, user: string | null, permitId: string, dto: any = {}, customerId?: string | null) {
    const quote = await this.replacementQuote(council, permitId, String(dto?.reason || ''), customerId);
    if (!quote.allowed) throw new ConflictException(quote.refusal || 'This permit cannot be replaced.');

    /* A STAFF WAIVER IS A DECISION SOMEBODY SIGNS, so it needs a sentence. A
       resident cannot waive their own fee, which is why the portal does not
       pass these at all and why they are read from the officer's request. */
    const waive = customerId ? false : dto?.waiveFee === true;
    const waiveReason = waive ? this.trim(dto?.waiveReason) : null;
    if (waive && !waiveReason) {
      throw new BadRequestException('Say why the replacement fee is waived. A waiver nobody explained is one nobody can answer for.');
    }
    const amount = waive ? 0 : quote.amount;
    const note = this.trim(dto?.note);

    return this.tenant.withUser(council, user, async (c) => {
      const code = this.sixDigits();
      const up = await c.query(
        `UPDATE property.parking_permit
            SET replacement_seq = replacement_seq + 1, check_code = $2, updated_at = now()
          WHERE permit_id = $1 AND replacement_seq = $3
          RETURNING replacement_seq AS seq`, [permitId, code, quote.replacementSeq]);
      /* THE SEQUENCE IS THE LOCK. Two officers pressing Replace on one permit
         at the same moment would otherwise write two rows with one sequence and
         charge the resident twice; the second update matches nothing and the
         second officer is told to look again. */
      if (!up.rowCount) {
        throw new ConflictException('This permit has just been replaced by somebody else. Open it again to see the current printing.');
      }
      const seq = Number(up.rows[0].seq);
      await c.query(
        `INSERT INTO property.parking_permit_replacement
           (permit_id, seq, reason, note, fee_amount, fee_waived, waive_reason, requested_by_customer, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [permitId, seq, quote.reason, note, amount, waive, waiveReason,
          customerId || null, user || null]);

      if (amount > 0) {
        await c.query(
          `INSERT INTO property.permit_fee (permit_id, description, amount, gl_account_code)
           VALUES ($1,$2,$3,$4)`,
          [permitId,
            quote.label || `Replacement ${quote.typeName}, printing ${seq}`,
            amount, '4400']);
        /* RECOMPUTED FROM THE ROWS rather than added to the stored total, so a
           permit whose fee rows and whose total ever disagreed is corrected by
           the next thing that touches it instead of drifting further. */
        await c.query(
          `UPDATE property.permit SET fee_total = (
             SELECT COALESCE(sum(amount), 0) FROM property.permit_fee WHERE permit_id = $1
           ), updated_at = now() WHERE id = $1`, [permitId]);
      }

      await this.permits.logPermitEvent(council, user, permitId, 'parking_replaced',
        `${quote.displayCode} printed again (printing ${seq}). Reason: ${quote.reasonLabel}.`
        + `${note ? ` ${note}` : ''}`
        + ` ${amount > 0 ? `Fee ${this.money(amount)}.` : waive ? `Fee waived: ${waiveReason}` : 'No fee.'}`
        + ' The check code on the old permit no longer validates it.');

      return {
        replaced: true, displayCode: quote.displayCode, replacementSeq: seq,
        reason: quote.reason, reasonLabel: quote.reasonLabel,
        feeAmount: amount, feeWaived: waive,
        /* The new code goes back to whoever asked, because the point of asking
           was to be given it. The resident's own permit screen reads it from
           their own permit; an officer at the counter reads it here to write on
           what they are handing over. */
        checkCode: code,
      };
    });
  }

  /** Every printing of this permit, newest first, for the staff screen and for
   *  the question a council gets asked: why was this resident charged twice. */
  async replacements(council: string, permitId: string, customerId?: string | null) {
    if (customerId) {
      const own = (await this.tenant.query<any>(council,
        `SELECT 1 FROM property.permit WHERE id = $1 AND applicant_customer_id = $2`, [permitId, customerId]))[0];
      if (!own) throw new NotFoundException('That is not a parking permit.');
    }
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.seq, r.reason, r.note, r.fee_amount AS "feeAmount",
              r.fee_waived AS "feeWaived", r.waive_reason AS "waiveReason",
              r.created_at AS "createdAt", r.created_by AS "createdBy",
              (r.requested_by_customer IS NOT NULL) AS "byResident"
         FROM property.parking_permit_replacement r
        WHERE r.permit_id = $1 ORDER BY r.seq DESC`, [permitId]);
    return rows.map((r) => ({
      ...r,
      reasonLabel: ParkingPermitService.REPLACE_REASONS[r.reason] || r.reason,
    }));
  }

  /**
   * CONFIRM A PERMIT FROM THE CODE PRINTED ON IT, which is what the check code
   * has been for since the schema was written and what nothing until now read.
   *
   * The officer's ordinary check is by PLATE and is the one to use: it needs no
   * cooperation from the driver and it answers the question enforcement asks.
   * This is the other case, the one an officer meets in a street with no
   * signal or at a counter: a resident holds up a permit, and the question is
   * whether the paper is this council's and current.
   *
   * It answers in ONE SENTENCE and reveals nothing the permit itself does not
   * already show. No name, no address, no customer: a code typed off a
   * windscreen must not become a way to find out who lives where.
   */
  async checkCode(council: string, user: string | null, dto: { displayCode?: string; code?: string }) {
    const display = this.trim(dto?.displayCode);
    const code = this.trim(dto?.code);
    if (!display || !code) throw new BadRequestException('Enter both the permit code and the check number printed on it.');
    const row = (await this.tenant.query<any>(council,
      `SELECT pp.permit_id AS "permitId", pp.display_code AS "displayCode", pp.check_code AS "checkCode",
              pp.replacement_seq AS "replacementSeq", pp.suspended_at AS "suspendedAt",
              pp.suspended_reason AS "suspendedReason",
              p.status, p.start_date AS "startDate", p.expiry_date AS "expiryDate",
              t.name AS "typeName", a.name AS "areaName",
              (SELECT v.plate FROM property.parking_permit_vehicle pv
                 JOIN property.parking_vehicle v ON v.id = pv.vehicle_id
                WHERE pv.permit_id = pp.permit_id AND pv.valid_to IS NULL LIMIT 1) AS plate
         FROM property.parking_permit pp
         JOIN property.permit p ON p.id = pp.permit_id
         JOIN property.permit_type t ON t.id = pp.permit_type_id
         LEFT JOIN property.parking_area a ON a.id = pp.area_id
        WHERE upper(pp.display_code) = upper($1)`, [display]))[0];

    /* ONE ANSWER FOR A WRONG CODE AND FOR A PERMIT THAT DOES NOT EXIST. Two
       answers would make this a way to find out which permit codes are real,
       and the codes are printed on windscreens. */
    const matched = !!row && this.sameHash(String(row.checkCode), String(code));
    if (!matched) {
      return {
        valid: false,
        detail: 'That permit code and check number do not go together. Check both, or look the plate up instead.',
      };
    }

    const today = new Date().toISOString().slice(0, 10);
    const expired = !!row.expiryDate && String(row.expiryDate).slice(0, 10) < today;
    const current = ENFORCEABLE.includes(row.status) && !row.suspendedAt && !expired;
    const outcome = current ? 'valid' : row.suspendedAt ? 'suspended' : expired ? 'expired' : 'not_found';
    const detail = !current
      ? (row.suspendedAt
          ? `${row.typeName} ${row.displayCode} is this council's permit, but it is SUSPENDED. ${row.suspendedReason || ''}`.trim()
          : expired
            ? `${row.typeName} ${row.displayCode} is this council's permit and it EXPIRED on ${this.longDate(row.expiryDate)}.`
            : `${row.typeName} ${row.displayCode} is this council's permit but it is not current.`)
      : `${row.typeName} ${row.displayCode} is current for ${row.areaName || 'this council'}`
        + `${row.plate ? `, on ${row.plate}` : ''}`
        + `${row.expiryDate ? `, to ${this.longDate(row.expiryDate)}` : ''}.`
        + `${Number(row.replacementSeq || 0) > 0 ? ` This is printing ${row.replacementSeq}: an earlier printing of the same permit does not validate.` : ''}`;
    await this.logCodeCheck(council, user, row, outcome, detail);
    return {
      valid: true,
      current,
      permitId: row.permitId,
      displayCode: row.displayCode,
      typeName: row.typeName,
      areaName: row.areaName,
      plate: row.plate || null,
      printing: Number(row.replacementSeq || 0),
      startDate: row.startDate, expiryDate: row.expiryDate,
      detail,
    };
  }

  /**
   * A code check that FOUND the permit goes in the same register as a plate
   * check, because a contested infringement asks the same question of both:
   * what was the officer shown, and when.
   *
   * A check that found nothing is NOT written. The register is keyed on a plate
   * and a failed code check has none: there is no permit, so there is no plate,
   * and a row carrying a permit code in the plate column would corrupt the one
   * register an infringement is defended from. The control on guessing is that
   * the route is staff-only and needs the display code as well as the number.
   */
  private async logCodeCheck(council: string, user: string | null, row: any, outcome: string, detail: string) {
    try {
      await this.tenant.withUser(council, user, async (c) => {
        const plate = row?.plate ? String(row.plate).toUpperCase() : null;
        if (!plate) return;
        await c.query(
          `INSERT INTO property.parking_check
             (plate, plate_key, plate_state, area_id, checked_by, outcome, detail, permit_id)
           VALUES ($1,$2,$3,NULL,$4,$5,$6,$7)`,
          [plate, plateKey(plate), null, user, outcome,
            `Confirmed from the check number printed on the permit, not from the plate. ${detail}`,
            row.permitId]);
      });
    } catch {
      /* The register is evidence, not a gate: an officer standing in a street
         must still be told whether the permit is real when the logging fails. */
    }
  }

  // ===========================================================================
  // 6. VISITOR DAY PASSES
  // ===========================================================================

  /** What the resident has left, and what they have used. */
  async visitorBalance(council: string, propertyId: string) {
    const period = this.financialYear();
    const books = await this.tenant.query<any>(council,
      `SELECT b.id, b.passes, b.period_label AS "periodLabel", b.period_start AS "periodStart",
              b.period_end AS "periodEnd", b.area_id AS "areaId", a.name AS "areaName",
              p.permit_number AS "permitNumber", p.status,
              (SELECT count(*)::int FROM property.parking_visitor_day d
                WHERE d.book_id = b.id AND d.cancelled_at IS NULL) AS used
         FROM property.parking_visitor_book b
         JOIN property.permit p ON p.id = b.permit_id
         LEFT JOIN property.parking_area a ON a.id = b.area_id
        WHERE b.property_id = $1 AND b.period_start = $2 AND p.status IN ('active','issued')
        ORDER BY b.created_at`, [propertyId, period.start]);
    const bought = books.reduce((n, b) => n + Number(b.passes), 0);
    const used = books.reduce((n, b) => n + Number(b.used), 0);

    /* ---- THE YEARLY CEILING IS ON THE PROPERTY, NOT ON THE BASKET --------
       A scheme allows twenty-five visitor days a year per property, and sells
       them in lots of five, ten and twenty-five. Those are two different
       numbers and the module used to hold only the first: a resident who
       bought a lot of twenty-five and then another lot of twenty-five had
       fifty days, because the count was against the books they had bought
       rather than against what they are entitled to.

       So the allowance is the SMALLER of what they bought and what the
       council allows, and the screen is told both, because "you have 25 left"
       and "you may use 25 this year and have bought 50" are different
       sentences and only the second one is true. */
    const [cap] = await this.tenant.query<any>(council,
      `SELECT max(pt.max_passes_per_year) AS "cap"
         FROM property.parking_visitor_book b
         JOIN property.parking_permit pp ON pp.permit_id = b.permit_id
         JOIN property.parking_type pt ON pt.permit_type_id = pp.permit_type_id
        WHERE b.property_id = $1 AND b.period_start = $2`, [propertyId, period.start]);
    const yearlyCap = cap?.cap == null ? null : Number(cap.cap);
    const allowance = yearlyCap == null ? bought : Math.min(bought, yearlyCap);

    /* The days themselves, which the resident's screen lists so they can give
       back one they booked for a day that has not arrived. It read `bal.days`
       and nothing ever returned one. */
    const days = books.length
      ? await this.tenant.query(council,
        `SELECT d.id, d.use_date AS "useDate", d.plate,
                d.activated_by_resident AS "activatedByResident", d.activated_at AS "activatedAt",
                (d.use_date > current_date) AS cancellable
           FROM property.parking_visitor_day d
          WHERE d.book_id = ANY($1) AND d.cancelled_at IS NULL
          ORDER BY d.use_date DESC
          LIMIT 200`, [books.map((b) => b.id)])
      : [];

    return {
      period: period.label, books, days,
      /* `passes` stays the allowance, because every caller means "how many may
         they use". `bought` is reported beside it so a council can see that a
         resident has paid for more than they are entitled to use. */
      passes: allowance, bought, yearlyCap, used,
      remaining: Math.max(0, allowance - used),
      capped: yearlyCap != null && bought > yearlyCap,
      capNote: yearlyCap != null && bought > yearlyCap
        ? `This property has bought ${bought} visitor days this period and may use ${yearlyCap}, which is the council's yearly limit for one address.`
        : null,
    };
  }

  /**
   * Activate one day.
   *
   * =========================================================================
   * THIS IS WHAT REPLACES THE SCRATCH CARD, AND THE DIFFERENCE IS ENFORCEMENT
   * =========================================================================
   * A scratched card tells a ranger that a date has been rubbed off. It does not
   * tell them the card belongs to that property, that it has not been
   * photocopied, or that the same card is not on two other cars in two other
   * streets. Councils live with that because the alternative used to be nothing.
   *
   * An activated day is a row. So the ranger's plate check answers it like any
   * other permit, the same pass cannot be on two cars because activating it
   * names one, a photocopy is worth nothing because the paper was never the
   * permit, and the quota is counted by the database rather than by the
   * resident's memory of how many they have scratched.
   *
   * ---- THE TWO LIMITS, AND WHY --------------------------------------------
   * NOT RETROSPECTIVE. A pass activated for yesterday is a pass activated after
   * the ticket, and allowing it would make the whole scheme a way of undoing
   * infringements. So the earliest date is today.
   *
   * NOT UNBOUNDED AHEAD. A resident who could activate twenty-five consecutive
   * days on the first of July has converted a visitor quota into a season
   * ticket for a car that lives there. Fourteen days is enough to plan a
   * weekend and not enough to park permanently.
   */
  async activateVisitorDay(council: string, user: string | null, dto: {
    propertyId: string; useDate: string; plate?: string | null; plateState?: string | null;
    byResident?: boolean;
  }) {
    const useDate = String(dto?.useDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(useDate)) throw new BadRequestException('Choose the date the pass is for.');
    const today = new Date().toISOString().slice(0, 10);
    if (useDate < today) {
      throw new BadRequestException(
        'A visitor pass cannot be activated for a day that has passed. A pass activated after the event would be a way of undoing a parking ticket, which is not what the council issues them for.');
    }
    const latest = new Date(Date.now() + ParkingService.VISITOR_DAYS_AHEAD * 24 * 3600 * 1000).toISOString().slice(0, 10);
    if (useDate > latest) {
      throw new BadRequestException(
        `A visitor pass can be activated up to ${ParkingService.VISITOR_DAYS_AHEAD} days ahead, so the latest is ${this.longDate(latest)}. The passes are for a visit that is happening rather than a space kept all year.`);
    }

    const bal = await this.visitorBalance(council, dto.propertyId);
    if (!bal.books.length) {
      throw new BadRequestException('There is no current visitor parking permit for this property, so there are no passes to activate.');
    }
    if (bal.remaining <= 0) {
      throw new ConflictException(
        `All ${bal.passes} visitor passes for ${bal.period} have been used. The council can tell you whether more are available.`);
    }

    const plate = this.trim(dto.plate);
    const key = plate ? plateKey(plate) : null;
    const state = plate ? this.plateState(dto.plateState) : null;

    return this.tenant.withUser(council, user, async (c) => {
      /* The first book with a pass left, oldest first, so a resident who bought
         five in July and twenty in September spends July's first. Nothing turns
         on it financially, and it is the order a person would expect. */
      for (const b of bal.books) {
        if (Number(b.used) >= Number(b.passes)) continue;
        const r = await c.query(
          `INSERT INTO property.parking_visitor_day
             (book_id, use_date, plate, plate_key, activated_by_resident, activated_by)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (book_id, use_date) WHERE cancelled_at IS NULL DO NOTHING
           RETURNING id`,
          [b.id, useDate, plate ? plate.toUpperCase() : null, key, dto.byResident !== false, user]);
        if (r.rowCount) {
          return {
            id: r.rows[0].id, useDate, plate: plate ? plate.toUpperCase() : null,
            areaName: b.areaName, remaining: bal.remaining - 1,
            /* SAID PLAINLY, because a resident who thinks this needs printing
               will print it, and a resident who thinks it does not will be
               wrong if the council runs it the other way. */
            note: plate
              ? `Active on ${this.longDate(useDate)} for ${plate.toUpperCase()} in ${b.areaName || 'the permit area'}. There is nothing to print: a parking officer checking the plate will see it.`
              : `Active on ${this.longDate(useDate)} in ${b.areaName || 'the permit area'} for any vehicle at this address. Adding the registration number makes it checkable by plate, which is what a parking officer looks up.`,
          };
        }
        /* The unique index refused it, which means this book already has that
           date. Try the next book: a resident with two books is entitled to two
           cars on one day. */
      }
      throw new ConflictException(
        `${this.longDate(useDate)} is already activated on every visitor permit this property holds. Each permit can cover one vehicle a day, so a second car on the same day needs a second permit.`);
    });
  }

  /**
   * Cancel an activated day and give the pass back.
   *
   * ONLY BEFORE THE DAY ITSELF, which is the line that keeps the quota honest.
   * A resident whose visitor cancelled in the morning has not used a pass. A
   * resident cancelling the evening after a day they parked all day has, and
   * allowing that would make the quota unlimited for anybody who remembered to
   * press the button.
   */
  async cancelVisitorDay(council: string, user: string | null, dayId: string, customerId?: string | null) {
    const d = (await this.tenant.query<any>(council,
      `SELECT d.id, d.use_date AS "useDate", d.cancelled_at AS "cancelledAt",
              b.property_id AS "propertyId", p.applicant_customer_id AS "customerId"
         FROM property.parking_visitor_day d
         JOIN property.parking_visitor_book b ON b.id = d.book_id
         JOIN property.permit p ON p.id = b.permit_id
        WHERE d.id = $1`, [dayId]))[0];
    if (!d) throw new NotFoundException('That visitor pass does not exist.');
    if (customerId && String(d.customerId) !== String(customerId)) {
      throw new ForbiddenException('That visitor pass is not on your permit.');
    }
    if (d.cancelledAt) return { cancelled: true, already: true };
    const today = new Date().toISOString().slice(0, 10);
    if (String(d.useDate).slice(0, 10) < today) {
      throw new ConflictException(
        'That day has passed, so the pass has been used and cannot be given back. A pass cancelled after the day it covered would make the yearly allowance unlimited for anybody who remembered to press the button.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.parking_visitor_day SET cancelled_at = now() WHERE id = $1`, [dayId]);
      return { cancelled: true, already: false };
    });
  }

  // ===========================================================================
  // 7. THE RANGER'S PLATE CHECK
  // ===========================================================================

  /**
   * IS THIS PLATE COVERED, HERE, NOW.
   *
   * =========================================================================
   * WHAT THIS DELIBERATELY DOES NOT TELL THE OFFICER
   * =========================================================================
   * It answers the enforcement question and nothing else. No resident's name, no
   * address, no phone number, no other permits they hold, no history of the
   * household. A parking officer standing at a kerb needs to know whether to
   * write a ticket; they do not need to know who lives at number 12, and a
   * product that handed it over would be making every officer's phone a lookup
   * tool for a resident's home address.
   *
   * What comes back is: valid or not, why not, which area the permit is for,
   * what the permit's public display code is (so it can go on an infringement
   * and be quoted back), and the make and colour of the vehicle the permit was
   * issued against. That last one is the useful one and it is not personal
   * information: an officer looking at a white van with a permit issued to a red
   * hatchback has found the thing enforcement is actually for.
   *
   * ---- EVERY CHECK IS WRITTEN DOWN ---------------------------------------
   * With the ANSWER, not just the question. A contested infringement turns on
   * what the officer was shown, and the permit may have changed since: a permit
   * cancelled next week must not make last Tuesday's screen have said something
   * else. See parking_check.
   *
   * ---- THE AREA ARGUMENT -------------------------------------------------
   * A permit is valid in ONE area. An officer who does not say where they are
   * gets "valid, in area X" and has to decide whether X is where they are
   * standing; an officer who does gets a straight yes or no. Both are supported
   * because a handheld without a map still has to work, and the difference is
   * made obvious in the answer rather than hidden.
   */
  async checkPlate(council: string, user: string | null, dto: { plate: string; areaId?: string | null; state?: string | null }) {
    const raw = this.trim(dto?.plate);
    if (!raw) throw new BadRequestException('Enter a registration number.');
    const key = plateKey(raw);
    if (!key) throw new BadRequestException('That registration number has no letters or numbers in it.');
    const areaId = this.trim(dto?.areaId);
    const today = new Date().toISOString().slice(0, 10);

    /* ONE QUERY FOR THE PERMITS, and the officer is waiting at the kerb on
       mobile data, so the indexes this runs on are named in migration 0312 as
       the only ones in it that are about response time rather than correctness. */
    const permits = await this.tenant.query<any>(council,
      `SELECT p.id AS "permitId", p.status, p.expiry_date AS "expiryDate", p.start_date AS "startDate",
              pp.display_code AS "displayCode", pp.suspended_at AS "suspendedAt",
              pp.suspended_reason AS "suspendedReason",
              pp.area_id AS "areaId", a.name AS "areaName", a.sign_text AS "signText",
              t.name AS "typeName", pt.kind,
              v.plate, v.plate_state AS "plateState", v.make, v.model, v.colour,
              pv.valid_from AS "vehicleFrom", pv.valid_to AS "vehicleTo"
         FROM property.parking_vehicle v
         JOIN property.parking_permit_vehicle pv ON pv.vehicle_id = v.id AND pv.valid_to IS NULL
         JOIN property.permit p ON p.id = pv.permit_id
         JOIN property.parking_permit pp ON pp.permit_id = p.id
         JOIN property.permit_type t ON t.id = pp.permit_type_id
         JOIN property.parking_type pt ON pt.permit_type_id = pp.permit_type_id
         LEFT JOIN property.parking_area a ON a.id = pp.area_id
        WHERE v.plate_key = $1
        ORDER BY p.expiry_date DESC NULLS LAST`, [key]);

    /* AND THE VISITOR DAYS, which is the half a scratch-card scheme cannot
       answer at all. A day with no plate on it covers any vehicle at that
       address, so it is matched on the date alone and the answer says which of
       the two it was rather than pretending they are the same. */
    const days = await this.tenant.query<any>(council,
      `SELECT d.id, d.use_date AS "useDate", d.plate, d.plate_key AS "plateKey",
              b.area_id AS "areaId", a.name AS "areaName", a.sign_text AS "signText",
              p.permit_number AS "permitNumber", pp.display_code AS "displayCode"
         FROM property.parking_visitor_day d
         JOIN property.parking_visitor_book b ON b.id = d.book_id
         JOIN property.permit p ON p.id = b.permit_id
         LEFT JOIN property.parking_permit pp ON pp.permit_id = p.id
         LEFT JOIN property.parking_area a ON a.id = b.area_id
        WHERE d.cancelled_at IS NULL AND d.use_date = $2
          AND (d.plate_key = $1 OR d.plate_key IS NULL)
          AND p.status IN ('active','issued')
        ORDER BY (d.plate_key = $1) DESC
        LIMIT 5`, [key, today]);

    let outcome: 'valid' | 'valid_visitor' | 'wrong_area' | 'expired' | 'suspended' | 'not_found' = 'not_found';
    let detail = '';
    let answerPermitId: string | null = null;
    let answerDayId: string | null = null;
    let answer: any = null;

    /* THE ORDER OF THESE BRANCHES IS THE ORDER AN OFFICER NEEDS THEM IN. A
       plate with a valid permit is the common case and is answered first; the
       near-misses (wrong area, expired, suspended) are each named rather than
       all collapsing into "no permit", because a resident with an expired permit
       and a resident with no permit are different conversations and the ticket
       may be different too. */
    const inRange = (p: any) => (!p.startDate || String(p.startDate).slice(0, 10) <= today)
      && (!p.expiryDate || String(p.expiryDate).slice(0, 10) >= today);
    const live = permits.filter((p) => ENFORCEABLE.includes(p.status) && inRange(p) && !p.suspendedAt);

    const here = areaId ? live.filter((p) => String(p.areaId) === areaId) : live;
    if (here.length) {
      const p = here[0];
      outcome = 'valid'; answerPermitId = p.permitId;
      detail = `${p.typeName} ${p.displayCode} is current for ${p.plate} in ${p.areaName}`
        + `${p.expiryDate ? `, to ${this.longDate(p.expiryDate)}` : ''}.`
        + (areaId ? '' : ' Check the sign where the vehicle is parked says this area.');
      answer = this.rangerAnswer(p);
    } else if (live.length && areaId) {
      const p = live[0];
      outcome = 'wrong_area'; answerPermitId = p.permitId;
      detail = `${p.typeName} ${p.displayCode} is current for ${p.plate}, but for ${p.areaName}, not this area.`;
      answer = this.rangerAnswer(p);
    } else {
      const suspended = permits.find((p) => p.suspendedAt && ENFORCEABLE.includes(p.status));
      const expired = permits.find((p) => !inRange(p) || p.status === 'expired');
      if (suspended) {
        outcome = 'suspended'; answerPermitId = suspended.permitId;
        detail = `${suspended.typeName} ${suspended.displayCode} for ${suspended.plate} is SUSPENDED. ${suspended.suspendedReason || ''}`.trim();
        answer = this.rangerAnswer(suspended);
      } else if (expired) {
        outcome = 'expired'; answerPermitId = expired.permitId;
        detail = `${expired.typeName} ${expired.displayCode} for ${expired.plate} expired${expired.expiryDate ? ` on ${this.longDate(expired.expiryDate)}` : ''}.`;
        answer = this.rangerAnswer(expired);
      }
    }

    /* A VISITOR DAY CAN RESCUE A PLATE WITH NO PERMIT, and is checked after the
       permits because a resident permit is the stronger answer: an officer told
       "visitor pass" about a car that also holds a resident permit has been told
       the less useful of two true things. */
    if (outcome !== 'valid') {
      const day = days.find((d) => !areaId || String(d.areaId) === areaId);
      if (day) {
        outcome = 'valid_visitor'; answerDayId = day.id; answerPermitId = null;
        detail = day.plate
          ? `A visitor pass is active today for ${day.plate} in ${day.areaName}.`
          : `A visitor pass is active today in ${day.areaName} for any vehicle at the address it was issued to. It does not name a plate, so it cannot be matched to this vehicle.`;
        answer = {
          typeName: 'Visitor parking permit', displayCode: day.displayCode || day.permitNumber,
          areaName: day.areaName, signText: day.signText,
          plate: day.plate, make: null, model: null, colour: null,
          expiryDate: day.useDate, platedPass: !!day.plate,
        };
      } else if (days.length && areaId) {
        outcome = 'wrong_area';
        detail = `A visitor pass is active today for ${days[0].areaName}, not this area.`;
      }
    }

    if (outcome === 'not_found') {
      detail = `No current parking permit for ${raw.toUpperCase()}${areaId ? ' in this area' : ''}.`
        + (permits.length ? ' This vehicle has held one before.' : '');
    }

    /* THE CHECK IS RECORDED BEFORE THE ANSWER IS RETURNED, and it records the
       answer. Not after, and not best-effort: the log is the evidence, and a
       check that reached an officer's screen and not the log would be the one
       the defence asks about. */
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `INSERT INTO property.parking_check
           (plate, plate_key, plate_state, area_id, checked_by, outcome, detail, permit_id, visitor_day_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [raw.toUpperCase(), key, this.trim(dto.state), areaId, user, outcome, detail, answerPermitId, answerDayId]);
    });

    return {
      plate: raw.toUpperCase(), outcome, detail,
      valid: outcome === 'valid' || outcome === 'valid_visitor',
      permit: answer,
      /* Every area this plate holds a permit for, so an officer who did not say
         where they are can see at a glance whether any of them is plausible. */
      areas: live.map((p) => ({ areaId: p.areaId, areaName: p.areaName })),
      checkedAt: new Date().toISOString(),
    };
  }

  /** The ENFORCEMENT projection of a permit, built field by field from an
   *  explicit list. No name, no address, no customer id, no household, no other
   *  permits. A column added to the permit tables next year cannot reach an
   *  officer's handheld because somebody forgot this function. */
  private rangerAnswer(p: any) {
    return {
      typeName: p.typeName,
      displayCode: p.displayCode,
      areaName: p.areaName,
      signText: p.signText ?? null,
      /* The vehicle the permit was ISSUED against, which is the point: an
         officer looking at a white van with a permit for a red hatchback has
         found what enforcement is for. A make and a colour are facts about a
         car, not about a person. */
      plate: p.plate,
      plateState: p.plateState,
      make: p.make ?? null,
      model: p.model ?? null,
      colour: p.colour ?? null,
      startDate: p.startDate ?? null,
      expiryDate: p.expiryDate ?? null,
    };
  }

  /** The recent checks, for the register and for the contested infringement. */
  checkHistory(council: string, opts: { plate?: string; limit?: number } = {}) {
    const params: any[] = [];
    let where = '';
    if (opts.plate) { params.push(plateKey(opts.plate)); where = `WHERE ch.plate_key = $${params.length}`; }
    const lim = Math.max(1, Math.min(Number(opts.limit) || 100, LIST_CAP));
    return this.tenant.query(council,
      `SELECT ch.id, ch.plate, ch.plate_state AS "plateState", ch.checked_at AS "checkedAt",
              ch.outcome, ch.detail, a.name AS "areaName", u.display_name AS "checkedBy",
              p.permit_number AS "permitNumber"
         FROM property.parking_check ch
         LEFT JOIN property.parking_area a ON a.id = ch.area_id
         LEFT JOIN platform.app_user u ON u.id = ch.checked_by
         LEFT JOIN property.permit p ON p.id = ch.permit_id
        ${where}
        ORDER BY ch.checked_at DESC
        LIMIT ${lim}`, params);
  }

  /**
   * REMOVE A CHECK FROM THE REGISTER.
   *
   * ==========================================================================
   * WHY THIS NEEDED THINKING ABOUT RATHER THAN JUST ADDING
   * ==========================================================================
   * This register's whole argument is that it holds WHAT AN OFFICER WAS SHOWN
   * at the moment they looked, so a contested infringement is a record rather
   * than an argument. A register anybody can quietly tidy is a register an
   * infringement cannot be defended from, and the person with the strongest
   * motive to tidy it is the officer whose check is being questioned.
   *
   * So the row leaves the register an officer reads, and nothing is lost:
   *
   *   • `property.parking_check` is under the audit trigger from 0317, so the
   *     DELETE lands in audit.audit_log with the entire row in `old_data`,
   *     the user who did it and the time.
   *   • the REASON is written onto the row immediately before the delete, in
   *     the same transaction, so the audit trail holds it too. The audit log
   *     can say what was removed and who removed it; only this can say why.
   *   • the permission is `admin.config` and NOT `parking.enforce`. An officer
   *     at the kerb can create checks all day and cannot remove one, which is
   *     the separation that makes the register worth anything.
   *
   * A council that wants a check gone from the register entirely, audit and
   * all, is asking for something this product does not do and should not.
   */
  async deleteCheck(council: string, user: string | null, id: string, dto: any = {}) {
    const reason = this.trim(dto?.reason);
    if (!reason) {
      throw new BadRequestException(
        'Say why this check is being removed. The register is what a contested infringement is defended from, so a row leaving it without a reason is the one thing nobody can explain later.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const row = (await c.query(
        `SELECT ch.id, ch.plate, ch.checked_at AS "checkedAt", ch.outcome, ch.permit_id AS "permitId"
           FROM property.parking_check ch WHERE ch.id = $1`, [id])).rows[0];
      if (!row) throw new NotFoundException('That check is not in the register.');
      /* THE REASON FIRST, THEN THE DELETE, in that order and in one
         transaction. Reversed, the audit trail's DELETE row would carry a null
         reason and the reason would be an UPDATE to a row that no longer
         exists, which is a trail nobody can read back. */
      await c.query(
        `UPDATE property.parking_check SET removal_reason = $2 WHERE id = $1`, [id, reason]);
      await c.query(`DELETE FROM property.parking_check WHERE id = $1`, [id]);
      return {
        deleted: true,
        plate: row.plate,
        checkedAt: row.checkedAt,
        note:
          `The check on ${row.plate} has been removed from the register. It is kept in the audit trail with your name, `
          + 'the time and the reason you gave, so it can still be produced if an infringement is contested.',
      };
    });
  }

  // ===========================================================================
  // 7a. TELLING SOMEBODY BEFORE IT RUNS OUT
  // ===========================================================================

  /**
   * THE RENEWAL NOTICE, one month out.
   *
   * A council's own page typically says it "may" send a renewal reminder about
   * a month before a permit expires and that renewing is the resident's
   * responsibility. "May" is doing a lot of work in that sentence: a permit
   * that lapses without warning is a parking ticket outside the holder's own
   * house, and the council already knows the date.
   *
   * ---- WHY A MONTH, AND WHY IT IS A COLUMN AND NOT A CALCULATION ---------
   * A month is long enough to renew without rushing and short enough to still
   * be the thing the resident is thinking about. And the notice is RECORDED on
   * the permit, because a reminder that cannot remember it was sent is a
   * reminder that arrives every night for thirty nights, and nobody reads the
   * thirtieth.
   *
   * ---- WHAT IT SAYS ------------------------------------------------------
   * The date, the vehicle and what happens if they do nothing. A reminder that
   * says "your permit is expiring" and not which one, for which car, on what
   * date, is a reminder that produces a telephone call rather than a renewal.
   *
   * Run from the nightly sweep that already expires overdue permits, so a
   * council gets this without configuring anything.
   */
  async sendExpiryNotices(council: string, user: string | null, opts: { days?: number } = {}) {
    const days = Math.max(1, Math.min(Number(opts.days) || 30, 180));
    const due = await this.tenant.query<any>(council,
      `SELECT p.id, p.permit_number AS "permitNumber", p.expiry_date AS "expiryDate",
              p.applicant_customer_id AS "customerId",
              pp.display_code AS "displayCode", t.name AS "typeName",
              a.name AS "areaName",
              (SELECT string_agg(v.plate, ', ' ORDER BY v.plate)
                 FROM property.parking_permit_vehicle pv
                 JOIN property.parking_vehicle v ON v.id = pv.vehicle_id
                WHERE pv.permit_id = p.id AND pv.valid_to IS NULL) AS plates
         FROM property.parking_permit pp
         JOIN property.permit p ON p.id = pp.permit_id
         JOIN property.permit_type t ON t.id = pp.permit_type_id
         LEFT JOIN property.parking_area a ON a.id = pp.area_id
        WHERE p.status = ANY($1)
          AND p.expiry_date IS NOT NULL
          AND p.expiry_date BETWEEN current_date AND current_date + $2::int
          AND pp.expiry_notice_sent_at IS NULL
          /* A SUSPENDED PERMIT IS NOT RENEWED WITH A CHEERFUL REMINDER. The
             holder has been told it is suspended and why; telling them to
             renew it would be the product contradicting the council. */
          AND pp.suspended_at IS NULL
        ORDER BY p.expiry_date
        LIMIT 500`, [ENFORCEABLE, days]);

    let sent = 0;
    for (const row of due) {
      try {
        await this.permits.notifyApplicant(council,
          { id: row.id, permitNumber: row.permitNumber, applicantCustomerId: row.customerId },
          'parking permit expiring',
          `Your ${row.typeName}${row.areaName ? ` for ${row.areaName}` : ''} (${row.displayCode})`
          + `${row.plates ? `, covering ${row.plates},` : ''} expires on ${this.longDate(row.expiryDate)}.`
          + ' Renew it before then to keep parking in the area. If you do nothing it simply runs out, and from the next day a parking officer checking the registration will be told there is no current permit.',
          { permitType: row.typeName || null, status: 'Expiring' });
        /* Marked AFTER the notice went, so a send that failed is tried again
           tomorrow rather than silently counted as done. */
        await this.tenant.withUser(council, user, async (c) => {
          await c.query(
            `UPDATE property.parking_permit SET expiry_notice_sent_at = now() WHERE permit_id = $1`, [row.id]);
        });
        sent++;
      } catch (e: any) {
        /* One resident's bad email address must not stop the other four
           hundred being told. The same reasoning as the expiry sweep this
           runs beside. */
        this.log.warn(`${council}: could not send the expiry notice for ${row.permitNumber}: ${e?.message || e}`);
      }
    }
    return { due: due.length, sent, days };
  }

  // ===========================================================================
  // 7b. THE STAFF REGISTER
  // ===========================================================================

  /**
   * THE DASHBOARD FIGURES.
   *
   * Six numbers a parking coordinator is asked for, counted by the database
   * rather than estimated off a list: how many permits are current, how many
   * applications are sitting waiting on the council rather than on the
   * resident, how many addresses are waiting to be confirmed, how many letters
   * have been raised but not yet put in the mail run, how many permits are
   * suspended, and how many visitor days have been activated this period.
   *
   * THE MAIL RUN ONE IS THE POINT. A posted code that was raised and never
   * posted is a resident waiting for a letter that does not exist, and there is
   * nothing on any other screen that would ever show it.
   */
  async summary(council: string) {
    const [counts] = await this.tenant.query<any>(council,
      `SELECT
         count(*) FILTER (WHERE p.status = ANY($1))::int                                    AS current,
         count(*) FILTER (WHERE p.status IN ('lodged','under_review','approved'))::int       AS "inProgress",
         count(*) FILTER (WHERE pp.suspended_at IS NOT NULL AND p.status = ANY($1))::int     AS suspended,
         count(*) FILTER (WHERE p.status = ANY($1) AND p.expiry_date IS NOT NULL
                            AND p.expiry_date BETWEEN current_date AND current_date + 30)::int AS "expiringSoon",
         count(*)::int                                                                       AS total
       FROM property.parking_permit pp
       JOIN property.permit p ON p.id = pp.permit_id`, [ENFORCEABLE]);

    const [ver] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE v.status = 'pending')::int AS pending,
              count(*) FILTER (WHERE v.status = 'pending' AND v.method = 'posted_code'
                                 AND v.code_hash IS NOT NULL AND v.code_posted_at IS NULL)::int AS "lettersToPost",
              count(*) FILTER (WHERE v.status = 'pending' AND v.method = 'document')::int AS "documentsToCheck"
         FROM property.parking_verification v`);

    const fy = this.financialYear();
    const [days] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS activated,
              count(*) FILTER (WHERE d.use_date = current_date)::int AS today
         FROM property.parking_visitor_day d
        WHERE d.cancelled_at IS NULL AND d.use_date BETWEEN $1 AND $2`, [fy.start, fy.end]);

    const [checks] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS "last7",
              count(*) FILTER (WHERE ch.outcome <> 'valid' AND ch.outcome <> 'valid_visitor')::int AS "last7NotValid"
         FROM property.parking_check ch
        WHERE ch.checked_at >= now() - interval '7 days'`);

    const byArea = await this.tenant.query(council,
      `SELECT a.id, a.name, a.code,
              count(*) FILTER (WHERE p.status = ANY($1))::int AS current
         FROM property.parking_area a
         LEFT JOIN property.parking_permit pp ON pp.area_id = a.id
         LEFT JOIN property.permit p ON p.id = pp.permit_id
        WHERE a.is_active
        GROUP BY a.id, a.name, a.code, a.seq
        ORDER BY a.seq, a.name`, [ENFORCEABLE]);

    const byType = await this.tenant.query(council,
      `SELECT t.id, t.name, pt.kind,
              count(*) FILTER (WHERE p.status = ANY($1))::int AS current
         FROM property.parking_type pt
         JOIN property.permit_type t ON t.id = pt.permit_type_id
         LEFT JOIN property.parking_permit pp ON pp.permit_type_id = pt.permit_type_id
         LEFT JOIN property.permit p ON p.id = pp.permit_id
        GROUP BY t.id, t.name, pt.kind
        ORDER BY t.name`, [ENFORCEABLE]);

    return {
      ...counts,
      verification: ver,
      visitorDays: { ...days, period: fy.label },
      checks,
      byArea,
      byType,
      /* Said in words, because a coordinator reading "3" against "letters to
         post" should not have to work out what it is counting. */
      lettersLine: Number(ver?.lettersToPost || 0) > 0
        ? `${ver.lettersToPost} verification code${Number(ver.lettersToPost) === 1 ? ' has' : 's have'} been raised and not yet marked as posted. Each one is a resident waiting for a letter.`
        : 'Every verification code that has been raised has been marked as posted.',
    };
  }

  /**
   * The register, filtered the way a parking officer actually asks: by area, by
   * type, by what state the permit is in, and by a plate or a permit number or
   * a resident's name typed into one box. A plate typed with spaces or dashes
   * finds the permit, because `plateKey` is the only comparison in the module.
   */
  searchPermits(council: string, q: {
    q?: string; areaId?: string; typeId?: string; status?: string; scope?: string; limit?: number;
    /* ---- A FILTER FOR EVERY COLUMN ON THE SCREEN ---------------------
       The register shipped with four: the one search box, the state, the
       type and the area. The five columns beside them — who holds it, the
       address, the vehicle, the expiry and the fee — had a heading and no
       way to search on it, which on a register is worse than not having the
       column: an officer reads a column, forms the question, and finds the
       question is the one thing they cannot ask.

       Every one of these is a WHERE on the server, not a filter over the
       page that came back, so a register at its cap never reports "nothing
       matches" about records that do. */
    holder?: string; address?: string; plate?: string;
    expiringBefore?: string; expiringAfter?: string;
    feeMin?: string | number; feeMax?: string | number;
  } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    /** `LIKE` on a lower-cased column, which is how every other register in
     *  this product matches a typed fragment. */
    const like = (sql: string, raw: string) => {
      params.push(`%${raw.toLowerCase()}%`);
      where.push(sql.replace('$$', `$${params.length}`));
    };
    const term = this.trim(q.q);
    if (term) {
      params.push(`%${term.toLowerCase()}%`, plateKey(term));
      const a = params.length - 1, b = params.length;
      where.push(`(lower(p.permit_number) LIKE $${a}
                   OR lower(pp.display_code) LIKE $${a}
                   OR lower(COALESCE(cust.full_name, p.applicant_name, '')) LIKE $${a}
                   OR lower(COALESCE(prop.formatted_address, '')) LIKE $${a}
                   OR EXISTS (SELECT 1 FROM property.parking_permit_vehicle pv
                                JOIN property.parking_vehicle v ON v.id = pv.vehicle_id
                               WHERE pv.permit_id = p.id AND v.plate_key = $${b}))`);
    }
    if (q.areaId) { params.push(q.areaId); where.push(`pp.area_id = $${params.length}`); }
    if (q.typeId) { params.push(q.typeId); where.push(`pp.permit_type_id = $${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`p.status = $${params.length}`); }

    const holder = this.trim(q.holder);
    if (holder) like(`lower(COALESCE(cust.full_name, p.applicant_name, '')) LIKE $$`, holder);
    const address = this.trim(q.address);
    if (address) like(`lower(COALESCE(prop.formatted_address, '')) LIKE $$`, address);
    /* THE PLATE COLUMN MATCHES ON THE NORMALISED KEY and on a FRAGMENT of it,
       because an officer reading a plate off an infringement notice in the
       rain types four of its six characters. `plateKey` strips the spaces and
       dashes first, so "ab 12" finds "AB12CD" exactly as the full plate
       would. It searches every link, live or ended: somebody asking about a
       plate is usually asking about last Tuesday. */
    const plate = this.trim(q.plate);
    if (plate) {
      params.push(`%${plateKey(plate)}%`);
      where.push(`EXISTS (SELECT 1 FROM property.parking_permit_vehicle pv
                            JOIN property.parking_vehicle v ON v.id = pv.vehicle_id
                           WHERE pv.permit_id = p.id AND v.plate_key LIKE $${params.length})`);
    }
    /* EXPIRY AS A RANGE, because the two questions an officer actually has are
       "what runs out before the end of the month" and "what is still current
       in March". A permit with no expiry has not been issued and is excluded
       from both rather than sorting as though it expired in 1970. */
    const before = this.trim(q.expiringBefore);
    if (before) { params.push(before); where.push(`p.expiry_date IS NOT NULL AND p.expiry_date <= $${params.length}::date`); }
    const after = this.trim(q.expiringAfter);
    if (after) { params.push(after); where.push(`p.expiry_date IS NOT NULL AND p.expiry_date >= $${params.length}::date`); }
    const feeMin = this.trim(q.feeMin as any);
    if (feeMin && Number.isFinite(Number(feeMin))) { params.push(Number(feeMin)); where.push(`COALESCE(p.fee_total, 0) >= $${params.length}`); }
    const feeMax = this.trim(q.feeMax as any);
    if (feeMax && Number.isFinite(Number(feeMax))) { params.push(Number(feeMax)); where.push(`COALESCE(p.fee_total, 0) <= $${params.length}`); }
    /* The scopes are the four questions, and each one is a WHERE rather than a
       filter applied to a page of rows, so the count a screen shows is the
       count of what matched and not of what fitted on the page. */
    if (q.scope === 'current') { params.push(ENFORCEABLE); where.push(`p.status = ANY($${params.length}) AND pp.suspended_at IS NULL`); }
    if (q.scope === 'inprogress') where.push(`p.status IN ('lodged','under_review','approved')`);
    if (q.scope === 'suspended') where.push(`pp.suspended_at IS NOT NULL`);
    if (q.scope === 'expiring') { params.push(ENFORCEABLE); where.push(`p.status = ANY($${params.length}) AND p.expiry_date BETWEEN current_date AND current_date + 30`); }
    const lim = Math.max(1, Math.min(Number(q.limit) || LIST_CAP, LIST_CAP));
    return this.tenant.query(council,
      `SELECT p.id, p.permit_number AS "permitNumber", p.status,
              pp.display_code AS "displayCode", pp.household_seq AS "householdSeq",
              pp.suspended_at AS "suspendedAt", pp.suspended_reason AS "suspendedReason",
              pp.concession, pp.property_id AS "propertyId",
              t.name AS "typeName", ptp.kind,
              a.name AS "areaName", a.id AS "areaId",
              COALESCE(cust.full_name, p.applicant_name) AS applicant,
              p.applicant_customer_id AS "customerId",
              prop.formatted_address AS address,
              p.lodged_date AS "lodgedDate", p.start_date AS "startDate", p.expiry_date AS "expiryDate",
              p.fee_total AS "feeTotal",
              v.status AS "verificationStatus", v.method AS "verificationMethod",
              (SELECT string_agg(vv.plate, ', ' ORDER BY vv.plate)
                 FROM property.parking_permit_vehicle pv
                 JOIN property.parking_vehicle vv ON vv.id = pv.vehicle_id
                WHERE pv.permit_id = p.id AND pv.valid_to IS NULL) AS plates
         FROM property.parking_permit pp
         JOIN property.permit p ON p.id = pp.permit_id
         JOIN property.permit_type t ON t.id = pp.permit_type_id
         JOIN property.parking_type ptp ON ptp.permit_type_id = pp.permit_type_id
         LEFT JOIN property.parking_area a ON a.id = pp.area_id
         LEFT JOIN property.property prop ON prop.id = pp.property_id
         LEFT JOIN property.customer cust ON cust.id = p.applicant_customer_id
         LEFT JOIN property.parking_verification v ON v.id = pp.verification_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY p.lodged_date DESC NULLS LAST, p.created_at DESC
        LIMIT ${lim}`, params);
  }

  /**
   * One permit, for the officer answering a question about it. The vehicle
   * history is here in full rather than only the current vehicle, because the
   * question that reaches this screen is usually "what was covered last
   * Tuesday" and the current vehicle cannot answer it.
   */
  async staffPermit(council: string, permitId: string) {
    const [p] = await this.tenant.query<any>(council,
      `SELECT p.id, p.permit_number AS "permitNumber", p.status, p.lodged_date AS "lodgedDate",
              p.decision_date AS "decisionDate", p.issued_date AS "issuedDate",
              p.start_date AS "startDate", p.expiry_date AS "expiryDate", p.fee_total AS "feeTotal",
              pp.display_code AS "displayCode", pp.household_seq AS "householdSeq",
              pp.replacement_seq AS "replacementSeq", pp.check_code AS "checkCode",
              pp.concession, pp.concession_basis AS "concessionBasis",
              pp.suspended_at AS "suspendedAt", pp.suspended_reason AS "suspendedReason",
              pp.area_id AS "areaId", pp.property_id AS "propertyId",
              pp.permit_type_id AS "permitTypeId", pp.verification_id AS "verificationId",
              t.name AS "typeName", ptp.kind, ptp.needs_vehicle AS "needsVehicle",
              ptp.max_vehicles AS "maxVehicles", ptp.months_valid AS "monthsValid",
              ptp.offstreet_rule AS "offstreetRule", ptp.min_lease_months AS "minLeaseMonths",
              ptp.issues_physical AS "issuesPhysical",
              a.name AS "areaName", a.sign_text AS "signText", a.description AS "areaDescription",
              COALESCE(cust.full_name, p.applicant_name) AS applicant,
              p.applicant_customer_id AS "customerId",
              prop.formatted_address AS address,
              v.status AS "verificationStatus", v.method AS "verificationMethod", v.basis AS "verificationBasis",
              v.decided_at AS "verificationDecidedAt", v.refused_reason AS "verificationRefusedReason",
              v.code_posted_at AS "codePostedAt", v.code_expires_at AS "codeExpiresAt",
              v.code_confirmed_at AS "codeConfirmedAt",
              v.offstreet_spaces AS "offstreetSpaces", v.lease_end_date AS "leaseEndDate",
              du.display_name AS "verificationDecidedBy"
         FROM property.parking_permit pp
         JOIN property.permit p ON p.id = pp.permit_id
         JOIN property.permit_type t ON t.id = pp.permit_type_id
         JOIN property.parking_type ptp ON ptp.permit_type_id = pp.permit_type_id
         LEFT JOIN property.parking_area a ON a.id = pp.area_id
         LEFT JOIN property.property prop ON prop.id = pp.property_id
         LEFT JOIN property.customer cust ON cust.id = p.applicant_customer_id
         LEFT JOIN property.parking_verification v ON v.id = pp.verification_id
         LEFT JOIN platform.app_user du ON du.id = v.decided_by
        WHERE pp.permit_id = $1`, [permitId]);
    if (!p) throw new NotFoundException('That parking permit could not be found.');

    p.vehicles = await this.tenant.query(council,
      `SELECT pv.id, v.plate, v.plate_state AS "plateState", v.make, v.model, v.colour,
              v.registered_to_company AS "registeredToCompany", v.company_name AS "companyName",
              v.is_trailer AS "isTrailer", v.tonnes, v.rego_expiry AS "regoExpiry",
              pv.valid_from AS "validFrom", pv.valid_to AS "validTo", pv.change_reason AS "changeReason"
         FROM property.parking_permit_vehicle pv
         JOIN property.parking_vehicle v ON v.id = pv.vehicle_id
        WHERE pv.permit_id = $1
        ORDER BY pv.valid_to NULLS FIRST, pv.valid_from DESC`, [permitId]);

    p.evidence = p.verificationId ? await this.tenant.query(council,
      `SELECT e.id, e.kind, e.accepted, e.officer_note AS "officerNote",
              e.document_date AS "documentDate", e.created_at AS "createdAt",
              k.name AS "kindName", k.proves, k.must_name_applicant AS "mustNameApplicant"
         FROM property.parking_evidence e
         LEFT JOIN property.parking_document_kind k ON k.code = e.kind
        WHERE e.verification_id = $1
        ORDER BY e.created_at`, [p.verificationId]) : [];

    p.fees = await this.tenant.query(council,
      `SELECT f.id, f.description, f.amount, f.is_paid AS "isPaid", f.paid_date AS "paidDate"
         FROM property.permit_fee f WHERE f.permit_id = $1 ORDER BY f.created_at`, [permitId]);

    /* The checks AGAINST THIS PERMIT, which is what turns a disputed
       infringement into a record rather than an argument. */
    p.checks = await this.tenant.query(council,
      `SELECT ch.id, ch.plate, ch.plate_state AS "plateState", ch.checked_at AS "checkedAt",
              ch.outcome, ch.detail, ar.name AS "areaName", u.display_name AS "checkedBy"
         FROM property.parking_check ch
         LEFT JOIN property.parking_area ar ON ar.id = ch.area_id
         LEFT JOIN platform.app_user u ON u.id = ch.checked_by
        WHERE ch.permit_id = $1
        ORDER BY ch.checked_at DESC
        LIMIT 50`, [permitId]);

    /* EVERY PRINTING OF IT, because the question that reaches this screen about
       a replaced permit is "why was I charged twice" and the counter alone does
       not answer it. */
    p.replacements = await this.replacements(council, permitId);

    if (p.kind === 'visitor' && p.propertyId) {
      p.visitor = await this.visitorBalance(council, p.propertyId);
    }
    p.enforceable = ENFORCEABLE.includes(p.status) && !p.suspendedAt
      && (!p.expiryDate || String(p.expiryDate).slice(0, 10) >= new Date().toISOString().slice(0, 10));
    /* THE PERIOD, SAID EVEN BEFORE THERE IS ONE. A lodged application has no
       start and no expiry, because the clock starts on issue and not on
       lodgement — so the screen drew "— to —", which reads as missing data
       rather than as a permit that has not started yet. */
    p.periodText = this.periodText(p);
    p.expiresInDays = p.expiryDate
      ? Math.round((Date.parse(`${String(p.expiryDate).slice(0, 10)}T00:00:00Z`) - Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`)) / 86400000)
      : null;
    return p;
  }

  /**
   * What to say about a permit's period, including when it has not got one.
   *
   * "— to —" is what a screen draws from two null dates, and it reads as
   * missing data on a record where the absence is the correct state: a permit
   * that has not been issued has not started, deliberately, because a council
   * that takes ten working days to assess should not spend ten days of the
   * resident's permit doing it.
   */
  private periodText(p: any): string {
    if (p.startDate && p.expiryDate) {
      return `${this.longDate(p.startDate)} to ${this.longDate(p.expiryDate)}`;
    }
    if (['cancelled', 'refused'].includes(p.status)) return 'Never issued.';
    const months = Number(p.monthsValid) || 12;
    const term = months === 12 ? 'a year' : `${months} months`;
    return `Not started. Runs for ${term} from the day it is issued, so assessing it costs the holder none of it.`;
  }

  // ===========================================================================
  // 8. WHAT A RESIDENT SEES
  // ===========================================================================

  /**
   * THE DIGITAL PERMIT.
   *
   * Everything a resident needs to show somebody or read down the phone, and
   * nothing that would let a screenshot be used as a permit: the check code is
   * NOT here. The display code is public by design, so a scheme where the number
   * on the permit also validated it could be defeated by a photograph of a
   * windscreen, which is why migration 0312 keeps the two codes apart.
   */
  async residentPermits(council: string, customerId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT p.id, p.permit_number AS "permitNumber", p.status, p.lodged_date AS "lodgedDate",
              p.start_date AS "startDate", p.expiry_date AS "expiryDate", p.fee_total AS "feeTotal",
              pp.display_code AS "displayCode", pp.household_seq AS "householdSeq",
              pp.suspended_at AS "suspendedAt", pp.suspended_reason AS "suspendedReason",
              pp.concession,
              /* THEIR OWN PERMIT'S CHECK NUMBER. It is theirs, it is printed on
                 the permit the council posts them, and this is the screen they
                 hold up when an officer asks. It is scoped to the signed-in
                 resident by the applicant filter below, like everything else
                 here. */
              pp.check_code AS "checkCode", pp.replacement_seq AS "replacementSeq",
              a.name AS "areaName", a.sign_text AS "signText", a.description AS "areaDescription",
              t.name AS "typeName", pt.kind, pt.needs_vehicle AS "needsVehicle",
              pt.months_valid AS "monthsValid", pt.issues_physical AS "issuesPhysical",
              pp.property_id AS "propertyId",
              prop.formatted_address AS address,
              v.status AS "verificationStatus", v.method AS "verificationMethod",
              v.id AS "verificationId", v.refused_reason AS "verificationRefusedReason",
              v.code_posted_at AS "codePostedAt", v.code_expires_at AS "codeExpiresAt",
              (SELECT COALESCE(sum(pf.amount), 0) FROM property.permit_fee pf
                WHERE pf.permit_id = p.id AND pf.paid_date IS NOT NULL)::numeric AS paid
         FROM property.parking_permit pp
         JOIN property.permit p ON p.id = pp.permit_id
         JOIN property.permit_type t ON t.id = pp.permit_type_id
         JOIN property.parking_type pt ON pt.permit_type_id = pp.permit_type_id
         LEFT JOIN property.parking_area a ON a.id = pp.area_id
         LEFT JOIN property.property prop ON prop.id = pp.property_id
         LEFT JOIN property.parking_verification v ON v.id = pp.verification_id
        WHERE p.applicant_customer_id = $1
        ORDER BY p.lodged_date DESC NULLS LAST, p.created_at DESC
        LIMIT 100`, [customerId]);

    for (const r of rows) {
      r.vehicles = await this.tenant.query(council,
        `SELECT v.plate, v.plate_state AS "plateState", v.make, v.model, v.colour,
                pv.valid_from AS "validFrom", pv.valid_to AS "validTo"
           FROM property.parking_permit_vehicle pv
           JOIN property.parking_vehicle v ON v.id = pv.vehicle_id
          WHERE pv.permit_id = $1 ORDER BY pv.valid_to NULLS FIRST, pv.valid_from DESC`, [r.id]);
      /* WHAT THE RESIDENT HAS TO DO NEXT, composed from the state rather than
         left for them to work out from four separate fields. A permit screen
         that shows "pending" and nothing else is a phone call. */
      r.next = this.residentNext(r);
      r.enforceable = ENFORCEABLE.includes(r.status) && !r.suspendedAt
        && (!r.expiryDate || String(r.expiryDate).slice(0, 10) >= new Date().toISOString().slice(0, 10));
      /* THE CHECK NUMBER ONLY WHILE THE PERMIT IS LIVE, and only where the
         council posts something for it to be printed on. On a cancelled,
         expired or suspended permit it would be a number a resident could read
         out that answers a question the permit itself cannot. Nulled here
         rather than in the query so one line governs it beside the flag it
         depends on. */
      if (!r.enforceable || r.issuesPhysical !== true) r.checkCode = null;
      r.periodText = this.periodText(r);
      if (r.kind === 'visitor' && r.enforceable) {
        const bal = await this.visitorBalance(council, (await this.tenant.query<any>(council,
          `SELECT property_id AS id FROM property.parking_permit WHERE permit_id=$1`, [r.id]))[0]?.id);
        r.visitor = { period: bal.period, passes: bal.passes, used: bal.used, remaining: bal.remaining };
      }
    }
    return rows;
  }

  private residentNext(r: any): string {
    if (r.status === 'refused') return 'The council did not issue this permit.';
    if (r.status === 'cancelled') return 'This permit has been cancelled.';
    if (r.suspendedAt) return `This permit is suspended and must not be used. ${r.suspendedReason || ''}`.trim();
    if (r.status === 'expired') return 'This permit has expired. You can apply to renew it.';
    if (ENFORCEABLE.includes(r.status)) {
      return r.expiryDate
        ? `Current until ${this.longDate(r.expiryDate)}. There is nothing to display: a parking officer checks the registration number.`
        : 'Current. There is nothing to display: a parking officer checks the registration number.';
    }
    if (r.verificationStatus === 'refused') {
      return `The council could not confirm you live at the address. ${r.verificationRefusedReason || ''}`.trim();
    }
    if (r.verificationStatus === 'pending') {
      if (r.verificationMethod === 'posted_code') {
        return r.codePostedAt
          ? `A code has been posted to ${r.address}. Enter it here when it arrives.`
          : 'The council is preparing a letter with a code in it, to the property address. Enter the code here when it arrives.';
      }
      return 'Your documents are with the council to check.';
    }
    const outstanding = Number(r.feeTotal || 0) - Number(r.paid || 0);
    if (outstanding > 0.005) return `Your address is confirmed. ${this.money(outstanding)} is to pay, and the permit is issued once it is.`;
    return 'Everything the council needs is in. The permit will be issued shortly.';
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  /** A display code nobody has to remember how to format: the council's own
   *  sequence behind a short prefix, so it is readable down a phone and unique
   *  without being guessable in sequence from another permit's. */
  private async mintDisplayCode(council: string): Promise<string> {
    for (let i = 0; i < 6; i++) {
      const code = `P${String(randomInt(0, 1_000_000_000)).padStart(9, '0').slice(0, 3)}-${String(randomInt(0, 100000)).padStart(5, '0')}`;
      const clash = (await this.tenant.query<any>(council,
        `SELECT 1 FROM property.parking_permit WHERE display_code = $1 LIMIT 1`, [code]))[0];
      if (!clash) return code;
    }
    /* Six collisions on a nine-digit space is not luck, it is a fault, and
       issuing a permit with a duplicated display code would make two permits
       indistinguishable on an infringement notice. */
    throw new ConflictException('A permit code could not be allocated. Please try again.');
  }

  private financialYear(): { label: string; start: string; end: string } {
    /* The AUSTRALIAN financial year, July to June, because that is the period
       councils set fees and quotas against and published conditions say
       "per financial year". A council running a calendar year sets its own
       period on the book; this is the default a new install gets right. */
    const now = new Date();
    const y = now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    return { label: `${y}/${String(y + 1).slice(2)}`, start: `${y}-07-01`, end: `${y + 1}-06-30` };
  }

  /** A whole number a caller supplied, or null where they left it blank. An
   *  unparseable value is null rather than NaN: the column is nullable and
   *  "not stated" is a real answer, where NaN is a crash two statements later. */
  private intOrNull(v: any): number | null {
    const sv = String(v ?? '').trim();
    if (!sv) return null;
    const n = Number(sv);
    return Number.isFinite(n) ? Math.round(n) : null;
  }

  private trim(v: any): string | null {
    const s = v == null ? '' : String(v).trim();
    return s ? s : null;
  }

  private sixDigits(): string {
    return String(randomInt(0, 1_000_000)).padStart(6, '0');
  }

  private hashCode(code: string): string {
    return createHash('sha256').update(`parking:${code}`).digest('hex');
  }

  /** Constant time, because a hash comparison that returns early on the first
   *  differing byte leaks how much of a guess was right. */
  private sameHash(a: string, b: string): boolean {
    const x = Buffer.from(String(a), 'utf8');
    const y = Buffer.from(String(b), 'utf8');
    if (x.length !== y.length) return false;
    return timingSafeEqual(x, y);
  }

  /** `n` months on from a date, clamped to the end of a shorter month so that
   *  31 January plus one month is 28 February rather than 3 March. JavaScript's
   *  own setMonth rolls over, which would hand a resident two extra days of
   *  permit once a year and take two away on a leap year. */
  private addMonths(from: string, n: number): string {
    const d = new Date(`${String(from).slice(0, 10)}T00:00:00Z`);
    const day = d.getUTCDate();
    const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(day, lastDay));
    return target.toISOString().slice(0, 10);
  }

  private longDate(d: any): string {
    if (!d) return '';
    const dt = new Date(typeof d === 'string' && d.length === 10 ? `${d}T00:00:00Z` : d);
    if (Number.isNaN(dt.getTime())) return String(d);
    return dt.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Sydney' });
  }

  private money(n: number): string {
    return `$${Number(n || 0).toFixed(2)}`;
  }
}

const LIST_CAP = 500;

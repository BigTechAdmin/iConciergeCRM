import { Injectable, BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomInt, createHash } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { PermitsService } from '../permits/permits.service';

/* =============================================================================
 * ParkingService — resident, visitor and carer parking permits.
 *
 * =============================================================================
 * WHAT MAKES THIS DIFFERENT FROM A STANDALONE PERMIT PRODUCT
 * =============================================================================
 * The hard part of a parking permit scheme is not the permit. It is proving that
 * the applicant lives at the address, and a standalone product has exactly one
 * way to do it: read the documents somebody uploaded and believe them.
 *
 * This module is inside the council's own property register, so the question is
 * often already answered. An owner-occupier named on the rates record needs no
 * document at all, which is what a council's published page says it does by
 * hand today. A tenant the council already holds as an occupier needs no document
 * either. Only an applicant the register cannot place has to upload anything,
 * and even then the address on their lease is checked against a property that
 * EXISTS, in a parking area the council has defined.
 *
 * The other four things that follow from being inside an ERP rather than beside
 * one are in the header of migration 0312. The short version: a vehicle is a
 * record so "one permit per vehicle" is council-wide, a visitor pass is
 * activated rather than scratched so a ranger can actually check it, every
 * check is logged because a contested infringement turns on what the officer was
 * shown, and an address that maps to two areas is reported as ambiguous rather
 * than guessed at.
 *
 * =============================================================================
 * EVERY RULE IN HERE IS A COUNCIL SETTING
 * =============================================================================
 * The published NSW schemes are the model for the SHAPE of this, not for their
 * answers: none of those is hardcoded. How many permits a household may hold,
 * whether off-street parking disqualifies you, how long a lease must run, which
 * documents prove an address, what a second permit costs: all of them are rows.
 * The one thing this file decides for every council is the SHAPE of the
 * questions, and where it has had to choose, the choice is written down beside
 * the code.
 * ===========================================================================*/

/** How a plate is compared, everywhere, including by the ranger's lookup.
 *
 *  An officer at the kerb types "ab 12 cd" and the register holds "AB-12-CD".
 *  A system that compared the typed forms would find nothing and the officer
 *  would write a ticket against a resident who had done everything right, so
 *  normalisation is not a convenience here, it is the correctness of the whole
 *  enforcement side. Mirrored by a CHECK constraint on the column, so the
 *  database refuses a row this function did not produce. */
export function plateKey(plate: string): string {
  return String(plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** The states and territories a plate can be from. Listed rather than free text
 *  because "NSW" assumed is an interstate plate matched against the wrong
 *  vehicle, and a council's permit scheme is full of them. */
const PLATE_STATES = ['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT', 'OTHER'] as const;

/* The ceiling on a plate. Six is the NSW general issue; longer exists
   (personalised plates, interstate), so this is generous rather than exact, and
   it is here to stop a paste of a whole paragraph into the field rather than to
   validate a format this product has no authority over. */
const PLATE_MAX = 10;

/* How long a posted code is good for. Three weeks: Australia Post's own
   guidance for regular letters is a few business days, a council's mail run adds
   some, and a resident who is away for a fortnight should not have to start
   again. Long enough to be usable, short enough that a letter found in a drawer
   next year is not a parking permit. */
const POSTED_CODE_DAYS = 21;
/* Five attempts. A six-digit code has a million values, so this is not really
   about brute force; it is about a resident typing the wrong letter's code,
   which is the realistic case, and about making a scripted attempt pointless. */
const POSTED_CODE_ATTEMPTS = 5;

/* How far ahead a visitor day may be activated. Councils run these as day
   passes for a visit that is happening, and a resident who could activate all
   twenty-five on the first of July has converted a quota into a season ticket.
   Fourteen days is enough to plan a weekend. */
const VISITOR_DAYS_AHEAD = 14;

/* The cap on a plate-check history page, and on the register lists. The same
   reasoning as every other capped list in this product: an officer screen that
   loads a hundred thousand rows is a screen that does not load. */
const LIST_CAP = 500;

export interface AreaCandidate {
  areaId: string;
  code: string;
  name: string;
  signText: string | null;
  /** How this area was matched, which decides whether anybody has to choose. */
  match: 'whole-street' | 'number-range' | 'segment-note' | 'set-on-property';
  segmentNote: string | null;
  houseFrom: string | null;
  houseTo: string | null;
}

@Injectable()
export class ParkingService {
  constructor(
    private readonly tenant: TenantService,
    /* The generic permit lifecycle. A parking permit IS a permit: it is applied
       for, assessed, paid for, issued, expires and is renewed, and all of that
       already exists with a number, a fee ledger, conditions, events and a
       resident application path. Rebuilding it here would be a second lifecycle
       to keep in step with the first, and the second one always drifts. */
    private readonly permits: PermitsService,
  ) {}

  // ===========================================================================
  // THE AREAS
  // ===========================================================================

  listAreas(council: string, opts: { activeOnly?: boolean } = {}) {
    return this.tenant.query(council,
      `SELECT a.id, a.code, a.name, a.sign_text AS "signText", a.description, a.notes,
              a.is_active AS "isActive", a.seq,
              (SELECT count(*)::int FROM property.parking_area_street s
                WHERE s.area_id = a.id AND s.is_active) AS "streetCount",
              /* The two numbers an officer opening this register wants, and the
                 second one is the one that matters: an area with streets and no
                 permits is configuration nobody has used, and an area with
                 permits and no streets is a permit nobody can enforce. */
              (SELECT count(*)::int FROM property.parking_permit pp
                 JOIN property.permit p ON p.id = pp.permit_id
                WHERE pp.area_id = a.id AND p.status IN ('active','issued')) AS "activePermits",
              /* Whether any street mapping in this area still needs a person to
                 resolve it, so a council sees its own unfinished work. */
              (SELECT count(*)::int FROM property.parking_area_street s
                WHERE s.area_id = a.id AND s.is_active
                  AND s.segment_note IS NOT NULL AND s.house_from IS NULL AND s.house_to IS NULL) AS "segmentsNeedingReview"
         FROM property.parking_area a
        ${opts.activeOnly ? 'WHERE a.is_active' : ''}
        ORDER BY a.seq, a.name
        LIMIT ${LIST_CAP}`);
  }

  async saveArea(council: string, user: string | null, dto: any) {
    const name = this.trim(dto?.name);
    if (!name) throw new BadRequestException('A parking area needs a name.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.parking_area
              SET name=$2, sign_text=$3, description=$4, notes=$5, is_active=$6, seq=$7
            WHERE id=$1 RETURNING id`,
          [dto.id, name, this.trim(dto.signText), this.trim(dto.description), this.trim(dto.notes),
            dto.isActive === false ? false : true, this.intOr(dto.seq, 100)]);
        if (!r.rowCount) throw new NotFoundException('That parking area does not exist.');
        return { id: r.rows[0].id };
      }
      const code = (this.trim(dto.code) || name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40);
      const dup = await c.query(`SELECT id FROM property.parking_area WHERE code=$1`, [code]);
      if (dup.rowCount) throw new ConflictException(`There is already a parking area with the code ${code}.`);
      const r = await c.query(
        `INSERT INTO property.parking_area (code, name, sign_text, description, notes, is_active, seq)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, code`,
        [code, name, this.trim(dto.signText), this.trim(dto.description), this.trim(dto.notes),
          dto.isActive === false ? false : true, this.intOr(dto.seq, 100)]);
      return { id: r.rows[0].id, code: r.rows[0].code };
    });
  }

  /**
   * Remove an area.
   *
   * Refused while a permit names it, and the reason is the same one the referral
   * register gives: the area on a permit is what that permit was valid IN, and
   * deleting it would leave an issued permit valid nowhere. Switching it off
   * stops it being offered and keeps every permit's meaning.
   */
  async deleteArea(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT name FROM property.parking_area WHERE id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('That parking area does not exist.');
      const permits = (await c.query(
        `SELECT count(*)::int AS n FROM property.parking_permit WHERE area_id=$1`, [id])).rows[0].n;
      if (permits) {
        throw new ConflictException(
          `${a.name} cannot be removed: ${permits} permit${permits === 1 ? '' : 's'} name${permits === 1 ? 's' : ''} it as the area they are valid in, and deleting it would leave them valid nowhere. Switch it off instead, which stops it being offered and keeps every permit's meaning.`);
      }
      await c.query(`DELETE FROM property.parking_area WHERE id=$1`, [id]);
      return { deleted: true };
    });
  }

  /**
   * A STREET BY NAME, for the officer drawing the scheme.
   *
   * A parking area is described to this product as a list of streets, and the
   * council's own street register already holds every one of them with its
   * suburb. Without a search here the mapping screen would be asking somebody
   * to find a uuid, which is the usual way a configuration screen comes to be
   * filled in wrongly or not at all. It also says HOW MANY PROPERTIES are on
   * the street, because a council mapping "Poplar Avenue" and finding it has
   * four properties has almost certainly picked the wrong suburb's.
   */
  searchStreets(council: string, q: string) {
    const term = this.trim(q);
    if (!term || term.length < 2) return Promise.resolve([]);
    return this.tenant.query(council,
      `SELECT st.id, st.name, st.street_type_name AS "streetType", st.suburb_name AS suburb,
              st.postcode, st.full_name AS "fullName",
              (SELECT count(*)::int FROM property.property p WHERE p.street_id = st.id) AS properties,
              (SELECT string_agg(a.name, ', ' ORDER BY a.name)
                 FROM property.parking_area_street s
                 JOIN property.parking_area a ON a.id = s.area_id
                WHERE s.street_id = st.id AND s.is_active) AS "alreadyIn"
         FROM property.street st
        WHERE st.is_active
          AND (lower(st.name) LIKE $1 OR lower(COALESCE(st.full_name, '')) LIKE $1)
        ORDER BY st.name, st.suburb_name
        LIMIT 40`, [`%${term.toLowerCase()}%`]);
  }

  areaStreets(council: string, areaId: string) {
    return this.tenant.query(council,
      `SELECT s.id, s.street_id AS "streetId", st.name AS "streetName", st.street_type_name AS "streetType",
              st.suburb_name AS suburb, st.full_name AS "fullName",
              s.house_from AS "houseFrom", s.house_to AS "houseTo", s.segment_note AS "segmentNote",
              s.side, s.is_active AS "isActive",
              /* Whether this mapping can resolve an address on its own. A
                 segment described in words and not in numbers cannot, and the
                 screen says so rather than letting a council believe its
                 configuration is finished. */
              (s.segment_note IS NOT NULL AND s.house_from IS NULL AND s.house_to IS NULL) AS "needsReview",
              /* The other areas this street is also in. Shown here because a
                 council editing one area needs to see that it has just created
                 an ambiguity in another. */
              (SELECT string_agg(a2.name, ', ' ORDER BY a2.name)
                 FROM property.parking_area_street s2
                 JOIN property.parking_area a2 ON a2.id = s2.area_id
                WHERE s2.street_id = s.street_id AND s2.area_id <> s.area_id AND s2.is_active) AS "alsoIn"
         FROM property.parking_area_street s
         JOIN property.street st ON st.id = s.street_id
        WHERE s.area_id = $1
        ORDER BY st.suburb_name, st.name, s.house_from NULLS FIRST
        LIMIT ${LIST_CAP}`, [areaId]);
  }

  async saveAreaStreet(council: string, user: string | null, dto: any) {
    const areaId = String(dto?.areaId || '');
    const streetId = String(dto?.streetId || '');
    if (!areaId || !streetId) throw new BadRequestException('Choose the area and the street.');
    const from = this.trim(dto.houseFrom);
    const to = this.trim(dto.houseTo);
    const note = this.trim(dto.segmentNote);
    /* A range with only one end is the configuration most likely to be a
       mistake and most likely to look fine: "from 1" with no end reads as a
       whole street to a person and as an open range to the matcher, and the two
       disagree the first time somebody at number 400 applies. */
    if ((from && !to) || (!from && to)) {
      throw new BadRequestException(
        'Give both ends of the house-number range, or neither. One end on its own reads as part of a street to a person and as the rest of the street to the matcher, and they disagree the first time somebody at the far end applies. If the council only knows the boundary in words, leave the numbers blank and put the words in the segment note.');
    }
    const side = ['even', 'odd'].includes(dto.side) ? dto.side : null;
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.parking_area_street
              SET house_from=$2, house_to=$3, segment_note=$4, side=$5, is_active=$6 WHERE id=$1 RETURNING id`,
          [dto.id, from, to, note, side, dto.isActive === false ? false : true]);
        if (!r.rowCount) throw new NotFoundException('That street mapping does not exist.');
        return { id: r.rows[0].id };
      }
      const r = await c.query(
        `INSERT INTO property.parking_area_street (area_id, street_id, house_from, house_to, segment_note, side, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (area_id, street_id, house_from, house_to, segment_note) DO UPDATE SET is_active=true, side=EXCLUDED.side
         RETURNING id`,
        [areaId, streetId, from, to, note, side, dto.isActive === false ? false : true]);
      return { id: r.rows[0].id };
    });
  }

  deleteAreaStreet(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.parking_area_street WHERE id=$1`, [id]);
      return { deleted: true };
    });
  }

  /**
   * WHICH AREA IS THIS PROPERTY IN.
   *
   * ===========================================================================
   * THE ONE PLACE THIS MODULE REFUSES TO GUESS
   * ===========================================================================
   * A metropolitan council publishes eighteen zones, and in its own lists one
   * whole street appears in three of them and another in five. A zone is defined
   * as a named stretch of one street between two cross-streets, in words. That
   * is not unusual and it is not sloppiness on the council's
   * part: a parking area is drawn around a parking problem, and parking problems
   * do not stop at street corners.
   *
   * A system that resolved an address to a single area by taking the first match
   * would hand a resident a permit for the wrong zone, and the resident would
   * find out when they were fined in their own street. So this returns EVERY
   * candidate and says how each was matched, and the caller must deal with more
   * than one rather than being handed an answer:
   *
   *   number-range   the address falls inside a range the council gave. This is
   *                  an answer, and a resident whose address matches exactly one
   *                  range never sees a question.
   *   whole-street   the council mapped the whole street. Also an answer, unless
   *                  another area claims the same street.
   *   segment-note   the council described part of a street in words. NEVER an
   *                  answer on its own, because the words have not been turned
   *                  into numbers and this code cannot read "between the creek
   *                  bridge and the showground entrance" off a house number.
   *
   * The ranking is deliberate: a number range beats a whole-street mapping,
   * because a council that took the trouble to give numbers was being more
   * specific, and the specific statement is the one that should win.
   */
  async areasForProperty(council: string, propertyId: string): Promise<{
    propertyId: string; address: string | null; streetId: string | null; houseNumber: string | null;
    candidates: AreaCandidate[]; resolved: AreaCandidate | null; ambiguous: boolean; reason: string | null;
  }> {
    const p = (await this.tenant.query<any>(council,
      `SELECT pp.id, pp.formatted_address AS address, pp.street_id AS "streetId",
              pp.house_number_from AS "houseNumber", pp.custom_data->>'resident_parking_area' AS "setArea"
         FROM property.property pp WHERE pp.id = $1`, [propertyId]))[0];
    if (!p) throw new NotFoundException('That property is not in the register.');
    /* Build 36: an area set on the property itself (the property form, or a
       bulk update) is the council's own answer for that property, so it is used
       before the street mapping is consulted. */
    if (p.setArea) {
      const a = (await this.tenant.query<any>(council,
        `SELECT a.id AS "areaId", a.code, a.name, a.sign_text AS "signText", NULL AS "houseFrom", NULL AS "houseTo", NULL AS "segmentNote"
           FROM property.parking_area a WHERE a.code = $1 AND a.is_active`, [p.setArea]))[0];
      if (a) {
        const cand: AreaCandidate = { ...this.areaCand(a), match: 'set-on-property' };
        return { propertyId, address: p.address, streetId: p.streetId ?? null, houseNumber: p.houseNumber, candidates: [cand], resolved: cand, ambiguous: false, reason: null };
      }
    }
    if (!p.streetId) {
      return {
        propertyId, address: p.address, streetId: null, houseNumber: p.houseNumber,
        candidates: [], resolved: null, ambiguous: false,
        reason: 'This property is not linked to a street in the council\'s register, so the parking area cannot be worked out from it. An officer can set the area by hand.',
      };
    }

    const rows = await this.tenant.query<any>(council,
      `SELECT a.id AS "areaId", a.code, a.name, a.sign_text AS "signText",
              s.house_from AS "houseFrom", s.house_to AS "houseTo", s.segment_note AS "segmentNote", s.side
         FROM property.parking_area_street s
         JOIN property.parking_area a ON a.id = s.area_id AND a.is_active
        WHERE s.street_id = $1 AND s.is_active
        ORDER BY a.seq, a.name`, [p.streetId]);

    /* The leading digits of the house number, which is all a range comparison
       can honestly use. "12A" is 12 and "1/14" is 1, which is wrong for a unit
       in a block whose street number is 14 — so a property whose number does not
       begin with a digit is NOT matched against a range at all rather than
       matched against the wrong one. */
    const num = this.houseNumberValue(p.houseNumber);
    const candidates: AreaCandidate[] = [];
    for (const r of rows) {
      const hasRange = r.houseFrom != null || r.houseTo != null;
      if (hasRange) {
        if (num == null) continue;  // cannot place it; see the note above
        const lo = this.houseNumberValue(r.houseFrom);
        const hi = this.houseNumberValue(r.houseTo);
        if (lo != null && num < lo) continue;
        if (hi != null && num > hi) continue;
        if (r.side === 'even' && num % 2 !== 0) continue;
        if (r.side === 'odd' && num % 2 === 0) continue;
        candidates.push({ ...this.areaCand(r), match: 'number-range' });
        continue;
      }
      if (r.segmentNote) { candidates.push({ ...this.areaCand(r), match: 'segment-note' }); continue; }
      if (r.side === 'even' && num != null && num % 2 !== 0) continue;
      if (r.side === 'odd' && num != null && num % 2 === 0) continue;
      candidates.push({ ...this.areaCand(r), match: 'whole-street' });
    }

    if (!candidates.length) {
      return {
        propertyId, address: p.address, streetId: p.streetId, houseNumber: p.houseNumber,
        candidates: [], resolved: null, ambiguous: false,
        reason: 'This property is not in a resident parking area, so there is no permit for it. If you believe the street should be in one, contact the council.',
      };
    }

    /* A number range is the council being specific, so it wins. Only where
       nothing more specific exists does a whole-street mapping answer, and a
       segment described in words never answers on its own. */
    const ranged = candidates.filter((x) => x.match === 'number-range');
    const whole = candidates.filter((x) => x.match === 'whole-street');
    const pick = ranged.length ? ranged : whole;
    const resolved = pick.length === 1 ? pick[0] : null;
    const ambiguous = !resolved;
    return {
      propertyId, address: p.address, streetId: p.streetId, houseNumber: p.houseNumber,
      candidates, resolved, ambiguous,
      reason: resolved ? null : (pick.length > 1
        ? `This street is in ${pick.length} parking areas (${pick.map((x) => x.name).join(', ')}), so the area has to be chosen rather than worked out. The sign in the street says which one applies outside this property.`
        : 'The council has described this part of the street in words rather than house numbers, so the area has to be chosen by a person. '
          + candidates.filter((x) => x.segmentNote).map((x) => `${x.name}: ${x.segmentNote}`).join(' · ')),
    };
  }

  private areaCand(r: any) {
    return {
      areaId: r.areaId, code: r.code, name: r.name, signText: r.signText ?? null,
      segmentNote: r.segmentNote ?? null, houseFrom: r.houseFrom ?? null, houseTo: r.houseTo ?? null,
    };
  }

  /** The leading digits of a house number, or null when it does not start with
   *  one. Null rather than zero: a property this cannot place must be left
   *  unmatched rather than matched against a range starting at 0, which would
   *  silently put every oddly-numbered address into the first area in the list. */
  private houseNumberValue(v: any): number | null {
    const m = /^(\d+)/.exec(String(v ?? '').trim());
    return m ? Number(m[1]) : null;
  }

  // ===========================================================================
  // THE TYPES, THE ENTITLEMENTS AND THE FEES
  // ===========================================================================

  /**
   * The parking permit types a council issues.
   *
   * ---- `propertyId` IS THE ONE THAT MATTERS TO A RESIDENT ------------------
   * Every type used to apply everywhere, so a resident choosing a permit was
   * shown every type the council had ever configured, including the ones for a
   * scheme on the other side of the municipality. In the worked example that
   * reads as two "Resident parking permit" entries in one dropdown, one of them
   * carrying a suburb in its NAME so the resident can tell them apart, which is
   * a naming workaround for a missing rule.
   *
   * A type now declares the areas it is issued for, and passing a property
   * narrows the list to the types that property could actually hold. A type
   * with no areas listed is issued everywhere, which is both the default and
   * the right answer for the council that runs one scheme.
   */
  listParkingTypes(council: string, opts: { publicOnly?: boolean; areaIds?: string[] | null } = {}) {
    const where: string[] = [];
    const params: any[] = [];
    if (opts.publicOnly) where.push('t.is_active');
    if (opts.areaIds) {
      /* THE AREAS ARE RESOLVED BY `areasForProperty` AND PASSED IN, rather than
         worked out again from a street mapping here. There is one piece of
         code in this module that decides which area an address is in, with its
         house-number ranges, its odd and even sides and its segment notes, and
         a second copy of that rule in a WHERE clause would be a second answer
         to the same question. The one that disagreed would be this one, and it
         would disagree by offering a permit the assessment then refuses.

         An EMPTY list is not "no restriction": it is a property the council
         could not place, and it keeps the unrestricted types while losing the
         scheme-specific ones. That is the honest answer, because the module
         does not know which scheme the address is in and offers the permits
         that do not depend on knowing. */
      params.push(opts.areaIds);
      where.push(`(
        NOT EXISTS (SELECT 1 FROM property.parking_type_area ta
                     WHERE ta.permit_type_id = pt.permit_type_id)
        OR EXISTS (SELECT 1 FROM property.parking_type_area ta
                    WHERE ta.permit_type_id = pt.permit_type_id
                      AND ta.area_id = ANY($${params.length}::uuid[]))
      )`);
    }
    return this.tenant.query(council,
      `SELECT pt.permit_type_id AS "permitTypeId", t.code, t.name, t.description,
              t.category, t.is_active AS "isActive",
              pt.kind, pt.needs_vehicle AS "needsVehicle", pt.max_vehicles AS "maxVehicles",
              pt.issues_physical AS "issuesPhysical",
              pt.passes_per_book AS "passesPerBook", pt.months_valid AS "monthsValid",
              pt.max_per_household AS "maxPerHousehold", pt.max_passes_per_year AS "maxPassesPerYear", pt.offstreet_rule AS "offstreetRule",
              pt.min_lease_months AS "minLeaseMonths", pt.allow_company_vehicle AS "allowCompanyVehicle",
              pt.max_tonnes AS "maxTonnes", pt.exclude_trailers AS "excludeTrailers",
              pt.accept_rates_record AS "acceptRatesRecord", pt.documents_required AS "documentsRequired",
              pt.require_posted_code AS "requirePostedCode", pt.eligibility_text AS "eligibilityText",
              (SELECT count(*)::int FROM property.parking_entitlement e
                WHERE e.permit_type_id = pt.permit_type_id AND e.is_active) AS "areaOverrides",
              (SELECT count(*)::int FROM property.parking_type_area ta
                WHERE ta.permit_type_id = pt.permit_type_id) AS "areaCount",
              (SELECT coalesce(json_agg(json_build_object('areaId', a.id, 'name', a.name, 'code', a.code)
                                        ORDER BY a.name), '[]'::json)
                 FROM property.parking_type_area ta
                 JOIN property.parking_area a ON a.id = ta.area_id
                WHERE ta.permit_type_id = pt.permit_type_id) AS "areas"
         FROM property.parking_type pt
         JOIN property.permit_type t ON t.id = pt.permit_type_id
        /* publicOnly means "the ones a resident may apply for", and in this
           product that is simply an ACTIVE permit type: the permit catalogue has
           no separate public flag, because every type a council switches on is
           one it is prepared to take. Named publicOnly rather than activeOnly so
           a caller from the resident side reads what it is asking for, and so
           that a future public flag has one place to land. */
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY t.name`, params);
  }

  /** The areas one type is issued for. Empty means every area. */
  listTypeAreas(council: string, permitTypeId: string) {
    return this.tenant.query(council,
      `SELECT ta.id, a.id AS "areaId", a.code, a.name
         FROM property.parking_type_area ta
         JOIN property.parking_area a ON a.id = ta.area_id
        WHERE ta.permit_type_id = $1
        ORDER BY a.name`, [permitTypeId]);
  }

  /**
   * Set which areas a type is issued for, as the WHOLE list rather than one at
   * a time.
   *
   * A set rather than an add, because the question an officer is answering is
   * "which areas is this permit for", and answering it one row at a time is how
   * a type ends up issued in an area nobody meant to leave on. An empty list is
   * a real answer and means every area.
   */
  async setTypeAreas(council: string, user: string | null, permitTypeId: string, areaIds: string[]) {
    if (!permitTypeId) throw new BadRequestException('Choose the permit type.');
    const ids = [...new Set((areaIds || []).map((x) => String(x || '').trim()).filter(Boolean))];
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT 1 FROM property.parking_type WHERE permit_type_id=$1`, [permitTypeId])).rows[0];
      if (!t) throw new NotFoundException('That is not a parking permit type.');
      if (ids.length) {
        const known = (await c.query(
          `SELECT id FROM property.parking_area WHERE id = ANY($1::uuid[])`, [ids])).rows.map((r: any) => r.id);
        if (known.length !== ids.length) {
          throw new BadRequestException('One of those parking areas is not in this council\'s register.');
        }
      }
      await c.query(
        `DELETE FROM property.parking_type_area
          WHERE permit_type_id = $1 AND NOT (area_id = ANY($2::uuid[]))`,
        [permitTypeId, ids]);
      for (const areaId of ids) {
        await c.query(
          `INSERT INTO property.parking_type_area (permit_type_id, area_id)
           VALUES ($1,$2) ON CONFLICT (permit_type_id, area_id) DO NOTHING`,
          [permitTypeId, areaId]);
      }
      return { permitTypeId, areas: ids.length, everywhere: ids.length === 0 };
    });
  }

  async saveParkingType(council: string, user: string | null, dto: any) {
    const permitTypeId = String(dto?.permitTypeId || '');
    if (!permitTypeId) throw new BadRequestException('Choose the permit type this configures.');
    const kind = ['resident', 'visitor', 'carer', 'business', 'other'].includes(dto?.kind) ? dto.kind : null;
    if (!kind) throw new BadRequestException('Say what kind of parking permit this is: resident, visitor, carer, business or other.');
    const passes = kind === 'visitor' ? this.intOr(dto.passesPerBook, 25) : null;
    if (kind === 'visitor' && (!passes || passes < 1)) {
      throw new BadRequestException('A visitor permit is a book of day passes, so say how many passes are in a book.');
    }
    const offstreet = ['ignore', 'disclose', 'refuse', 'reduce'].includes(dto?.offstreetRule) ? dto.offstreetRule : 'ignore';
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT name FROM property.permit_type WHERE id=$1`, [permitTypeId])).rows[0];
      if (!t) throw new NotFoundException('That permit type does not exist.');
      await c.query(
        `INSERT INTO property.parking_type
           (permit_type_id, kind, needs_vehicle, max_vehicles, passes_per_book, months_valid,
            max_per_household, offstreet_rule, min_lease_months, allow_company_vehicle,
            max_tonnes, exclude_trailers, accept_rates_record, documents_required,
            require_posted_code, eligibility_text, issues_physical, max_passes_per_year)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         ON CONFLICT (permit_type_id) DO UPDATE SET
           kind=EXCLUDED.kind, needs_vehicle=EXCLUDED.needs_vehicle, max_vehicles=EXCLUDED.max_vehicles,
           passes_per_book=EXCLUDED.passes_per_book, months_valid=EXCLUDED.months_valid,
           max_per_household=EXCLUDED.max_per_household, offstreet_rule=EXCLUDED.offstreet_rule,
           min_lease_months=EXCLUDED.min_lease_months, allow_company_vehicle=EXCLUDED.allow_company_vehicle,
           max_tonnes=EXCLUDED.max_tonnes, exclude_trailers=EXCLUDED.exclude_trailers,
           accept_rates_record=EXCLUDED.accept_rates_record, documents_required=EXCLUDED.documents_required,
           require_posted_code=EXCLUDED.require_posted_code, eligibility_text=EXCLUDED.eligibility_text,
           issues_physical=EXCLUDED.issues_physical,
           max_passes_per_year=EXCLUDED.max_passes_per_year`,
        [permitTypeId, kind,
          kind === 'visitor' ? false : dto.needsVehicle !== false,
          this.intOr(dto.maxVehicles, kind === 'carer' ? 3 : 1),
          passes, this.intOr(dto.monthsValid, 12),
          dto.maxPerHousehold == null || dto.maxPerHousehold === '' ? null : this.intOr(dto.maxPerHousehold, 1),
          offstreet,
          dto.minLeaseMonths == null || dto.minLeaseMonths === '' ? null : this.intOr(dto.minLeaseMonths, 6),
          dto.allowCompanyVehicle !== false,
          dto.maxTonnes == null || dto.maxTonnes === '' ? null : Number(dto.maxTonnes),
          dto.excludeTrailers === true,
          dto.acceptRatesRecord !== false,
          this.intOr(dto.documentsRequired, 1),
          dto.requirePostedCode === true,
          this.trim(dto.eligibilityText),
          /* FALSE UNLESS THE COUNCIL SAYS OTHERWISE. A council that has not
             thought about it runs the record-only scheme, which is this
             product's position and the one that needs no post. */
          dto.issuesPhysical === true,
          /* THE YEARLY CAP ON VISITOR DAYS, which this route wrote nowhere: the
             column was added with the book options, the assessment counts
             against it, and the only way to set it was a seed. Null is a real
             choice, a council with no yearly ceiling, so a blank stays blank
             rather than becoming a number. */
          kind === 'visitor' && dto.maxPassesPerYear != null && dto.maxPassesPerYear !== ''
            ? this.intOr(dto.maxPassesPerYear, 25) : null]);
      return { permitTypeId };
    });
  }

  listEntitlements(council: string, permitTypeId: string) {
    return this.tenant.query(council,
      `SELECT e.id, e.area_id AS "areaId", a.name AS "areaName", a.code AS "areaCode",
              e.max_per_household AS "maxPerHousehold", e.offstreet_rule AS "offstreetRule",
              e.min_lease_months AS "minLeaseMonths", e.reason, e.is_active AS "isActive"
         FROM property.parking_entitlement e
         JOIN property.parking_area a ON a.id = e.area_id
        WHERE e.permit_type_id = $1
        ORDER BY a.name`, [permitTypeId]);
  }

  async saveEntitlement(council: string, user: string | null, dto: any) {
    const permitTypeId = String(dto?.permitTypeId || '');
    const areaId = String(dto?.areaId || '');
    if (!permitTypeId || !areaId) throw new BadRequestException('Choose the permit type and the area.');
    const offstreet = dto?.offstreetRule == null || dto.offstreetRule === ''
      ? null
      : (['ignore', 'disclose', 'refuse', 'reduce'].includes(dto.offstreetRule) ? dto.offstreetRule : null);
    /* A REFUSAL HAS TO EXPLAIN ITSELF. An override that turns a whole area off
       and says nothing leaves a resident reading "not eligible" and an officer
       with nothing to tell them. A published exception comes with a reason and
       a good one; a council making an exception can write one too. */
    if (offstreet === 'refuse' && !this.trim(dto.reason)) {
      throw new BadRequestException(
        'Say why this area is different. A refusal with no reason reads to a resident as "not eligible" and leaves the officer on the phone with nothing to tell them, and this sentence is what they are shown instead.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.parking_entitlement
           (permit_type_id, area_id, max_per_household, offstreet_rule, min_lease_months, reason, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (permit_type_id, area_id) DO UPDATE SET
           max_per_household=EXCLUDED.max_per_household, offstreet_rule=EXCLUDED.offstreet_rule,
           min_lease_months=EXCLUDED.min_lease_months, reason=EXCLUDED.reason, is_active=EXCLUDED.is_active
         RETURNING id`,
        [permitTypeId, areaId,
          dto.maxPerHousehold == null || dto.maxPerHousehold === '' ? null : this.intOr(dto.maxPerHousehold, 1),
          offstreet,
          dto.minLeaseMonths == null || dto.minLeaseMonths === '' ? null : this.intOr(dto.minLeaseMonths, 6),
          this.trim(dto.reason), dto.isActive === false ? false : true]);
      return { id: r.rows[0].id };
    });
  }

  deleteEntitlement(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.parking_entitlement WHERE id=$1`, [id]);
      return { deleted: true };
    });
  }

  /** The book sizes a council sells for a visitor type, cheapest first. */
  listBookOptions(council: string, permitTypeId: string, concession = false) {
    return this.tenant.query(council,
      `SELECT pf.id, pf.book_passes AS passes, pf.label,
              COALESCE(pf.amount, sch.amount)::numeric AS amount
         FROM property.parking_fee pf
         LEFT JOIN property.fee_schedule sch ON sch.fee_id = pf.fee_id
              AND sch.financial_year_id = (SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
        WHERE pf.permit_type_id = $1 AND pf.is_active AND pf.concession = $2
          AND pf.book_passes IS NOT NULL
        ORDER BY pf.book_passes`, [permitTypeId, concession]);
  }

  listFees(council: string, permitTypeId: string) {
    return this.tenant.query(council,
      `SELECT pf.id, pf.from_seq AS "fromSeq", pf.concession, pf.label, pf.is_active AS "isActive",
              pf.book_passes AS "bookPasses", pf.purpose,
              /* The money, whichever way the council expressed it, resolved here
                 so the screen and the application read one number. */
              COALESCE(pf.amount, sch.amount)::numeric AS amount,
              pf.fee_id AS "feeId", f.name AS "feeName", f.gl_account_code AS "glAccount"
         FROM property.parking_fee pf
         LEFT JOIN property.fee f ON f.id = pf.fee_id
         LEFT JOIN property.fee_schedule sch ON sch.fee_id = pf.fee_id
              AND sch.financial_year_id = (SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
        WHERE pf.permit_type_id = $1
        ORDER BY pf.purpose, pf.concession, pf.from_seq`, [permitTypeId]);
  }

  async saveFee(council: string, user: string | null, dto: any) {
    const permitTypeId = String(dto?.permitTypeId || '');
    if (!permitTypeId) throw new BadRequestException('Choose the permit type.');
    const hasAmount = dto?.amount != null && dto.amount !== '';
    const hasFee = !!this.trim(dto?.feeId);
    if (hasAmount === hasFee) {
      throw new BadRequestException(
        'Give either an amount or a fee from the council\'s own fee register, not both and not neither. Two prices for one tier is a question nobody can answer, and none is a permit with no price.');
    }
    /* ---- THREE KINDS OF FEE ROW, THREE UNIQUENESS RULES ----------------
       A row carrying `book_passes` is a VISITOR BOOK OPTION, this many days for
       this price, and is unique on the size. A row whose purpose is
       `replacement` is the price of printing a permit again and is unique on
       the type. Everything else is a household SEQUENCE tier and is unique on
       the sequence. They were one constraint until book options existed, and
       the conflict target has to name whichever partial index actually governs
       the row being written, or the upsert raises rather than updating. */
    const purpose = this.trim(dto?.purpose) || 'permit';
    if (purpose !== 'permit' && purpose !== 'replacement') {
      throw new BadRequestException('A parking fee is either for the permit itself or for replacing one.');
    }
    const bookPasses = purpose === 'replacement' || dto?.bookPasses == null || dto.bookPasses === ''
      ? null : Number(dto.bookPasses);
    if (bookPasses != null && !(bookPasses >= 1 && bookPasses <= 500)) {
      throw new BadRequestException('A book holds between 1 and 500 visitor days.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        purpose === 'replacement'
          ? `INSERT INTO property.parking_fee (permit_type_id, from_seq, concession, amount, fee_id, label, is_active, book_passes, purpose)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'replacement')
             ON CONFLICT (permit_type_id, concession) WHERE purpose = 'replacement' DO UPDATE SET
               amount=EXCLUDED.amount, fee_id=EXCLUDED.fee_id, label=EXCLUDED.label, is_active=EXCLUDED.is_active
             RETURNING id`
          : bookPasses != null
          ? `INSERT INTO property.parking_fee (permit_type_id, from_seq, concession, amount, fee_id, label, is_active, book_passes, purpose)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'permit')
             ON CONFLICT (permit_type_id, book_passes, concession) WHERE book_passes IS NOT NULL DO UPDATE SET
               amount=EXCLUDED.amount, fee_id=EXCLUDED.fee_id, label=EXCLUDED.label, is_active=EXCLUDED.is_active
             RETURNING id`
          : `INSERT INTO property.parking_fee (permit_type_id, from_seq, concession, amount, fee_id, label, is_active, book_passes, purpose)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'permit')
             ON CONFLICT (permit_type_id, from_seq, concession) WHERE book_passes IS NULL AND purpose = 'permit' DO UPDATE SET
               amount=EXCLUDED.amount, fee_id=EXCLUDED.fee_id, label=EXCLUDED.label, is_active=EXCLUDED.is_active
             RETURNING id`,
        [permitTypeId, this.intOr(dto.fromSeq, 1), dto.concession === true,
          hasAmount ? Number(dto.amount) : null, hasFee ? dto.feeId : null,
          this.trim(dto.label), dto.isActive === false ? false : true, bookPasses]);
      return { id: r.rows[0].id };
    });
  }

  /**
   * WHAT IT COSTS TO HAVE A PERMIT PRINTED AGAIN.
   *
   * One price per type, with a concession variant where a council sets one, and
   * NOT priced by household sequence: a resident who loses their second permit
   * is not charged the second permit's price to have it reprinted.
   *
   * No row configured means NO FEE, and that is deliberate. A replacement fee
   * is one a council has to decide to charge; falling back to the permit's own
   * price would mean every council that never thought about it charged a
   * resident $81 for a reprint, which is the kind of default nobody notices
   * until a resident complains.
   */
  async replacementFee(council: string, permitTypeId: string, concession: boolean): Promise<{ amount: number; label: string | null; glAccount: string; configured: boolean }> {
    const row = (await this.tenant.query<any>(council,
      `SELECT pf.label, COALESCE(pf.amount, sch.amount)::numeric AS amount,
              COALESCE(f.gl_account_code, '4400') AS "glAccount"
         FROM property.parking_fee pf
         LEFT JOIN property.fee f ON f.id = pf.fee_id
         LEFT JOIN property.fee_schedule sch ON sch.fee_id = pf.fee_id
              AND sch.financial_year_id = (SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
        WHERE pf.permit_type_id = $1 AND pf.is_active AND pf.purpose = 'replacement'
          AND pf.concession = $2
        LIMIT 1`, [permitTypeId, concession]))[0];
    /* A concession holder where the council set only one replacement price pays
       that one, which is the opposite of the rule for the permit itself. The
       difference is deliberate: a council that prices a concession permit has
       made a decision about concessions, and a council with one reprint fee has
       simply decided a reprint costs what a reprint costs. */
    const fallback = concession
      ? (await this.tenant.query<any>(council,
          `SELECT pf.label, COALESCE(pf.amount, sch.amount)::numeric AS amount,
                  COALESCE(f.gl_account_code, '4400') AS "glAccount"
             FROM property.parking_fee pf
             LEFT JOIN property.fee f ON f.id = pf.fee_id
             LEFT JOIN property.fee_schedule sch ON sch.fee_id = pf.fee_id
                  AND sch.financial_year_id = (SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
            WHERE pf.permit_type_id = $1 AND pf.is_active AND pf.purpose = 'replacement'
              AND pf.concession = false
            LIMIT 1`, [permitTypeId]))[0]
      : null;
    const use = row || fallback;
    if (!use) return { amount: 0, label: null, glAccount: '4400', configured: false };
    return {
      amount: Number(use.amount || 0), label: use.label ?? null,
      glAccount: use.glAccount || '4400', configured: true,
    };
  }

  deleteFee(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.parking_fee WHERE id=$1`, [id]);
      return { deleted: true };
    });
  }

  /**
   * WHAT THIS PERMIT COSTS, given which of the household's it is.
   *
   * The highest tier at or below this sequence, so a council that lists a first
   * and a second price has also priced the third without adding a row. Falls
   * back to the permit type's own single fee when the council has configured no
   * tiers at all, which is the right answer for a scheme with one price and
   * means a council does not have to fill this in to start.
   */
  /**
   * What a permit costs.
   *
   * `seq` is which of the household's permits it is, which is what prices a
   * resident permit. `bookPasses` prices a VISITOR permit instead, because the
   * two are priced by different things and conflating them is how a council
   * ends up charging for a book of twenty-five by how many books the household
   * already has. A fee row carrying `book_passes` IS a book option: this many
   * days, this price. A council selling five days for $21, ten for $41 and
   * twenty-five for $98 has three rows.
   */
  async feeFor(council: string, permitTypeId: string, seq: number, concession: boolean, bookPasses?: number | null): Promise<{ amount: number; label: string | null; glAccount: string | null; tier: number | null; passes?: number | null }> {
    if (bookPasses) {
      /* EXACT, not "the nearest tier at or below". A book option is a thing a
         council sells, not a bracket: somebody who asked for ten days and was
         charged the five-day price has been sold something nobody offered. */
      const book = (await this.tenant.query<any>(council,
        `SELECT pf.book_passes AS "passes", pf.label,
                COALESCE(pf.amount, sch.amount)::numeric AS amount,
                COALESCE(f.gl_account_code, '4400') AS "glAccount"
           FROM property.parking_fee pf
           LEFT JOIN property.fee f ON f.id = pf.fee_id
           LEFT JOIN property.fee_schedule sch ON sch.fee_id = pf.fee_id
                AND sch.financial_year_id = (SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
          WHERE pf.permit_type_id = $1 AND pf.is_active AND pf.concession = $2 AND pf.book_passes = $3
          LIMIT 1`, [permitTypeId, concession, bookPasses]))[0];
      if (book) {
        return {
          amount: Number(book.amount || 0), label: book.label ?? null,
          glAccount: book.glAccount, tier: null, passes: Number(book.passes),
        };
      }
      const offered = (await this.listBookOptions(council, permitTypeId, concession)).map((b: any) => b.passes);
      /* A SIZE NOBODY SELLS IS REFUSED rather than priced by guesswork — but
         only where the council sells sizes at all. A council that has not set
         up book options has not made a mistake: it has one book size on the
         type and prices it like anything else, which is how this module
         worked before book options existed and still has to work. Falling
         through here is what keeps that true. */
      if (offered.length) {
        throw new BadRequestException(
          `This council does not sell a book of ${bookPasses} visitor days. It sells ${offered.join(', ')}.`);
      }
    }
    const row = (await this.tenant.query<any>(council,
      `SELECT pf.from_seq AS "fromSeq", pf.label,
              COALESCE(pf.amount, sch.amount)::numeric AS amount,
              COALESCE(f.gl_account_code, '4400') AS "glAccount"
         FROM property.parking_fee pf
         LEFT JOIN property.fee f ON f.id = pf.fee_id
         LEFT JOIN property.fee_schedule sch ON sch.fee_id = pf.fee_id
              AND sch.financial_year_id = (SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
        WHERE pf.permit_type_id = $1 AND pf.is_active AND pf.concession = $2 AND pf.from_seq <= $3
          AND pf.book_passes IS NULL AND pf.purpose = 'permit'
        ORDER BY pf.from_seq DESC LIMIT 1`, [permitTypeId, concession, seq]))[0];
    if (row) {
      return { amount: Number(row.amount || 0), label: row.label ?? null, glAccount: row.glAccount, tier: Number(row.fromSeq) };
    }
    /* NO TIER CONFIGURED. A concession asked for and no concession price set is
       NOT silently charged the full fee: a resident who ticked the box and was
       charged $81 would reasonably believe the council had refused the
       concession without saying so. It falls back to the type's fee for the
       ordinary case only, and the concession case says what happened. */
    const t = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sch.amount, t.default_fee, 0)::numeric AS amount, f.name,
              COALESCE(f.gl_account_code, '4400') AS "glAccount"
         FROM property.permit_type t
         LEFT JOIN property.fee f ON f.id = t.fee_id
         LEFT JOIN property.fee_schedule sch ON sch.fee_id = t.fee_id
              AND sch.financial_year_id = (SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
        WHERE t.id = $1`, [permitTypeId]))[0];
    return {
      amount: Number(t?.amount || 0),
      label: concession
        ? 'The council has not set a concession price for this permit, so the standard fee applies. Ask the council before paying if you hold a concession card.'
        : (t?.name ?? null),
      glAccount: t?.glAccount || '4400', tier: null,
    };
  }

  private trim(v: any): string | null {
    const s = v == null ? '' : String(v).trim();
    return s ? s : null;
  }

  private intOr(v: any, dflt: number): number {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n) : dflt;
  }

  /** A six-digit code, from the crypto source rather than Math.random.
   *  Used for the posted address check and for a permit's check code, and in
   *  both cases a predictable value is the whole of the attack. */
  private sixDigits(): string {
    return String(randomInt(0, 1_000_000)).padStart(6, '0');
  }

  private hashCode(code: string): string {
    return createHash('sha256').update(`parking:${code}`).digest('hex');
  }

  static readonly PLATE_STATES = PLATE_STATES;
  static readonly PLATE_MAX = PLATE_MAX;
  static readonly POSTED_CODE_DAYS = POSTED_CODE_DAYS;
  static readonly POSTED_CODE_ATTEMPTS = POSTED_CODE_ATTEMPTS;
  static readonly VISITOR_DAYS_AHEAD = VISITOR_DAYS_AHEAD;
}

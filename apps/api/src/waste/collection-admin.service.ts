import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * SETTING UP THE KERBSIDE SERVICE - the staff side.
 *
 * The bins, the services, the zones, and the one that actually matters at a
 * council's scale: putting forty thousand properties into them.
 *
 * ======================= ASSIGNMENT IS THE WHOLE JOB =========================
 *
 * Everything else here is a handful of rows an officer types once. The
 * assignment is the data, and a screen that assigns one property at a time is a
 * screen nobody can use: a mid-sized NSW council has thirty to sixty thousand
 * rateable properties.
 *
 * So assignment is offered three ways, and the order matters:
 *
 *   BY STREET, which is how a round is actually described. "Poplar Avenue is
 *   Tuesday, week A." A contractor's run sheet is a list of streets.
 *
 *   BY SUBURB, for the council that runs one zone per suburb, which is common
 *   in regional NSW.
 *
 *   ONE PROPERTY, for the corrections. There are always corrections: the unit
 *   block that gets a commercial service, the house on the corner the truck
 *   takes from the other street.
 *
 * All three go through one method, because they differ only in how the set of
 * properties is chosen, and two write paths would be two sets of bugs.
 *
 * ======================== IT TELLS YOU WHAT IT WILL DO =======================
 *
 * Every bulk assignment can be asked to COUNT first. An officer about to move
 * every property in Elizabeth Hills to Tuesday should see "1,240 properties"
 * before it happens, not afterwards, because there is no undo: the previous
 * assignment is overwritten and the old one was not history, it was the answer.
 * ===========================================================================*/

type Row = Record<string, any>;

@Injectable()
export class CollectionAdminService {
  constructor(private readonly tenant: TenantService) {}

  /* =========================================================================
   * BIN TYPES
   * ======================================================================= */

  listBinTypes(council: string, activeOnly = false): Promise<Row[]> {
    return this.tenant.query(council, `
      SELECT id, code, name, short_name AS "shortName", lid_colour AS "lidColour",
             lid_colour_name AS "lidColourName", goes_in AS "goesIn", keep_out AS "keepOut",
             sort_order AS "sortOrder", is_active AS "isActive",
             (SELECT count(*)::int FROM property.waste_service_bin sb WHERE sb.bin_type_id = waste_bin_type.id) AS "usedBy"
        FROM property.waste_bin_type
       ${activeOnly ? 'WHERE is_active' : ''}
       ORDER BY sort_order, name`);
  }

  async saveBinType(council: string, userId: string | null, body: Row): Promise<Row[]> {
    const name = String(body?.name ?? '').trim();
    const shortName = String(body?.shortName ?? '').trim();
    if (!name) throw new BadRequestException('Give the bin a name, as the council writes it in full.');
    if (!shortName) throw new BadRequestException('Give the bin a short name. It is what appears on a phone: "FOGO", not "Green lid food and garden organics".');
    const colour = this.colour(body?.lidColour);
    /* The colour NAME is required, and this is the accessibility rule rather
       than a nicety: the lid colour is how a resident identifies the bin, and a
       resident who cannot see the colour, or who printed the calendar in black
       and white, has only this. */
    const colourName = String(body?.lidColourName ?? '').trim();
    if (!colourName) throw new BadRequestException('Say the lid colour in words as well ("Green", "Yellow"). A resident who cannot see the colour, or who printed the calendar, has only that.');

    await this.tenant.withUser(council, userId, async (c) => {
      if (body.id) {
        const { rowCount } = await c.query(`
          UPDATE property.waste_bin_type
             SET name = $2, short_name = $3, lid_colour = $4, lid_colour_name = $5,
                 goes_in = $6, keep_out = $7, sort_order = $8, is_active = coalesce($9, is_active)
           WHERE id = $1`,
          [body.id, name, shortName, colour, colourName,
           this.text(body?.goesIn, 300), this.text(body?.keepOut, 300),
           Number(body?.sortOrder) || 100, body?.isActive]);
        if (!rowCount) throw new NotFoundException('Bin type not found');
      } else {
        const code = this.code(body?.code || shortName);
        await c.query(`
          INSERT INTO property.waste_bin_type (code, name, short_name, lid_colour, lid_colour_name, goes_in, keep_out, sort_order)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
          ON CONFLICT (code) DO NOTHING`,
          [code, name, shortName, colour, colourName,
           this.text(body?.goesIn, 300), this.text(body?.keepOut, 300), Number(body?.sortOrder) || 100]);
      }
    });
    return this.listBinTypes(council);
  }

  async removeBinType(council: string, userId: string | null, id: string): Promise<void> {
    /* Refused rather than cascaded. A bin type in use is on somebody's
       calendar; deleting it would silently remove a collection from every
       property on every service that includes it. Switching it off is the
       operation a council actually wants and it is one tick away. */
    const [used] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.waste_service_bin WHERE bin_type_id = $1`, [id]);
    if (used.n > 0) {
      throw new ConflictException(
        `This bin is part of ${used.n} service type${used.n === 1 ? '' : 's'}, so deleting it would take a collection off every property on ${used.n === 1 ? 'that service' : 'those services'}. `
        + 'Take it off the service types first, or untick Active to stop using it from now on.');
    }
    const n = await this.tenant.withUser(council, userId, async (c) =>
      (await c.query('DELETE FROM property.waste_bin_type WHERE id = $1', [id])).rowCount);
    if (!n) throw new NotFoundException('Bin type not found');
  }

  /* =========================================================================
   * SERVICE TYPES, AND THE BINS ON THEM
   * ======================================================================= */

  async listServiceTypes(council: string): Promise<Row[]> {
    const types = await this.tenant.query<any>(council, `
      SELECT st.id, st.code, st.name, st.description, st.is_public AS "isPublic",
             st.sort_order AS "sortOrder", st.is_active AS "isActive",
             (SELECT count(*)::int FROM property.waste_property_service ps WHERE ps.service_type_id = st.id) AS "propertyCount"
        FROM property.waste_service_type st ORDER BY st.sort_order, st.name`);
    const bins = await this.tenant.query<any>(council, `
      SELECT sb.id, sb.service_type_id AS "serviceTypeId", sb.bin_type_id AS "binTypeId",
             sb.frequency_weeks AS "frequencyWeeks", sb.week_offset AS "weekOffset", sb.weekday,
             sb.sort_order AS "sortOrder",
             b.name, b.short_name AS "shortName", b.lid_colour AS "lidColour", b.lid_colour_name AS "lidColourName"
        FROM property.waste_service_bin sb
        JOIN property.waste_bin_type b ON b.id = sb.bin_type_id
       ORDER BY sb.sort_order, b.sort_order`);
    for (const t of types) t.bins = bins.filter((b: Row) => b.serviceTypeId === t.id);
    return types;
  }

  async saveServiceType(council: string, userId: string | null, body: Row): Promise<Row[]> {
    const name = String(body?.name ?? '').trim();
    if (!name) throw new BadRequestException('Give the service a name, for example "3-bin residential".');
    await this.tenant.withUser(council, userId, async (c) => {
      if (body.id) {
        const { rowCount } = await c.query(`
          UPDATE property.waste_service_type
             SET name = $2, description = $3, is_public = coalesce($4, is_public),
                 sort_order = $5, is_active = coalesce($6, is_active)
           WHERE id = $1`,
          [body.id, name, this.text(body?.description, 600), body?.isPublic, Number(body?.sortOrder) || 100, body?.isActive]);
        if (!rowCount) throw new NotFoundException('Service type not found');
      } else {
        await c.query(`
          INSERT INTO property.waste_service_type (code, name, description, is_public, sort_order)
          VALUES ($1,$2,$3,coalesce($4,true),$5) ON CONFLICT (code) DO NOTHING`,
          [this.code(body?.code || name), name, this.text(body?.description, 600), body?.isPublic, Number(body?.sortOrder) || 100]);
      }
    });
    return this.listServiceTypes(council);
  }

  /** Put a bin on a service, or change how often it is collected. */
  async saveServiceBin(council: string, userId: string | null, serviceTypeId: string, body: Row): Promise<Row[]> {
    if (!body?.binTypeId) throw new BadRequestException('Choose which bin this is.');
    const freq = Number(body?.frequencyWeeks ?? 1);
    const offset = Number(body?.weekOffset ?? 0);
    if (!Number.isInteger(freq) || freq < 1 || freq > 12) {
      throw new BadRequestException('How often is a number of weeks between 1 and 12. Weekly is 1, fortnightly is 2.');
    }
    if (!Number.isInteger(offset) || offset < 0 || offset >= freq) {
      /* The constraint would catch it, but a resident's calendar being silently
         empty is what it would have caught it as. A fortnightly bin on week 2
         of a 2-week cycle matches no week at all. */
      throw new BadRequestException(
        `A ${freq}-week cycle has weeks 1 to ${freq}, so "week ${offset + 1}" is not one of them. On a fortnightly bin, choose week A or week B.`);
    }
    const weekday = body?.weekday === null || body?.weekday === undefined || body?.weekday === ''
      ? null : Number(body.weekday);
    if (weekday !== null && (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)) {
      throw new BadRequestException('The day has to be a day of the week, or left empty to use the zone\'s day.');
    }

    await this.tenant.withUser(council, userId, (c) => c.query(`
      INSERT INTO property.waste_service_bin (service_type_id, bin_type_id, frequency_weeks, week_offset, weekday, sort_order)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (service_type_id, bin_type_id)
      DO UPDATE SET frequency_weeks = EXCLUDED.frequency_weeks, week_offset = EXCLUDED.week_offset,
                    weekday = EXCLUDED.weekday, sort_order = EXCLUDED.sort_order`,
      [serviceTypeId, body.binTypeId, freq, offset, weekday, Number(body?.sortOrder) || 100]));
    return this.listServiceTypes(council);
  }

  async removeServiceBin(council: string, userId: string | null, serviceTypeId: string, id: string): Promise<void> {
    const n = await this.tenant.withUser(council, userId, async (c) => (await c.query(
      'DELETE FROM property.waste_service_bin WHERE id = $1 AND service_type_id = $2', [id, serviceTypeId])).rowCount);
    if (!n) throw new NotFoundException('That bin is not on this service type.');
  }

  /* =========================================================================
   * ZONES
   * ======================================================================= */

  listZones(council: string): Promise<Row[]> {
    return this.tenant.query(council, `
      SELECT z.id, z.code, z.name, z.weekday, z.cycle_anchor_date AS "cycleAnchorDate",
             z.notes, z.is_active AS "isActive",
             (SELECT count(*)::int FROM property.waste_property_service ps WHERE ps.zone_id = z.id) AS "propertyCount"
        FROM property.waste_zone z ORDER BY z.weekday, z.name`);
  }

  async saveZone(council: string, userId: string | null, body: Row): Promise<Row[]> {
    const name = String(body?.name ?? '').trim();
    if (!name) throw new BadRequestException('Give the collection zone a name, for example "Tuesday north".');
    const weekday = Number(body?.weekday);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw new BadRequestException('Choose the day of the week this round runs.');
    const anchor = String(body?.cycleAnchorDate ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(anchor)) {
      throw new BadRequestException('Set the week the cycle starts from, as a date. It decides which properties are on week A and which are on week B.');
    }

    await this.tenant.withUser(council, userId, async (c) => {
      if (body.id) {
        const { rowCount } = await c.query(`
          UPDATE property.waste_zone
             SET name = $2, weekday = $3, cycle_anchor_date = $4, notes = $5, is_active = coalesce($6, is_active)
           WHERE id = $1`,
          [body.id, name, weekday, anchor, this.text(body?.notes, 600), body?.isActive]);
        if (!rowCount) throw new NotFoundException('Collection zone not found');
      } else {
        await c.query(`
          INSERT INTO property.waste_zone (code, name, weekday, cycle_anchor_date, notes)
          VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO NOTHING`,
          [this.code(body?.code || name), name, weekday, anchor, this.text(body?.notes, 600)]);
      }
    });
    return this.listZones(council);
  }

  async removeZone(council: string, userId: string | null, id: string): Promise<void> {
    const [used] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.waste_property_service WHERE zone_id = $1`, [id]);
    if (used.n > 0) {
      throw new ConflictException(
        `${used.n.toLocaleString('en-AU')} propert${used.n === 1 ? 'y is' : 'ies are'} in this zone and would be left with no collection day at all. `
        + 'Move them to another zone first, or untick Active to stop using this one.');
    }
    const n = await this.tenant.withUser(council, userId, async (c) =>
      (await c.query('DELETE FROM property.waste_zone WHERE id = $1', [id])).rowCount);
    if (!n) throw new NotFoundException('Collection zone not found');
  }

  /* =========================================================================
   * ASSIGNMENT - the part that has to work at forty thousand rows
   * ======================================================================= */

  /**
   * FINDING THE STREET, THE SUBURB OR THE PROPERTY BY ITS NAME.
   *
   * The assignment below takes ids, because ids are what it should store. A
   * waste officer does not have ids; they have a contractor's run sheet that
   * says "Poplar Avenue". A screen that asks them to open the property
   * register, find the street, copy a uuid and paste it back is a screen that
   * gets used once and then abandoned, and a mistyped uuid fails either with an
   * error or, worse, silently against the wrong street.
   *
   * So this returns the id with a label a human recognises, plus how many
   * active properties are on it and how many already have a service. That last
   * number is what stops the accident: "Poplar Avenue, 48 properties, 48
   * already on a round" is a different decision from "48 properties, none on a
   * round", and an officer should see it before choosing, not afterwards.
   *
   * The counts are taken over the SAME set of active properties `assign` works
   * on, so the numbers on the screen cannot disagree with what the button does.
   */
  async searchPlaces(council: string, kind: string, q: string, limit = 20): Promise<Row[]> {
    const term = String(q ?? '').trim();
    if (term.length < 2) return [];
    const n = Math.min(Math.max(Number(limit) || 20, 1), 50);
    const like = `%${term}%`;

    if (kind === 'suburb') {
      return this.tenant.query(council, `
        SELECT s.id,
               s.name || ' ' || s.postcode AS label,
               s.state AS sub,
               (SELECT count(*)::int FROM property.property p
                  JOIN property.street st ON st.id = p.street_id
                 WHERE st.suburb_id = s.id AND p.status = 'active') AS "properties",
               (SELECT count(*)::int FROM property.property p
                  JOIN property.street st ON st.id = p.street_id
                  JOIN property.waste_property_service ps ON ps.property_id = p.id
                 WHERE st.suburb_id = s.id AND p.status = 'active') AS "assigned"
          FROM property.suburb s
         WHERE s.is_active AND (s.name ILIKE $1 OR s.postcode ILIKE $1)
         ORDER BY s.name
         LIMIT ${n}`, [like]);
    }

    if (kind === 'property') {
      return this.tenant.query(council, `
        SELECT p.id,
               p.formatted_address AS label,
               p.property_number AS sub,
               1 AS "properties",
               (SELECT count(*)::int FROM property.waste_property_service ps WHERE ps.property_id = p.id) AS "assigned"
          FROM property.property p
         WHERE p.status = 'active'
           AND (p.formatted_address ILIKE $1 OR p.property_number ILIKE $1)
         ORDER BY p.formatted_address
         LIMIT ${n}`, [like]);
    }

    /* Streets, the default, because a round is a list of streets. The suburb is
       part of the answer rather than a detail: plenty of NSW councils have two
       Church Streets and the name on its own is not an answer. */
    return this.tenant.query(council, `
      SELECT st.id,
             trim(st.name || ' ' || coalesce(t.name, '')) AS label,
             sb.name || ' ' || sb.postcode AS sub,
             (SELECT count(*)::int FROM property.property p
               WHERE p.street_id = st.id AND p.status = 'active') AS "properties",
             (SELECT count(*)::int FROM property.property p
                JOIN property.waste_property_service ps ON ps.property_id = p.id
               WHERE p.street_id = st.id AND p.status = 'active') AS "assigned"
        FROM property.street st
        JOIN property.suburb sb ON sb.id = st.suburb_id
        LEFT JOIN property.street_type t ON t.id = st.street_type_id
       WHERE st.is_active AND (st.name ILIKE $1 OR sb.name ILIKE $1)
       ORDER BY st.name, sb.name
       LIMIT ${n}`, [like]);
  }

  /**
   * Put a set of properties into a zone and onto a service.
   *
   * `scope` is one of:
   *   { propertyId }            one property
   *   { streetId }              every active property on a street
   *   { suburbId }              every active property in a suburb
   *   { unassignedOnly: true }  combined with either of the above, only the
   *                             properties that have no service yet. This is
   *                             what makes a second pass safe: an officer
   *                             correcting one street does not want the next
   *                             bulk run putting it back.
   *
   * `dryRun` counts and changes nothing. The screen calls it first, always.
   */
  async assign(council: string, userId: string | null, body: Row): Promise<Row> {
    const { zoneId, serviceTypeId, dryRun } = body ?? {};
    if (!zoneId || !serviceTypeId) throw new BadRequestException('Choose both a collection zone and a service type.');

    const [z] = await this.tenant.query<any>(council, 'SELECT name FROM property.waste_zone WHERE id = $1', [zoneId]);
    if (!z) throw new NotFoundException('Collection zone not found');
    const [st] = await this.tenant.query<any>(council, 'SELECT name FROM property.waste_service_type WHERE id = $1', [serviceTypeId]);
    if (!st) throw new NotFoundException('Service type not found');

    const where: string[] = [`p.status = 'active'`];
    const params: any[] = [];
    const bind = (v: any) => { params.push(v); return `$${params.length}`; };

    if (Array.isArray(body.propertyIds) && body.propertyIds.length) where.push(`p.id = ANY(${bind(body.propertyIds.map(String))}::uuid[])`);
    else if (body.propertyId) where.push(`p.id = ${bind(body.propertyId)}`);
    else if (body.streetId) where.push(`p.street_id = ${bind(body.streetId)}`);
    else if (body.suburbId) where.push(`p.street_id IN (SELECT id FROM property.street WHERE suburb_id = ${bind(body.suburbId)})`);
    else throw new BadRequestException('Say which properties: a list, one property, a street, or a suburb.');

    if (body.unassignedOnly === true) {
      where.push(`NOT EXISTS (SELECT 1 FROM property.waste_property_service ps WHERE ps.property_id = p.id)`);
    }

    const sql = `FROM property.property p WHERE ${where.join(' AND ')}`;
    const [count] = await this.tenant.query<any>(council, `SELECT count(*)::int AS n ${sql}`, params);

    if (dryRun === true) {
      /* What is ALREADY assigned somewhere else, named separately. "1,240
         properties" and "1,240 properties, 900 of which are currently on
         Monday north" are different decisions. */
      const [moving] = await this.tenant.query<any>(council, `
        SELECT count(*)::int AS n ${sql}
           AND EXISTS (SELECT 1 FROM property.waste_property_service ps
                        WHERE ps.property_id = p.id AND (ps.zone_id <> ${bind(zoneId)} OR ps.service_type_id <> ${bind(serviceTypeId)}))`,
        params);
      return {
        dryRun: true, matched: count.n, alreadyElsewhere: moving.n,
        zoneName: z.name, serviceName: st.name,
      };
    }

    const changed = await this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(`
        INSERT INTO property.waste_property_service (property_id, zone_id, service_type_id, effective_from, updated_by)
        SELECT p.id, ${bind(zoneId)}, ${bind(serviceTypeId)}, current_date, ${bind(userId)}
          ${sql}
        ON CONFLICT (property_id)
        DO UPDATE SET zone_id = EXCLUDED.zone_id, service_type_id = EXCLUDED.service_type_id,
                      effective_from = EXCLUDED.effective_from, updated_by = EXCLUDED.updated_by`,
        params);
      return r.rowCount ?? 0;
    });
    return { dryRun: false, assigned: changed, zoneName: z.name, serviceName: st.name };
  }

  /* =========================================================================
   * SCHEDULED KERBSIDE CLEAN-UPS (build 36)
   *
   * Two, three or four dates a year for each property, set in bulk for an area
   * and corrected one property at a time. How many a year is the council's
   * Annual Parameters figure for that year (four when the year is not set up).
   * ======================================================================= */
  async cleanupLimit(council: string, year: number): Promise<number> {
    const [r] = await this.tenant.query<any>(council, 'SELECT cleanups_per_year AS n FROM property.waste_year_config WHERE year = $1', [year]).catch(() => [] as any[]);
    return r?.n ? Number(r.n) : 4;
  }

  /**
   * Set the clean-up dates of many properties.
   *   mode 'replace' (default): for each year the dates fall in, the property's
   *                  dates in that year become exactly these.
   *   mode 'add':    the dates are added to what each property already has.
   *   clearYear:     with no dates, removes every date in that year.
   * A year may not end up with more dates than the council allows; a property
   * that would is named, and nothing is changed.
   */
  async setCleanupDates(council: string, userId: string | null, body: Row): Promise<Row> {
    const ids: string[] = Array.isArray(body?.propertyIds) ? [...new Set(body.propertyIds.map(String))] as string[] : [];
    if (!ids.length) throw new BadRequestException('No properties are selected.');
    const mode = body?.mode === 'add' ? 'add' : 'replace';
    const raw: string[] = Array.isArray(body?.dates) ? body.dates.map((x: any) => String(x || '').slice(0, 10)).filter(Boolean) : [];
    for (const d of raw) if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) throw new BadRequestException(`${d} is not a date.`);
    const dates = [...new Set(raw)].sort();
    const clearYear = body?.clearYear ? Math.floor(Number(body.clearYear)) : null;
    if (!dates.length && !clearYear) throw new BadRequestException('Enter the clean-up dates, or choose a year to clear.');
    const years = [...new Set(dates.map((d) => Number(d.slice(0, 4))))];
    for (const y of years) {
      const limit = await this.cleanupLimit(council, y);
      const inYear = dates.filter((d) => d.startsWith(String(y))).length;
      if (inYear > limit) throw new BadRequestException(`${y} allows ${limit} scheduled clean-up${limit === 1 ? '' : 's'} for each property (Annual Parameters), and ${inYear} dates were given.`);
      if (mode === 'add') {
        const over = await this.tenant.query<any>(council,
          `SELECT p.formatted_address AS address, count(cd.id)::int AS n
             FROM property.property p
             JOIN property.waste_cleanup_date cd ON cd.property_id = p.id AND extract(year FROM cd.cleanup_date) = $2 AND NOT (cd.cleanup_date = ANY($3::date[]))
            WHERE p.id = ANY($1::uuid[])
            GROUP BY p.id, p.formatted_address HAVING count(cd.id) + $4 > $5 LIMIT 5`,
          [ids, y, dates, inYear, limit]);
        if (over.length) throw new BadRequestException(`Adding these would give ${over[0].address}${over.length > 1 ? ` and ${over.length - 1} other propert${over.length === 2 ? 'y' : 'ies'}` : ''} more than ${limit} clean-ups in ${y}. Replace the year's dates instead, or change the number in Annual Parameters.`);
      }
    }
    if (body?.dryRun === true) return { dryRun: true, properties: ids.length, dates, mode };
    return this.tenant.withUser(council, userId, async (c) => {
      let removed = 0, added = 0;
      const clearYears = mode === 'replace' ? years : [];
      if (clearYear) clearYears.push(clearYear);
      for (const y of [...new Set(clearYears)]) {
        removed += (await c.query(`DELETE FROM property.waste_cleanup_date WHERE property_id = ANY($1::uuid[]) AND extract(year FROM cleanup_date) = $2`, [ids, y])).rowCount ?? 0;
      }
      if (dates.length) {
        added = (await c.query(
          `INSERT INTO property.waste_cleanup_date (property_id, cleanup_date, created_by)
           SELECT pid, d, $3 FROM unnest($1::uuid[]) pid CROSS JOIN unnest($2::date[]) d
           ON CONFLICT (property_id, cleanup_date) DO NOTHING`, [ids, dates, userId])).rowCount ?? 0;
      }
      return { dryRun: false, properties: ids.length, dates, mode, added, removed };
    });
  }

  /** Take a property off the kerbside service altogether. */
  async unassign(council: string, userId: string | null, propertyId: string): Promise<void> {
    const n = await this.tenant.withUser(council, userId, async (c) => (await c.query(
      'DELETE FROM property.waste_property_service WHERE property_id = $1', [propertyId])).rowCount);
    if (!n) throw new NotFoundException('That property has no kerbside service recorded.');
  }

  /**
   * How much of the council is set up, and what is not.
   *
   * The number that matters is `unassigned`: every one of those is a resident
   * who opens the app and is told nothing. It is the first thing on the screen
   * for that reason.
   */
  async coverage(council: string): Promise<Row> {
    const [c] = await this.tenant.query<any>(council, `
      SELECT (SELECT count(*)::int FROM property.property WHERE status = 'active') AS "activeProperties",
             (SELECT count(*)::int FROM property.waste_property_service) AS assigned,
             (SELECT count(*)::int FROM property.waste_zone WHERE is_active) AS zones,
             (SELECT count(*)::int FROM property.waste_service_type WHERE is_active) AS "serviceTypes",
             (SELECT count(*)::int FROM property.waste_bin_type WHERE is_active) AS "binTypes"`);
    c.unassigned = Math.max(0, c.activeProperties - c.assigned);
    /* A service type with no bins on it produces an empty calendar for every
       property on it, and looks exactly like a working configuration on the
       list screen. Named here because nothing else would notice. */
    c.servicesWithNoBins = (await this.tenant.query<any>(council, `
      SELECT st.id, st.name FROM property.waste_service_type st
       WHERE st.is_active
         AND NOT EXISTS (SELECT 1 FROM property.waste_service_bin sb WHERE sb.service_type_id = st.id)`));
    c.byZone = await this.tenant.query(council, `
      SELECT z.id, z.code, z.name, z.weekday,
             count(ps.property_id)::int AS properties
        FROM property.waste_zone z
        LEFT JOIN property.waste_property_service ps ON ps.zone_id = z.id
       WHERE z.is_active GROUP BY z.id, z.code, z.name, z.weekday ORDER BY z.weekday, z.name`);
    return c;
  }

  /* =========================================================================
   * PUBLISHED CHANGES (Christmas, Anzac Day, the flooded rounds)
   * ======================================================================= */

  listChanges(council: string, fromIso?: string): Promise<Row[]> {
    return this.tenant.query(council, `
      SELECT ch.id, ch.from_date AS "fromDate", ch.to_date AS "toDate", ch.reason, ch.source,
             ch.zone_id AS "zoneId", z.name AS "zoneName",
             ch.bin_type_id AS "binTypeId", b.short_name AS "binShortName", b.lid_colour AS "lidColour"
        FROM property.waste_collection_change ch
        LEFT JOIN property.waste_zone z ON z.id = ch.zone_id
        LEFT JOIN property.waste_bin_type b ON b.id = ch.bin_type_id
       WHERE ch.from_date >= coalesce($1::date, current_date - 30)
       ORDER BY ch.from_date`, [fromIso || null]);
  }

  async saveChange(council: string, userId: string | null, body: Row): Promise<Row[]> {
    const from = String(body?.fromDate ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new BadRequestException('Give the date the collection was due, as a date.');
    const to = body?.toDate ? String(body.toDate).slice(0, 10) : null;
    if (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new BadRequestException('Give the new date as a date, or leave it empty if the collection is not happening at all.');
    if (to === from) throw new BadRequestException('That is the same day. Leave the new date empty if the collection is cancelled, or choose a different day.');
    const reason = String(body?.reason ?? '').trim();
    /* Required, and this is the one field a resident reads. A changed bin day
       with no reason generates exactly the phone call it was published to
       prevent. */
    if (!reason) throw new BadRequestException('Say why, in the words a resident will read: "Anzac Day", "Flooding on the northern rounds".');

    await this.tenant.withUser(council, userId, async (c) => {
      if (body.id) {
        const { rowCount } = await c.query(`
          UPDATE property.waste_collection_change
             SET zone_id = $2, bin_type_id = $3, from_date = $4, to_date = $5, reason = $6
           WHERE id = $1`,
          [body.id, body?.zoneId || null, body?.binTypeId || null, from, to, reason.slice(0, 300)]);
        if (!rowCount) throw new NotFoundException('That change was not found.');
      } else {
        try {
          await c.query(`
            INSERT INTO property.waste_collection_change (zone_id, bin_type_id, from_date, to_date, reason, source, created_by)
            VALUES ($1,$2,$3,$4,$5,'manual',$6)`,
            [body?.zoneId || null, body?.binTypeId || null, from, to, reason.slice(0, 300), userId]);
        } catch (e: any) {
          /* The four partial unique indexes. Said as a sentence, because
             "duplicate key value violates uq_waste_change_zone_all" tells an
             officer nothing about the fact that they already published one. */
          if (String(e?.code) === '23505') {
            throw new ConflictException('There is already a published change for that date and those bins. Edit that one rather than adding a second, so residents are not told two different things.');
          }
          throw e;
        }
      }
    });
    return this.listChanges(council);
  }

  async removeChange(council: string, userId: string | null, id: string): Promise<void> {
    const n = await this.tenant.withUser(council, userId, async (c) =>
      (await c.query('DELETE FROM property.waste_collection_change WHERE id = $1', [id])).rowCount);
    if (!n) throw new NotFoundException('That change was not found.');
  }

  /**
   * Fill in the changes a public holiday causes, so an officer can see and edit
   * them rather than trusting a rule.
   *
   * The holiday RULE in settings computes silently at read time. This writes the
   * same conclusions down as published changes, which is what a council
   * actually wants before Christmas: a list on a screen it can correct, publish
   * and print, rather than arithmetic it has to trust.
   *
   * Existing rows are never touched. An officer who has already moved Christmas
   * to the Saturday has made a decision, and a "recalculate" button that undoes
   * it would be the last time anybody pressed it.
   */
  async applyHolidays(council: string, userId: string | null, body: Row): Promise<Row> {
    const from = String(body?.from ?? '').slice(0, 10) || new Date().toISOString().slice(0, 10);
    const to = String(body?.to ?? '').slice(0, 10)
      || new Date(Date.now() + 120 * 86_400_000).toISOString().slice(0, 10);
    const [s] = await this.tenant.query<any>(council,
      `SELECT holiday_rule AS rule, holiday_jurisdiction AS jur FROM property.waste_settings WHERE id = 1`);
    const rule = s?.rule || 'none';
    if (rule === 'none') {
      throw new BadRequestException(
        'No public holiday arrangement has been chosen yet. Set one on this screen first, so this knows whether your collections run as normal, move a day, or move for the rest of the week.');
    }

    const holidays = await this.tenant.query<any>(council, `
      SELECT holiday_date, name FROM property.public_holiday
       WHERE is_observed AND jurisdiction = $3 AND holiday_date BETWEEN $1 AND $2
       ORDER BY holiday_date`, [from, to, s?.jur || 'NSW']);
    if (!holidays.length) {
      throw new BadRequestException(
        `No public holidays are loaded for ${s?.jur || 'NSW'} between those dates. Load them under Administration, Public Holidays, and then come back.`);
    }

    const zones = await this.tenant.query<any>(council,
      `SELECT id, name, weekday FROM property.waste_zone WHERE is_active`);
    const proposed: Row[] = [];
    for (const h of holidays) {
      const hd = new Date(`${String(h.holiday_date).slice(0, 10)}T00:00:00Z`);
      for (const z of zones) {
        /* Which collection days this holiday touches, under the chosen rule.
           'shift' is the holiday itself. 'shift_week' is the holiday and every
           later day in the same week. */
        const monday = new Date(hd.getTime() - ((hd.getUTCDay() === 0 ? 6 : hd.getUTCDay() - 1) * 86_400_000));
        for (let i = 0; i < 7; i++) {
          const day = new Date(monday.getTime() + i * 86_400_000);
          const dow = day.getUTCDay();
          if (dow !== Number(z.weekday)) continue;
          if (day < hd) continue;                       // before the holiday: unaffected
          if (rule === 'shift' && day.getTime() !== hd.getTime()) continue;
          proposed.push({
            zoneId: z.id, zoneName: z.name,
            fromDate: day.toISOString().slice(0, 10),
            toDate: new Date(day.getTime() + 86_400_000).toISOString().slice(0, 10),
            reason: h.name,
          });
        }
      }
    }

    if (body?.dryRun === true) return { dryRun: true, proposed };

    let written = 0, kept = 0;
    await this.tenant.withUser(council, userId, async (c) => {
      for (const p of proposed) {
        const r = await c.query(`
          INSERT INTO property.waste_collection_change (zone_id, bin_type_id, from_date, to_date, reason, source, created_by)
          VALUES ($1, NULL, $2, $3, $4, 'holiday', $5)
          ON CONFLICT (from_date, zone_id) WHERE zone_id IS NOT NULL AND bin_type_id IS NULL
          DO NOTHING`,
          [p.zoneId, p.fromDate, p.toDate, String(p.reason).slice(0, 300), userId]);
        if (r.rowCount) written++; else kept++;
      }
    });
    return { dryRun: false, written, kept, proposed };
  }

  /* =========================================================================
   * SMALL HELPERS
   * ======================================================================= */

  private text(v: any, max: number): string | null {
    const t = String(v ?? '').trim();
    return t ? t.slice(0, max) : null;
  }
  private code(v: any): string {
    const c = String(v ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
    if (!c) throw new BadRequestException('That name has no letters or numbers in it to make a code from.');
    return c;
  }
  /** A hex colour, or a refusal. It is written straight into an inline style on
   *  a printed calendar and an email, so it cannot be anything else. */
  private colour(v: any): string {
    const c = String(v ?? '').trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(c)) throw new BadRequestException('Give the lid colour as a hex colour, for example #4CAF50.');
    return c.toLowerCase();
  }
}

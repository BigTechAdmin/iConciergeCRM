import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { PropertyDetailService } from './property-detail.service';
import { CollectionAdminService } from '../waste/collection-admin.service';
import { CollectionService } from '../waste/collection.service';
import { hasPermission } from '../auth/auth.decorators';
import { pointInPolygon, type LatLng } from '../gis/gis-layers.service';

/* =============================================================================
 * BULK UPDATE OF PROPERTY DATA (build 36, Changes for Claude version 6).
 *
 * Choose the properties one of four ways (the rows ticked in the property list,
 * an area drawn on the map, a whole suburb, or a street, whole or from one
 * house number to another, odd, even or both sides), count them, then change
 * any of: the planning classification, planning attributes, the kerbside
 * collection zone and service, the scheduled clean-up dates, the resident
 * parking area and the ward.
 *
 * Nothing here is a second way of doing something: attributes go through the
 * attribute code the property list always used, the zone through the kerbside
 * assignment, and the clean-up dates through the waste module. This is the one
 * place they are applied to many properties at once.
 *
 * Also the single-property kerbside panel on the property form (the zone and
 * service, each bin's day and frequency, and the clean-up dates).
 * ===========================================================================*/
type Row = Record<string, any>;
const MAX = 50000;
const UUID = /^[0-9a-f-]{36}$/i;

@Injectable()
export class PropertyBulkService {
  constructor(private readonly tenant: TenantService, private readonly detail: PropertyDetailService,
              private readonly kerbside: CollectionAdminService, private readonly collections: CollectionService) {}

  /** The properties a selection names, active ones only. */
  async resolve(council: string, sel: Row): Promise<{ ids: string[]; note: string | null; describe: string }> {
    const mode = String(sel?.mode || 'ids');
    if (mode === 'ids') {
      const ids = (Array.isArray(sel.propertyIds) ? sel.propertyIds : []).map(String).filter((x: string) => UUID.test(x));
      if (!ids.length) throw new BadRequestException('Tick the properties to update in the property list first.');
      const rows = await this.tenant.query<any>(council, `SELECT id FROM property.property WHERE id = ANY($1::uuid[]) AND status = 'active'`, [ids]);
      return { ids: rows.map((r) => r.id), note: rows.length < ids.length ? `${ids.length - rows.length} of the ticked properties are not active, so they are left out.` : null, describe: 'the ticked properties' };
    }
    if (mode === 'area') {
      const poly: LatLng[] = (Array.isArray(sel.polygon) ? sel.polygon : []).map((p: any) => [Number(p?.[0] ?? p?.lat), Number(p?.[1] ?? p?.lng)] as LatLng)
        .filter(([a, b]: LatLng) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180);
      if (poly.length < 3) throw new BadRequestException('Click at least three corners on the map to draw the area.');
      const lat = poly.map((p) => p[0]), lng = poly.map((p) => p[1]);
      const rows = await this.tenant.query<any>(council,
        `SELECT id, (geometry->'coordinates'->>1)::float8 AS lat, (geometry->'coordinates'->>0)::float8 AS lng
           FROM property.property
          WHERE status = 'active' AND geometry->>'type' = 'Point'
            AND (geometry->'coordinates'->>1)::float8 BETWEEN $1 AND $2 AND (geometry->'coordinates'->>0)::float8 BETWEEN $3 AND $4`,
        [Math.min(...lat), Math.max(...lat), Math.min(...lng), Math.max(...lng)]);
      const ids = rows.filter((r) => pointInPolygon([Number(r.lat), Number(r.lng)], poly)).map((r) => r.id);
      const [noLoc] = await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.property WHERE status = 'active' AND (geometry IS NULL OR geometry->>'type' IS DISTINCT FROM 'Point')`);
      return { ids, note: noLoc?.n ? `${noLoc.n.toLocaleString('en-AU')} active propert${noLoc.n === 1 ? 'y has' : 'ies have'} no map location, so an area cannot find ${noLoc.n === 1 ? 'it' : 'them'}. Choose by street or suburb for those.` : null, describe: 'the area drawn on the map' };
    }
    if (mode === 'suburb') {
      if (!UUID.test(String(sel.suburbId || ''))) throw new BadRequestException('Choose the suburb.');
      const rows = await this.tenant.query<any>(council,
        `SELECT p.id FROM property.property p JOIN property.street s ON s.id = p.street_id WHERE p.status = 'active' AND s.suburb_id = $1`, [sel.suburbId]);
      return { ids: rows.map((r) => r.id), note: null, describe: 'the whole suburb' };
    }
    if (mode === 'street') {
      if (!UUID.test(String(sel.streetId || ''))) throw new BadRequestException('Choose the street.');
      const from = sel.numberFrom === '' || sel.numberFrom == null ? null : Math.floor(Number(sel.numberFrom));
      const to = sel.numberTo === '' || sel.numberTo == null ? null : Math.floor(Number(sel.numberTo));
      if ((from != null && !Number.isFinite(from)) || (to != null && !Number.isFinite(to))) throw new BadRequestException('House numbers are whole numbers.');
      if (from != null && to != null && from > to) throw new BadRequestException('The From number is after the To number.');
      const side = ['odd', 'even'].includes(sel.side) ? sel.side : 'both';
      /* The leading digits of the house number, as the parking areas read them:
         a property whose number does not start with a digit is not placed in a
         number range at all, rather than in the wrong one. */
      const num = `NULLIF(substring(p.house_number_from from '^[0-9]+'), '')::int`;
      const where = [`p.status = 'active'`, `p.street_id = $1`];
      const params: any[] = [sel.streetId];
      if (from != null) { params.push(from); where.push(`${num} >= $${params.length}`); }
      if (to != null) { params.push(to); where.push(`${num} <= $${params.length}`); }
      if (side === 'odd') where.push(`${num} % 2 = 1`);
      if (side === 'even') where.push(`${num} % 2 = 0`);
      const rows = await this.tenant.query<any>(council, `SELECT p.id FROM property.property p WHERE ${where.join(' AND ')}`, params);
      const range = from == null && to == null ? 'the whole street' : `numbers ${from ?? 'the start'} to ${to ?? 'the end'}`;
      return { ids: rows.map((r) => r.id), note: (from != null || to != null || side !== 'both') ? 'Properties whose number does not start with a digit are not included in a number range or one side of the street.' : null,
        describe: `${range}${side === 'both' ? '' : `, ${side} numbers`}` };
    }
    throw new BadRequestException('Choose how to select the properties.');
  }

  /** Streets, suburbs or properties by name, with how many properties each holds (the kerbside search). */
  places(council: string, kind: string, q: string) { return this.kerbside.searchPlaces(council, kind, q); }

  async count(council: string, sel: Row) {
    const r = await this.resolve(council, sel);
    if (r.ids.length > MAX) throw new BadRequestException(`That selects ${r.ids.length.toLocaleString('en-AU')} properties; at most ${MAX.toLocaleString('en-AU')} can be updated at once. Narrow the selection.`);
    const sample = r.ids.length ? await this.tenant.query<any>(council,
      `SELECT id, property_number AS "propertyNumber", formatted_address AS address FROM property.property WHERE id = ANY($1::uuid[]) ORDER BY formatted_address LIMIT 25`, [r.ids]) : [];
    return { matched: r.ids.length, sample, note: r.note, describe: r.describe };
  }

  async apply(council: string, user: Row | null, userId: string | null, b: Row) {
    const perms: string[] = user?.permissions || [];
    const ch = b?.changes || {};
    const wants = {
      classification: ch.classificationCode !== undefined,
      attributes: Array.isArray(ch.attributes) && ch.attributes.some((a: any) => a?.attributeCode),
      zone: !!ch.zoneId || !!ch.serviceTypeId,
      cleanup: !!ch.cleanup && ((Array.isArray(ch.cleanup.dates) && ch.cleanup.dates.length) || ch.cleanup.clearYear),
      parking: ch.residentParkingArea !== undefined,
      ward: ch.ward !== undefined,
    };
    if (!Object.values(wants).some(Boolean)) throw new BadRequestException('Choose at least one thing to change.');
    if (wants.zone && !hasPermission(perms, 'admin.config')) throw new ForbiddenException('Changing the collection zone of many properties needs System configuration, because it moves their bin day and there is no undo.');
    if (wants.cleanup && !hasPermission(perms, 'waste.edit')) throw new ForbiddenException('Setting scheduled clean-up dates needs edit access to Waste Bookings.');

    const r = await this.resolve(council, b.selection || {});
    if (!r.ids.length) throw new BadRequestException('Nothing matches that selection, so nothing was changed.');
    if (r.ids.length > MAX) throw new BadRequestException(`At most ${MAX.toLocaleString('en-AU')} properties can be updated at once.`);
    if (b.confirmCount != null && Number(b.confirmCount) !== r.ids.length) {
      throw new ConflictException(`The selection now matches ${r.ids.length.toLocaleString('en-AU')} properties, not the ${Number(b.confirmCount).toLocaleString('en-AU')} counted. Count them again before applying.`);
    }
    const ids = r.ids;
    const done: string[] = [];

    /* Check everything before changing anything, so a bad code does not leave half a run. */
    const lookup = async (set: string, code: string, what: string) => {
      const [v] = await this.tenant.query<any>(council,
        `SELECT lv.id, lv.label FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id = lv.lookup_set_id WHERE ls.code = $1 AND lv.code = $2 AND lv.is_active`, [set, code]);
      if (!v) throw new BadRequestException(`"${code}" is not a ${what} on the council's list.`);
      return v;
    };
    const cls = wants.classification && ch.classificationCode ? await lookup('PROPERTY_CLASSIFICATION', String(ch.classificationCode), 'planning classification') : null;
    const park = wants.parking && ch.residentParkingArea ? await lookup('RESIDENT_PARKING_AREA', String(ch.residentParkingArea), 'resident parking area') : null;
    const ward = wants.ward && ch.ward ? await lookup('WARD', String(ch.ward), 'ward') : null;
    if (wants.zone && (!ch.zoneId || !ch.serviceTypeId)) throw new BadRequestException('Choose both the collection zone and the service.');
    if (wants.cleanup) await this.kerbside.setCleanupDates(council, userId, { ...ch.cleanup, propertyIds: ids, dryRun: true });

    if (wants.classification || wants.parking || wants.ward) {
      await this.tenant.withUser(council, userId, async (c) => {
        if (wants.classification) {
          /* Build 37: zoning is kept on each parcel, so every active parcel of the
             selected properties takes it, and the property follows its parcels. */
          await c.query(`UPDATE property.parcel pa SET zoning_id = $2, updated_at = now() FROM property.property_parcel pp
                          WHERE pp.parcel_id = pa.id AND pp.property_id = ANY($1::uuid[]) AND pa.status = 'active' AND pa.zoning_id IS DISTINCT FROM $2`, [ids, cls?.id ?? null]);
          await c.query(`UPDATE property.property SET classification_id = $2, updated_at = now() WHERE id = ANY($1::uuid[])`, [ids, cls?.id ?? null]);
        }
        for (const [key, v, on] of [['resident_parking_area', park, wants.parking], ['ward', ward, wants.ward]] as Array<[string, any, boolean]>) {
          if (!on) continue;
          if (v) await c.query(`UPDATE property.property SET custom_data = COALESCE(custom_data, '{}'::jsonb) || jsonb_build_object($2::text, $3::text), updated_at = now() WHERE id = ANY($1::uuid[])`, [ids, key, key === 'ward' ? ch.ward : ch.residentParkingArea]);
          else await c.query(`UPDATE property.property SET custom_data = COALESCE(custom_data, '{}'::jsonb) - $2::text, updated_at = now() WHERE id = ANY($1::uuid[])`, [ids, key]);
        }
      });
      if (wants.classification) done.push(cls ? `Planning classification set to ${cls.label}` : 'Planning classification cleared');
      if (wants.parking) done.push(park ? `Resident parking area set to ${park.label}` : 'Resident parking area cleared');
      if (wants.ward) done.push(ward ? `Ward set to ${ward.label}` : 'Ward cleared');
    }
    if (wants.attributes) {
      const res = await this.detail.bulkAddAttribute(council, userId, { propertyIds: ids, attributes: ch.attributes.filter((a: any) => a?.attributeCode) });
      done.push(`${res.attributes} planning attribute${res.attributes === 1 ? '' : 's'} added`);
    }
    if (wants.zone) {
      const res = await this.kerbside.assign(council, userId, { propertyIds: ids, zoneId: ch.zoneId, serviceTypeId: ch.serviceTypeId, unassignedOnly: ch.unassignedOnly === true });
      done.push(`Collection zone ${res.zoneName}, ${res.serviceName}, for ${Number(res.assigned).toLocaleString('en-AU')} propert${res.assigned === 1 ? 'y' : 'ies'}`);
    }
    if (wants.cleanup) {
      const res = await this.kerbside.setCleanupDates(council, userId, { ...ch.cleanup, propertyIds: ids });
      done.push(res.dates.length ? `Scheduled clean-up dates ${res.mode === 'add' ? 'added' : 'set'}: ${res.dates.join(', ')}` : `Scheduled clean-up dates in ${ch.cleanup.clearYear} cleared`);
    }
    return { matched: ids.length, describe: r.describe, done };
  }

  /* ---- One property: the kerbside panel on the property form ------------------- */
  async collectionOptions(council: string) {
    const year = new Date().getFullYear();
    const [zones, services] = await Promise.all([this.kerbside.listZones(council), this.kerbside.listServiceTypes(council)]);
    return {
      zones: zones.filter((z: any) => z.isActive), services: services.filter((s: any) => s.isActive),
      cleanupsPerYear: { [year]: await this.kerbside.cleanupLimit(council, year), [year + 1]: await this.kerbside.cleanupLimit(council, year + 1) },
    };
  }

  async propertyCollection(council: string, propertyId: string) {
    if (!UUID.test(propertyId)) throw new BadRequestException('That is not a property.');
    return { ...(await this.collectionOptions(council)), current: await this.collections.forProperty(council, propertyId) };
  }

  /** Save one property's zone, service and clean-up dates (the dates given replace the property's dates in the years they fall in, and in `years`). */
  async saveCollection(council: string, userId: string | null, propertyId: string, b: Row) {
    if (!UUID.test(propertyId)) throw new BadRequestException('That is not a property.');
    if (b?.zoneId || b?.serviceTypeId) {
      if (!b.zoneId || !b.serviceTypeId) throw new BadRequestException('Choose both the collection zone and the service, or neither.');
      await this.kerbside.assign(council, userId, { propertyId, zoneId: b.zoneId, serviceTypeId: b.serviceTypeId });
    } else if (b && 'zoneId' in b) {
      await this.tenant.withUser(council, userId, (c) => c.query('DELETE FROM property.waste_property_service WHERE property_id = $1', [propertyId]));
    }
    if (Array.isArray(b?.cleanupDates)) {
      const dates = b.cleanupDates.map((x: any) => String(x || '').slice(0, 10)).filter(Boolean);
      const years = new Set<number>([...(Array.isArray(b.years) ? b.years.map(Number) : []), ...dates.map((d: string) => Number(d.slice(0, 4)))]);
      for (const y of years) {
        const inYear = dates.filter((d: string) => d.startsWith(String(y)));
        if (inYear.length) await this.kerbside.setCleanupDates(council, userId, { propertyIds: [propertyId], dates: inYear, mode: 'replace' });
        else await this.kerbside.setCleanupDates(council, userId, { propertyIds: [propertyId], clearYear: y });
      }
    }
    return this.collections.forProperty(council, propertyId);
  }
}

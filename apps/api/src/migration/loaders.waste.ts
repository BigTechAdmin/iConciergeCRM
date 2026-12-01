/* =============================================================================
 * loaders.waste.ts — WHICH BINS GO TO WHICH PROPERTY, AND ON WHAT DAY.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 *
 * The waste module's configuration is two things of very different size. The
 * zones, the service types and the bin types are a handful of rows a council
 * sets on a screen: a council has between two and twelve collection zones and
 * three or four service types, and each one is a decision rather than a value.
 *
 * The per-property assignment is the other thing. EVERY RATEABLE PROPERTY has a
 * collection zone and a service, which for a medium council is twenty to sixty
 * thousand rows, and it is the one dataset in the module a council certainly
 * holds as a file, because its contractor is paid from it and its own calendar
 * is generated from it.
 *
 * There was no loader. "Set Up Your Council" offered a council with forty-two
 * thousand properties no way at all to say which day each one is collected on,
 * and the resident app's single most-asked question — when is my bin out — had
 * no data behind it on the day of go-live.
 *
 *   7.45  Property Waste Services   property.waste_property_service
 *
 * ---- WHAT IS REFUSED, AND WHY ----------------------------------------------
 *
 * 1. A ZONE OR SERVICE TYPE THAT IS NOT SET UP. Refused by name, and the refusal
 *    says which screen to set it up on. A council's extract will name its zones
 *    as its contractor knows them, and the first run of this file is where the
 *    two vocabularies are reconciled; silently dropping the row would leave a
 *    property with no collection and nothing on any screen saying so.
 *
 * 2. A PROPERTY THAT IS NOT IN THE REGISTER. Refused, because a collection day
 *    for an address this council does not rate is either a neighbouring
 *    council's property or a typo, and both are worth seeing.
 *
 * ---- AND THE CHECK THAT MATTERS ON GO-LIVE DAY -----------------------------
 *
 * The report counts the properties with NO service. That number is the answer
 * to "how many residents will open the app and be told nothing", and it is the
 * only number in this module worth looking at before go-live. A council whose
 * extract covered its urban area and not its villages sees it here rather than
 * from the first fortnight of complaints.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import type {
  ApplyOutcome, IndexQuery, LoaderDefinition, PrepareResult,
} from './loader.types';
import { dateCell, lookupIndex, resolveLookup, viaClient } from './loaders';

const WASTE_REF = {
  zones: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.waste_zone WHERE is_active ORDER BY code`),
    'the collection zones set up on Waste, then Zones'),
  serviceTypes: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.waste_service_type WHERE is_active ORDER BY code`),
    'the service types set up on Waste, then Service Types'),
  properties: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, property_number AS code, formatted_address AS label FROM property.property`),
    'the Properties loaded at step 1.5'),
};

/* =========================================================================
 *  7.45  THE PER-PROPERTY SERVICE
 * ====================================================================== */
export function wastePropertyServices(): LoaderDefinition {
  return {
    key: 'waste_property_services', module: 'waste', label: 'Property Waste Services', order: 7.45,
    dependsOn: ['property'],
    /* Sixty thousand rows at the default chunk size is a progress bar that
       moves four times. Smaller chunks, so an operator watching it can tell the
       difference between slow and stopped. */
    chunkSize: 500,
    naturalKey: {
      field: 'propertyNumber', label: 'Property Number',
      describe: 'A property has exactly one waste service, so the property identifies the row. Re-loading the same file updates each property\'s service rather than adding a second one, which is what makes this the right file to re-run after a zone boundary changes.',
    },
    guidance: 'One row per property: which collection zone it is in and which service it gets. This is the file the council\'s waste contractor is paid from, so it is the one to extract from rather than re-typing. The zones and service types have to exist before this will load, and they are set up on the Waste screens: a council has a handful of each and every one carries a collection weekday and a cycle anchor date, which are decisions rather than data. Any property this file does not mention has NO collection in the resident app, so the report below counts them and that number is worth reading before go-live.',
    fields: [
      { code: 'propertyNumber', label: 'Property Number', required: true, kind: 'lookup',
        hint: 'As loaded at step 1.5. The council\'s own property or assessment number.',
        accepts: (o) => WASTE_REF.properties(o.query) },
      { code: 'zoneCode', label: 'Collection Zone', required: true, kind: 'lookup',
        hint: 'The zone code, as set up on Waste, then Zones',
        accepts: (o) => WASTE_REF.zones(o.query) },
      { code: 'serviceTypeCode', label: 'Service', required: true, kind: 'lookup',
        hint: 'The service type code, as set up on Waste, then Service Types',
        accepts: (o) => WASTE_REF.serviceTypes(o.query) },
      { code: 'effectiveFrom', label: 'In Place Since', kind: 'date',
        hint: 'When this service started at the property. Blank is fine.' },
      { code: 'notes', label: 'Notes', hint: 'For officers. e.g. bins presented in the rear lane' },
    ],
    sample: ['P100001', 'MON_NORTH', 'RES_3BIN', '2019-07-01', 'Bins presented in the rear lane'],

    prepare: async (ctx) => ({
      properties: await WASTE_REF.properties(viaClient(ctx)),
      zones: await WASTE_REF.zones(viaClient(ctx)),
      serviceTypes: await WASTE_REF.serviceTypes(viaClient(ctx)),
    }),

    async validate(ctx, row, prep: PrepareResult) {
      if (!prep.zones.byKey.size) {
        throw new BadRequestException(
          'No collection zones are set up, so no property can be put in one. Set the zones up on Waste, then Zones: each one carries the weekday it is collected on and the date its fortnightly cycle is anchored to, which this file cannot supply.');
      }
      if (!prep.serviceTypes.byKey.size) {
        throw new BadRequestException(
          'No waste service types are set up, so no property can be given one. Set them up on Waste, then Service Types, with the bins each service includes and how often each bin is collected.');
      }
      const propertyId = resolveLookup(prep.properties, ctx.cell(row, 'propertyNumber'), 'Property Number', { required: true })!;
      const zoneId = resolveLookup(prep.zones, ctx.cell(row, 'zoneCode'), 'Collection Zone', { required: true })!;
      const serviceTypeId = resolveLookup(prep.serviceTypes, ctx.cell(row, 'serviceTypeCode'), 'Service', { required: true })!;
      return {
        line: row.line,
        naturalKey: propertyId,
        data: {
          propertyId, zoneId, serviceTypeId,
          effectiveFrom: dateCell(ctx, row, 'effectiveFrom', 'In Place Since'),
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT id, property_id FROM property.waste_property_service WHERE property_id = ANY($1::uuid[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.property_id as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        /* `xmax = 0` is how this product tells an INSERT from an UPDATE through
           an upsert everywhere else, and it is what decides whether the row is
           recorded for revert: reverting a batch must delete the rows it
           created and must never delete a service that was already there. */
        const ins = await ctx.c.query(
          `INSERT INTO property.waste_property_service (property_id, zone_id, service_type_id, effective_from, notes)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (property_id) DO UPDATE
             SET zone_id = EXCLUDED.zone_id, service_type_id = EXCLUDED.service_type_id,
                 effective_from = COALESCE(EXCLUDED.effective_from, property.waste_property_service.effective_from),
                 notes = COALESCE(EXCLUDED.notes, property.waste_property_service.notes),
                 updated_at = now()
           RETURNING id, (xmax = 0) AS inserted`,
          [d.propertyId, d.zoneId, d.serviceTypeId, d.effectiveFrom, d.notes]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.waste_property_service', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT (SELECT count(*)::int FROM property.waste_property_service) AS served,
                (SELECT count(*)::int FROM property.property) AS properties`)).rows[0];
      const missing = Math.max(0, r.properties - r.served);
      const examples = (await ctx.c.query(
        `SELECT p.formatted_address AS a FROM property.property p
          WHERE NOT EXISTS (SELECT 1 FROM property.waste_property_service s WHERE s.property_id = p.id)
          ORDER BY p.formatted_address LIMIT 8`)).rows.map((x: any) => x.a);
      /* ZONES WITH NOTHING IN THEM. A zone a council set up and this file never
         names is either a zone that has been renamed or an extract that stopped
         short, and both of them look like finished configuration. */
      const emptyZones = (await ctx.c.query(
        `SELECT z.name FROM property.waste_zone z
          WHERE z.is_active
            AND NOT EXISTS (SELECT 1 FROM property.waste_property_service s WHERE s.zone_id = z.id)
          ORDER BY z.name LIMIT 8`)).rows.map((x: any) => x.name);
      return {
        checks: [
          {
            key: 'waste_services_loaded', label: 'Properties with a collection',
            state: r.served > 0 ? 'ok' : 'fail',
            count: r.served,
            detail: r.served > 0
              ? `${r.served} of ${r.properties} propert(ies) have a waste service.`
              : 'No property has a waste service, so every resident opening the app is told nothing about their bins and the collection calendar generates no rounds.',
          },
          {
            key: 'waste_services_missing', label: 'Properties with no collection at all',
            state: missing ? 'warn' : 'ok',
            count: missing,
            detail: missing
              ? `${missing} propert(ies) in the register have no waste service, so a resident at any of them opens the app and is told nothing. Some are genuinely not serviced: vacant land, a reserve, a property on a private collection. Check these are those. A council whose extract covered its urban area and not its villages finds out here or from the first fortnight of complaints.`
              : 'Every property in the register has a waste service.',
            examples,
          },
          {
            key: 'waste_zones_empty', label: 'Collection zones with no properties in them',
            state: emptyZones.length ? 'warn' : 'ok',
            count: emptyZones.length,
            detail: emptyZones.length
              ? `${emptyZones.length} active zone(s) have no properties in them. A zone looks like finished configuration on every screen in the module and collects nothing, so this is usually a zone that has been renamed since the extract was taken.`
              : 'Every active collection zone has properties in it.',
            examples: emptyZones,
          },
        ],
      };
    },
  };
}

export function wasteLoaders(): LoaderDefinition[] {
  return [wastePropertyServices()];
}

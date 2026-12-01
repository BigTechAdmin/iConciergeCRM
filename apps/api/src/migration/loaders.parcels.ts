/* =============================================================================
 * loaders.parcels.ts: THE PARCELS OF A PROPERTY, AND THEIR ATTRIBUTES (build 37).
 *
 * Changes for Claude version 7: a property can be made of several parcels, each
 * with its own title, zoning, owners and attributes. The Properties file can
 * carry ONE title per property (Lot, Plan, Title Type), which is enough for most
 * properties and was the only way a parcel could arrive. A property of three
 * lots had nowhere to put the other two.
 *
 *   1.55  Parcels and Titles     property.parcel + property.property_parcel
 *   1.6   Property Attributes    property.property_attribute
 *
 * Ownership of one parcel is a column on the Ownership file (Parcel).
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import type { ApplyOutcome, IndexQuery, LoaderContext, LoaderDefinition, PrepareResult } from './loader.types';
import { boolCell, dateCell, lookupIndex, numberCell, resolveLookup, viaClient } from './loaders';

const PARCEL_REF = {
  properties: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, property_number AS code, formatted_address AS label FROM property.property`),
    'the Properties loaded at step 1.5'),
  titleTypes: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.title_type ORDER BY name`), 'the title types on Properties, then Title Types'),
  zones: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT lv.id, lv.code, lv.label FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id = lv.lookup_set_id WHERE ls.code = 'PROPERTY_CLASSIFICATION' AND lv.is_active ORDER BY lv.sort_order, lv.label`),
    'the Property Classification (Zoning) list'),
  attributes: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT lv.id, lv.code, lv.label FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id = lv.lookup_set_id WHERE ls.code = 'PROPERTY_ATTRIBUTE' AND lv.is_active ORDER BY lv.label`),
    'the property attribute list (Administration, Property Attributes)'),
};

/** "lot=12; section=3; plan=245113" as a title's fields. */
export function titleFieldsCell(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(raw || '').split(/[;\n]/)) {
    const m = part.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*[=:]\s*(.+?)\s*$/);
    if (m) out[m[1].toLowerCase()] = m[2];
  }
  return out;
}

/** A parcel of a property, by its parcel number or its title as it reads. */
export async function findParcelOf(ctx: LoaderContext, propertyId: string, raw: string): Promise<{ id: string; number: string } | null> {
  const v = String(raw || '').trim();
  if (!v) return null;
  const r = await ctx.c.query(
    `SELECT pa.id, pa.parcel_number FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id
      WHERE pp.property_id = $1 AND (pa.parcel_number = $2 OR lower(pa.formatted_title) = lower($2))
      ORDER BY (pa.status = 'active') DESC LIMIT 1`, [propertyId, v]);
  if (!r.rowCount) throw new BadRequestException(`The property has no parcel "${v}". Give its parcel number or its title as it reads (for example Lot 12 DP 758394), and load Parcels and Titles first.`);
  return { id: r.rows[0].id, number: r.rows[0].parcel_number };
}

function parcels(): LoaderDefinition {
  return {
    key: 'parcels', module: 'property', label: 'Parcels and Titles', order: 1.55,
    dependsOn: ['property'],
    naturalKey: {
      field: 'propertyNumber', label: 'Property Number + Title',
      describe: 'One parcel of one property, known by its title (title type and fields), or by its parcel number when you give one. Re-loading the file updates each parcel\'s zoning, area and entitlement rather than adding the parcel again.',
    },
    guidance: 'One row per parcel. A property made of three lots has three rows with the same Property Number. Give the title as the Title Type and either Title Fields (lot=12; section=3; plan=245113), or Lot, Section and Plan. Each parcel has its own Zoning; the property shows its largest parcel\'s zoning. A property loaded with a Lot and Plan on the Properties file already has that parcel, and a row here with the same title updates it.',
    fields: [
      { code: 'propertyNumber', label: 'Property Number', required: true, kind: 'lookup', hint: 'As loaded at step 1.5',
        accepts: (o) => PARCEL_REF.properties(o.query) },
      { code: 'parcelNumber', label: 'Parcel Number', hint: 'Your own parcel number, if you have one. Blank generates one.' },
      { code: 'titleType', label: 'Title Type', required: true, kind: 'lookup', hint: 'DP, SP, LOT_SEC_POR_SH (Norfolk Island), VOL_FOLIO and the rest on Properties, then Title Types',
        accepts: (o) => PARCEL_REF.titleTypes(o.query) },
      { code: 'titleFields', label: 'Title Fields', hint: 'All the title\'s fields, for example lot=144; section=22; portion=37o9; sheet=61' },
      { code: 'lot', label: 'Lot' },
      { code: 'section', label: 'Section' },
      { code: 'plan', label: 'Plan Number', hint: 'The DP or SP number, digits only' },
      { code: 'zoning', label: 'Zoning', kind: 'lookup', hint: 'This parcel\'s own zoning: R1, R2, E1 and the rest',
        accepts: (o) => PARCEL_REF.zones(o.query) },
      { code: 'landArea', label: 'Land Area (m2)', kind: 'number' },
      { code: 'lpiLotId', label: 'LPI Lot ID', hint: 'e.g. 12//DP758394' },
      { code: 'unitEntitlement', label: 'Unit Entitlement', kind: 'number', hint: 'For a strata lot' },
    ],
    sample: ['P100001', '', 'DP', 'lot=12; plan=758394', '', '', '', 'R2', '650', '12//DP758394', ''],

    prepare: async (ctx) => ({
      properties: await PARCEL_REF.properties(viaClient(ctx)),
      titleTypes: await PARCEL_REF.titleTypes(viaClient(ctx)),
      zones: await PARCEL_REF.zones(viaClient(ctx)),
      fieldsOf: new Map<string, Array<{ code: string; label: string; is_required: boolean }>>(),
      ttCode: new Map<string, string>(),
    }),

    async validate(ctx, row, prep: PrepareResult) {
      const propertyId = resolveLookup(prep.properties, ctx.cell(row, 'propertyNumber'), 'Property Number', { required: true })!;
      const ttId = resolveLookup(prep.titleTypes, ctx.cell(row, 'titleType'), 'Title Type', { required: true })!;
      if (!prep.fieldsOf.has(ttId)) {
        prep.fieldsOf.set(ttId, (await ctx.c.query(`SELECT code, label, is_required FROM property.title_type_field WHERE title_type_id=$1 ORDER BY display_order`, [ttId])).rows);
        prep.ttCode.set(ttId, (await ctx.c.query(`SELECT code FROM property.title_type WHERE id=$1`, [ttId])).rows[0].code);
      }
      let fields = titleFieldsCell(ctx.cell(row, 'titleFields'));
      for (const k of ['lot', 'section', 'plan']) { const v = ctx.cell(row, k); if (v && !fields[k]) fields[k] = v; }
      const defs = prep.fieldsOf.get(ttId);
      if (defs.length) {
        const kept: Record<string, string> = {};
        for (const f of defs) { const v = String(fields[f.code] ?? '').trim(); if (v) kept[f.code] = v.slice(0, 60); else if (f.is_required) throw new BadRequestException(`The ${f.label} is needed for a ${prep.ttCode.get(ttId)} title.`); }
        fields = kept;
      }
      if (!Object.keys(fields).length) throw new BadRequestException('Give the title, as Title Fields or as Lot, Section and Plan.');
      const sorted = Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)));
      const parcelNumber = ctx.cell(row, 'parcelNumber') || null;
      return {
        line: row.line,
        naturalKey: parcelNumber ? `N|${parcelNumber}` : `T|${propertyId}|${ttId}|${JSON.stringify(sorted)}`,
        data: {
          propertyId, ttId, fields: sorted, parcelNumber,
          zoningId: resolveLookup(prep.zones, ctx.cell(row, 'zoning'), 'Zoning'),
          landArea: numberCell(ctx, row, 'landArea', 'Land Area (m2)'),
          lpiLotId: ctx.cell(row, 'lpiLotId') || null,
          unitEntitlement: numberCell(ctx, row, 'unitEntitlement', 'Unit Entitlement'),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const out = new Map<string, string>();
      for (const k of keys) {
        if (k.startsWith('N|')) {
          const r = await ctx.c.query(`SELECT id FROM property.parcel WHERE parcel_number = $1`, [k.slice(2)]);
          if (r.rowCount) out.set(k, r.rows[0].id);
          continue;
        }
        const [, propertyId, ttId, json] = k.split('|');
        const rest = k.split('|').slice(3).join('|') || json;
        const r = await ctx.c.query(
          `SELECT pa.id FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id
            WHERE pp.property_id = $1 AND pa.title_type_id = $2 AND pa.title_fields = $3::jsonb AND pa.status = 'active' LIMIT 1`, [propertyId, ttId, rest]);
        if (r.rowCount) out.set(k, r.rows[0].id);
      }
      return out;
    },

    apply: async (ctx, rows, _prep, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          const before = (await ctx.c.query(`SELECT zoning_id, land_area, lpi_lot_id, unit_entitlement, title_fields FROM property.parcel WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(
            `UPDATE property.parcel SET zoning_id = COALESCE($2, zoning_id), land_area = COALESCE($3, land_area), lpi_lot_id = COALESCE($4, lpi_lot_id),
                    unit_entitlement = COALESCE($5, unit_entitlement), title_type_id = $6, title_fields = $7::jsonb, updated_by = $8 WHERE id = $1`,
            [id, d.zoningId, d.landArea, d.lpiLotId, d.unitEntitlement, d.ttId, JSON.stringify(d.fields), ctx.userId]);
          await ctx.c.query(`INSERT INTO property.property_parcel (property_id, parcel_id, relationship)
                             SELECT $1, $2, CASE WHEN EXISTS (SELECT 1 FROM property.property_parcel WHERE property_id = $1) THEN 'associated' ELSE 'primary' END
                              WHERE NOT EXISTS (SELECT 1 FROM property.property_parcel WHERE property_id = $1 AND parcel_id = $2)`, [d.propertyId, id]);
          ctx.record('property.parcel', id, 'update', before);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const number = d.parcelNumber || await ctx.seq('PARCEL_NUMBER');
        if (d.parcelNumber) ctx.claimSequence('PARCEL_NUMBER', d.parcelNumber);
        const pid = (await ctx.c.query(
          `INSERT INTO property.parcel (parcel_number, title_type_id, title_fields, land_area, lpi_lot_id, unit_entitlement, zoning_id, jurisdiction, created_by, updated_by)
           VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7,COALESCE((SELECT jurisdiction FROM property.title_type WHERE id=$2),'NSW'),$8,$8) RETURNING id`,
          [number, d.ttId, JSON.stringify(d.fields), d.landArea, d.lpiLotId, d.unitEntitlement, d.zoningId, ctx.userId])).rows[0].id;
        await ctx.c.query(`INSERT INTO property.property_parcel (property_id, parcel_id, relationship)
                           VALUES ($1, $2, CASE WHEN EXISTS (SELECT 1 FROM property.property_parcel WHERE property_id = $1) THEN 'associated' ELSE 'primary' END)`, [d.propertyId, pid]);
        ctx.record('property.parcel', pid, 'insert');
        out.push({ line: r.line, action: 'insert', id: pid, naturalKey: number });
      }
      return out;
    },
  };
}

function propertyAttributes(): LoaderDefinition {
  return {
    key: 'property_attributes', module: 'property', label: 'Property Attributes', order: 1.6,
    dependsOn: ['property'],
    naturalKey: {
      field: 'propertyNumber', label: 'Property Number + Attribute + Parcel',
      describe: 'One attribute on one property, or on one parcel of it. Re-loading the file updates the message and dates rather than adding the attribute again.',
    },
    guidance: 'One row per attribute: the property, the attribute code (from Administration, Property Attributes), and, where it applies to one parcel only, that parcel\'s number or title. Blank Parcel means the whole property.',
    fields: [
      { code: 'propertyNumber', label: 'Property Number', required: true, kind: 'lookup', hint: 'As loaded at step 1.5',
        accepts: (o) => PARCEL_REF.properties(o.query) },
      { code: 'parcel', label: 'Parcel', hint: 'The parcel number or title it applies to. Blank means the whole property.' },
      { code: 'attribute', label: 'Attribute', required: true, kind: 'lookup', hint: 'The attribute code or name, for example HERITAGE or Bush fire prone land',
        accepts: (o) => PARCEL_REF.attributes(o.query) },
      { code: 'message', label: 'Message', hint: 'e.g. Refer to notation 2024/123' },
      { code: 'printOnCertificate', label: 'Show on Certificate', kind: 'boolean', hint: 'Y to print it on planning certificates' },
      { code: 'startDate', label: 'Start Date', kind: 'date' },
      { code: 'endDate', label: 'End Date', kind: 'date' },
    ],
    sample: ['P100001', '', 'HERITAGE', 'Local heritage item I123', 'Y', '01/07/2020', ''],

    prepare: async (ctx) => ({
      properties: await PARCEL_REF.properties(viaClient(ctx)),
      attributes: await PARCEL_REF.attributes(viaClient(ctx)),
    }),

    async validate(ctx, row, prep: PrepareResult) {
      const propertyId = resolveLookup(prep.properties, ctx.cell(row, 'propertyNumber'), 'Property Number', { required: true })!;
      const attributeId = resolveLookup(prep.attributes, ctx.cell(row, 'attribute'), 'Attribute', { required: true })!;
      const parcel = await findParcelOf(ctx, propertyId, ctx.cell(row, 'parcel'));
      const start = dateCell(ctx, row, 'startDate', 'Start Date');
      const end = dateCell(ctx, row, 'endDate', 'End Date');
      if (start && end && end < start) throw new BadRequestException(`This attribute ends (${end}) before it starts (${start}).`);
      return {
        line: row.line,
        naturalKey: `${propertyId}|${attributeId}|${parcel?.id || ''}`,
        data: { propertyId, attributeId, parcelId: parcel?.id || null, message: ctx.cell(row, 'message') || null,
          print: boolCell(ctx, row, 'printOnCertificate', 'Show on Certificate'), start, end },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.k, a.id FROM unnest($1::text[]) AS u(k)
           JOIN property.property_attribute a ON a.property_id = split_part(u.k,'|',1)::uuid AND a.attribute_value_id = split_part(u.k,'|',2)::uuid
            AND a.parcel_id IS NOT DISTINCT FROM NULLIF(split_part(u.k,'|',3),'')::uuid`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
    },

    apply: async (ctx, rows, _prep, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          const before = (await ctx.c.query(`SELECT message, print_on_certificate, start_date, end_date FROM property.property_attribute WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(`UPDATE property.property_attribute SET message = COALESCE($2, message), print_on_certificate = $3, start_date = COALESCE($4::date, start_date), end_date = $5::date WHERE id = $1`,
            [id, d.message, d.print, d.start, d.end]);
          ctx.record('property.property_attribute', id, 'update', before);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const nid = (await ctx.c.query(
          `INSERT INTO property.property_attribute (property_id, attribute_value_id, parcel_id, message, print_on_certificate, start_date, end_date, created_by)
           VALUES ($1,$2,$3,$4,$5,COALESCE($6::date, current_date),$7::date,$8) RETURNING id`,
          [d.propertyId, d.attributeId, d.parcelId, d.message, d.print, d.start, d.end, ctx.userId])).rows[0].id;
        ctx.record('property.property_attribute', nid, 'insert');
        out.push({ line: r.line, action: 'insert', id: nid });
      }
      return out;
    },
  };
}

export function parcelLoaders(): LoaderDefinition[] { return [parcels(), propertyAttributes()]; }

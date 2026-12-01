/* =============================================================================
 * THE THREE REGISTERS, AT CUTOVER: CEMETERIES, LEASES AND LEGAL DOCUMENTS.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 *
 * The registers were built on 19 October and the wizard could not load a row of
 * any of them. The cemetery register is the largest single volume in the
 * product — a council that has buried people since 1884 has tens of thousands
 * of interments — and it is a STATE ARCHIVE under GA28 and FA428: the record is
 * required to be kept permanently, and it is the thing a family asks for when
 * they come to the counter looking for a grandparent. There is no version of a
 * cutover in which somebody keys it.
 *
 * ---- WHAT IS HERE -----------------------------------------------------------
 *
 *   6.84   cemeteries            property.cemetery
 *   6.845  cemetery_sections     property.cemetery_section       needs cemeteries
 *   6.85   cemetery_plots        property.cemetery_plot          needs sections
 *   6.86   cemetery_rights       property.cemetery_right         needs plots
 *   6.87   cemetery_interments   property.cemetery_interment     needs plots
 *   6.875  cemetery_memorials    property.cemetery_memorial      needs plots
 *   6.88   leases                property.lease_agreement
 *   6.885  lease_charges         property.lease_charge           needs leases
 *   6.89   legal_documents       property.legal_document
 *
 * ---- THE DECISION THAT SHAPES THE CEMETERY LOAD ----------------------------
 *
 * A PLOT'S STATUS IS NOT LOADED. IT IS COMPUTED.
 *
 * `cemetery_plot.status`, `interment_count` and `right_count` are maintained by
 * `property.cemetery_recalc_plot()` from the rights and the interments that
 * exist, and seeded by `property.cemetery_plot_status()` on insert. That is the
 * design: a plot is occupied because somebody is in it, not because a column
 * says so. So this load writes the two statuses that are decisions about the
 * GROUND — `unavailable` and `reclaimed` — and lets the other four follow from
 * the rights and interments that come next.
 *
 * It is worth being plain about what the alternative would do. A file that said
 * "occupied" on nine thousand plots, loaded as written, gives a council a map
 * that looks complete before a single interment has been loaded. Nobody can
 * then tell the difference between a plot that is occupied and a plot whose
 * interment was never extracted — which is the single most likely thing to go
 * wrong in a cemetery migration, and the one a family discovers at the counter.
 * So the file's own status is kept as a CHECK on the migration ledger, and the
 * interments load reports how many plots the council called occupied that have
 * nobody in them.
 *
 * ---- AND WHY THE INTERMENT LOAD IS LOOSER THAN THE SCREEN -------------------
 *
 * The screen refuses to add an interment to a plot that is already at capacity,
 * and it is right to: adding a fifth person to a four-person vault is a
 * decision somebody is making today. The LOAD does not refuse it, because it is
 * not making a decision — it is recording what is already in the ground. The
 * ground is the fact; the capacity is somebody's record of it, and on a register
 * kept on cards since 1884 the record is the thing that is wrong. So the load
 * takes the history and REPORTS the plots that hold more than their capacity
 * says, which is a list a council can work through.
 *
 * ---- THE DECISION THAT SHAPES THE LEASE LOAD -------------------------------
 *
 * A RENT SCHEDULE WITHOUT "INVOICED TO" IS REFUSED ON A LIVE LEASE.
 *
 * `lease_charge.invoiced_to` is the last day already billed, and the rent run
 * raises the next invoice from the day after it. A charge loaded without one
 * bills from `effective_from`, so the first rent run after go-live sends the
 * tenant of a 1998 lease an invoice for twenty-eight years of rent. The refusal
 * names the fix: the day before go-live, if the old system has been billing it.
 *
 * ---- AND ONE THING THIS LOAD DELIBERATELY CANNOT DO ------------------------
 *
 * THERE IS NO CAUSE OF DEATH COLUMN, and that is not an omission.
 *
 * `cemetery_interment.cause_of_death` is read-gated on `registers.sensitive`
 * and written through a route of its own gated on the same permission, because
 * a field an ordinary save CAN set is a field an ordinary save DOES set — and
 * an officer who could enter one through the ordinary form would not be allowed
 * to read it back. A migration load is an ordinary save. Giving it a cause of
 * death column would be a way to write the most sensitive field in the register
 * while holding only `migration.run`, which is the whole of that gate defeated
 * by a CSV header.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  ApplyOutcome, LoaderCheck, LoaderContext, LoaderDefinition, LookupIndex,
  MappedRow, PrepareResult,
} from './loader.types';
import { dateCell, lookupIndex, moneyCell, numberCell } from './loaders';
import { boolCell, codeOrMint, oneOf, optionalRef, resolveRef } from './loaders.shared';

const SECTION_KINDS = ['lawn', 'monumental', 'niche_wall', 'memorial_garden', 'ashes',
  'vault', 'denominational', 'other'] as const;
const PLOT_TYPES = ['single', 'double', 'family', 'niche', 'ashes', 'vault', 'memorial', 'other'] as const;
const PLOT_STATES = ['available', 'reserved', 'occupied', 'full', 'unavailable', 'reclaimed'] as const;
/** The two that are decisions about the ground rather than about what is in it. */
const GROUND_STATES = ['unavailable', 'reclaimed'] as const;
const RIGHT_STATES = ['current', 'exercised', 'transferred', 'surrendered', 'expired', 'cancelled'] as const;
const INTERMENT_KINDS = ['burial', 'ashes_interment', 'ashes_scattering', 'entombment',
  'exhumation', 'other'] as const;
const MEMORIAL_KINDS = ['headstone', 'plaque', 'niche_plaque', 'monument', 'kerbing', 'other'] as const;
const LEASE_KINDS = ['lease', 'licence', 'permissive_occupancy', 'easement', 'agreement', 'other'] as const;
const LEASE_STATES = ['draft', 'current', 'holdover', 'expired', 'terminated', 'surrendered'] as const;
const LIVE_LEASE_STATES = ['current', 'holdover'];
const REVIEW_KINDS = ['none', 'cpi', 'fixed_percent', 'market', 'as_agreed'] as const;
const CHARGE_KINDS = ['rent', 'outgoings', 'rates_recovery', 'insurance', 'service', 'other'] as const;
const FREQUENCIES = ['weekly', 'fortnightly', 'monthly', 'quarterly', 'half_yearly',
  'annual', 'one_off'] as const;
const DOC_CATEGORIES = ['deed', 'agreement', 'contract', 'land_title', 'easement', 'covenant',
  'court_order', 'licence', 'memorandum', 'policy', 'other'] as const;
const DOC_STATES = ['draft', 'current', 'superseded', 'expired', 'terminated', 'archived'] as const;

/** Section 47 of the Local Government Act: a community land lease longer than
 *  this many years cannot be granted without public notice. */
const COMMUNITY_NOTICE_YEARS = 5;

const fixed = (values: readonly string[], source: string): LookupIndex =>
  lookupIndex(values.map((v) => ({ id: v, code: v, label: v })), source);

export function registerLoaders(): LoaderDefinition[] {
  return [
    cemeteries(), cemeterySections(), cemeteryPlots(),
    cemeteryRights(), cemeteryInterments(), cemeteryMemorials(),
    leases(), leaseCharges(), legalDocuments(),
  ];
}

/* =============================================================================
 * THE PLOT: the thing six of these nine loaders point at
 * ===========================================================================*/

/** The four columns that make a plot itself, as one key. */
const plotFields = (required = true) => ([
  { code: 'cemeteryCode', label: 'Cemetery Code', required, hint: 'Must already be loaded' },
  { code: 'sectionCode', label: 'Section Code', required, hint: 'Must already be loaded' },
  { code: 'rowRef', label: 'Row', hint: 'The row, portion or wall the plot is in' },
  { code: 'plotNumber', label: 'Plot Number', required, hint: 'The number on the ground' },
]);

const plotKeyOf = (ctx: LoaderContext, row: MappedRow): string => [
  ctx.cell(row, 'cemeteryCode').trim().toLowerCase(),
  ctx.cell(row, 'sectionCode').trim().toLowerCase(),
  ctx.cell(row, 'rowRef').trim().toLowerCase(),
  ctx.cell(row, 'plotNumber').trim().toLowerCase(),
].join('|');

/**
 * One plot, by the four things that identify it, with the columns its dependants
 * have to be checked against.
 *
 * Its own resolver rather than `resolveRef` because the key is composite and
 * because a right and an interment both need the plot's CAPACITY, not just its
 * id — and because the refusal has to quote all four parts. "Plot 112 not found"
 * on a file of nine thousand plots is not a message anybody can act on.
 */
async function resolvePlot(ctx: LoaderContext, cache: Map<string, any>, row: MappedRow): Promise<any> {
  const cem = ctx.cell(row, 'cemeteryCode').trim();
  const sec = ctx.cell(row, 'sectionCode').trim();
  const rowRef = ctx.cell(row, 'rowRef').trim();
  const plot = ctx.cell(row, 'plotNumber').trim();
  if (!cem || !sec || !plot) {
    throw new BadRequestException(
      'A plot is identified by its cemetery, its section, its row and its number, and this row is missing one of them. All four are needed because a plot number is only unique within a row.');
  }
  const key = plotKeyOf(ctx, row);
  const hit = cache.get(key);
  if (hit) return hit;
  const r = (await ctx.c.query(
    `SELECT p.id, p.capacity, p.status, p.is_reservable, p.interment_count
       FROM property.cemetery_plot p
       JOIN property.cemetery c ON c.id = p.cemetery_id
       LEFT JOIN property.cemetery_section s ON s.id = p.section_id
      WHERE lower(c.code) = $1 AND lower(COALESCE(s.code,'')) = $2
        AND lower(COALESCE(p.row_ref,'')) = $3 AND lower(p.plot_number) = $4
      LIMIT 1`,
    [cem.toLowerCase(), sec.toLowerCase(), rowRef.toLowerCase(), plot.toLowerCase()])).rows[0];
  if (!r) {
    throw new BadRequestException(
      `No plot ${plot} in row "${rowRef}" of section ${sec} at ${cem}. Load Cemetery Plots before this file, or correct the columns: a row reference written "A" in one file and "Row A" in another reads exactly like a plot that was never loaded.`);
  }
  cache.set(key, r);
  return r;
}

/* ---- 6.84  The cemeteries ------------------------------------------------- */
function cemeteries(): LoaderDefinition {
  return {
    key: 'cemeteries', module: 'registers', label: 'Cemeteries', order: 6.84,
    table: 'property.cemetery',
    naturalKey: {
      field: 'code', label: 'Cemetery Code',
      describe: 'Your own code for the cemetery. Every section, plot, right and interment points at it, so a code that changes between files is a cemetery that loads twice and a register split across both.',
    },
    guidance: 'Every cemetery, memorial garden and columbarium the council operates, including the closed ones.\n\n'
      + 'LOAD THE CLOSED ONES. A cemetery that took its last burial in 1962 is still the register a family asks about, and the record is a State archive kept permanently under GA28. Mark it inactive rather than leaving it out.\n\n'
      + 'WHERE IS THE PAPER REGISTER? If the original ledgers are held somewhere — the local studies library, the museum, a strongroom — say so in Historic Register Location. It is the first question asked about a pre-1950 burial and it is almost never written down anywhere a counter officer can reach.',
    fields: [
      { code: 'code', label: 'Cemetery Code', hint: 'Yours, kept. Made from the name if you leave it blank.' },
      { code: 'name', label: 'Name', required: true },
      { code: 'address', label: 'Address' },
      { code: 'description', label: 'Description' },
      { code: 'historicRegisterLocation', label: 'Historic Register Location',
        hint: 'Where the original paper ledgers are held' },
      { code: 'isActive', label: 'Still Taking Interments', kind: 'boolean' },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number' },
      { code: 'notes', label: 'Notes' },
    ],
    sample: ['ROOKWOOD', 'Elizabeth Hills General Cemetery', 'Cemetery Road, Elizabeth Hills',
      'Opened 1884. Lawn, monumental and ashes sections.',
      'Original ledgers 1884-1961 held at the Local Studies Library', 'Y', '10', ''],

    validate: async (ctx: LoaderContext, row: MappedRow) => {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Name is required.');
      const code = codeOrMint(ctx.cell(row, 'code'), name, 'cemetery');
      return {
        line: row.line, naturalKey: code.toLowerCase(),
        data: {
          code, name,
          address: ctx.cell(row, 'address') || null,
          description: ctx.cell(row, 'description') || null,
          historic: ctx.cell(row, 'historicRegisterLocation') || null,
          isActive: boolCell(ctx, row, 'isActive', true),
          sortOrder: numberCell(ctx, row, 'sortOrder', 'Sort Order'),
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, c.id FROM unnest($1::text[]) AS u(key)
           JOIN property.cemetery c ON lower(c.code) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.cemetery SET name=$2, address=COALESCE($3,address),
                    description=COALESCE($4,description),
                    historic_register_location=COALESCE($5,historic_register_location),
                    is_active=$6, sort_order=COALESCE($7,sort_order),
                    notes=COALESCE($8,notes), updated_at=now() WHERE id=$1`,
            [id, d.name, d.address, d.description, d.historic, d.isActive, d.sortOrder, d.notes]);
          ctx.record('property.cemetery', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.cemetery
             (id, code, name, address, description, historic_register_location, is_active, sort_order, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::int,100),$9)`,
          [newId, d.code, d.name, d.address, d.description, d.historic, d.isActive, d.sortOrder, d.notes]);
        ctx.record('property.cemetery', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 6.845  The sections within them ------------------------------------- */
function cemeterySections(): LoaderDefinition {
  return {
    key: 'cemetery_sections', module: 'registers', label: 'Cemetery Sections', order: 6.845,
    table: 'property.cemetery_section', dependsOn: ['cemeteries'],
    naturalKey: {
      field: 'code', label: 'Cemetery + Section Code',
      describe: 'A section code is unique within its cemetery, not across the council, so the two together are the row. Section A exists at every cemetery a council has.',
    },
    guidance: 'The sections, portions and walls each cemetery is divided into: the lawn section, the monumental section, the Catholic portion, the niche wall, the memorial garden.\n\n'
      + 'THE KIND MATTERS more than it looks. A niche wall and a lawn section are different products with different fees and different memorial rules, and the kind is what the plot availability screen groups by.\n\n'
      + 'A SECTION CODE IS UNIQUE WITHIN ITS CEMETERY. Section A at the general cemetery and Section A at the Catholic cemetery are two different places, and both load.',
    fields: [
      { code: 'cemeteryCode', label: 'Cemetery Code', required: true, hint: 'Must already be loaded' },
      { code: 'code', label: 'Section Code', required: true },
      { code: 'name', label: 'Name', required: true },
      { code: 'kind', label: 'Kind', kind: 'lookup', hint: 'lawn, monumental, niche_wall, memorial_garden, ashes, vault, denominational or other',
        accepts: async () => fixed(SECTION_KINDS, 'the kinds of cemetery section') },
      { code: 'description', label: 'Description' },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number' },
    ],
    sample: ['ROOKWOOD', 'LAWN-B', 'Lawn section B', 'lawn', 'Opened 1978. Plaques only.', '20'],

    prepare: async () => ({ cems: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const code = ctx.cell(row, 'code');
      if (!code) throw new BadRequestException('Section Code is required.');
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Name is required.');
      const cemeteryId = await resolveRef(ctx, prep.cems,
        `SELECT id FROM property.cemetery WHERE lower(code)=$1 LIMIT 1`,
        ctx.cell(row, 'cemeteryCode'), 'cemetery', 'Cemeteries');
      return {
        line: row.line,
        naturalKey: `${ctx.cell(row, 'cemeteryCode').trim().toLowerCase()}|${code.trim().toLowerCase()}`,
        data: {
          cemeteryId, code: code.trim(), name,
          kind: oneOf(ctx.cell(row, 'kind'), SECTION_KINDS, 'Kind', 'other'),
          description: ctx.cell(row, 'description') || null,
          sortOrder: numberCell(ctx, row, 'sortOrder', 'Sort Order'),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, s.id FROM unnest($1::text[]) AS u(key)
           JOIN (SELECT s.id, lower(c.code) || '|' || lower(s.code) AS nk
                   FROM property.cemetery_section s
                   JOIN property.cemetery c ON c.id = s.cemetery_id) s ON s.nk = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.cemetery_section SET name=$2, kind=$3,
                    description=COALESCE($4,description), sort_order=COALESCE($5,sort_order)
              WHERE id=$1`,
            [id, d.name, d.kind, d.description, d.sortOrder]);
          ctx.record('property.cemetery_section', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.cemetery_section
             (id, cemetery_id, code, name, kind, description, sort_order)
           VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::int,100))`,
          [newId, d.cemeteryId, d.code, d.name, d.kind, d.description, d.sortOrder]);
        ctx.record('property.cemetery_section', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 6.85  The plots ----------------------------------------------------- */
function cemeteryPlots(): LoaderDefinition {
  return {
    key: 'cemetery_plots', module: 'registers', label: 'Cemetery Plots', order: 6.85,
    table: 'property.cemetery_plot', dependsOn: ['cemetery_sections'],
    chunkSize: 2000,
    naturalKey: {
      field: 'plotNumber', label: 'Cemetery + Section + Row + Plot Number',
      describe: 'A plot number is only unique within a row, so all four together are the row. It is also the register\'s unique index, which is what stops one grave being loaded as two.',
    },
    guidance: 'Every plot in every section: the ones that are occupied, the ones that are reserved and the ones that are still ground.\n\n'
      + 'THE STATUS IS NOT LOADED. A plot in this product is occupied because somebody is in it and reserved because somebody holds a right over it, both computed from the rights and interments you load next. Put your status column in anyway: nothing is written from it, it is kept as a check, and the interments load reports how many plots you called occupied that have nobody in them. That report is the thing that catches a half-extracted burial register, which is the most likely way a cemetery migration goes wrong and the hardest to notice.\n\n'
      + 'TWO STATUSES ARE LOADED, because they are decisions about the GROUND rather than about what is in it: UNAVAILABLE (ground that will not take a burial, which is what Still Reservable set to N means) and RECLAIMED. Both survive everything the rights and interments do afterwards.\n\n'
      + 'CAPACITY IS HOW MANY INTERMENTS THE GROUND TAKES. A single grave is 1, a double is 2, a family vault may be 8. Get it as close as you can: the interment load reports the plots that hold more than their capacity says, and that list is the ground correcting the record rather than the other way round.\n\n'
      + 'THE ROW REFERENCE HAS TO BE WRITTEN THE SAME WAY in this file and in the rights, interments and memorials files. "A", "Row A" and "ROW-A" are three different rows to a computer, and a right that points at a row that does not exist is a refusal on the file after this one.',
    fields: [
      ...plotFields(),
      { code: 'plotType', label: 'Plot Type', kind: 'lookup', hint: 'single, double, family, niche, ashes, vault, memorial or other',
        accepts: async () => fixed(PLOT_TYPES, 'the kinds of plot') },
      { code: 'capacity', label: 'Capacity', kind: 'number', hint: 'How many interments the ground takes' },
      { code: 'isReservable', label: 'Still Reservable', kind: 'boolean',
        hint: 'N for ground that will not take a burial' },
      { code: 'status', label: 'Status (as a check)', kind: 'lookup',
        hint: 'Only unavailable and reclaimed are loaded. The rest are computed.',
        accepts: async () => fixed(PLOT_STATES, 'the states a plot can be in') },
      { code: 'unavailableReason', label: 'Why Unavailable' },
      { code: 'latitude', label: 'Latitude', kind: 'number' },
      { code: 'longitude', label: 'Longitude', kind: 'number' },
      { code: 'notes', label: 'Notes' },
    ],
    sample: ['ROOKWOOD', 'LAWN-B', 'C', '0112', 'double', '2', 'Y', 'occupied', '',
      '-33.8688', '151.2093', ''],

    prepare: async () => ({ sections: new Map<string, string>(), cems: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const plotNumber = ctx.cell(row, 'plotNumber');
      if (!plotNumber) throw new BadRequestException('Plot Number is required: it is the number on the ground.');
      const cem = ctx.cell(row, 'cemeteryCode').trim();
      const sec = ctx.cell(row, 'sectionCode').trim();
      /* THE SECTION IS REQUIRED, and the reason is the unique index. It is
         `(cemetery_id, section_id, row_ref, plot_number)`, and in Postgres two
         rows whose section is NULL do not collide however identical the rest of
         them is. A plot loaded with no section therefore has no protection
         against being loaded again, which on a re-run of a nine-thousand-row
         file is nine thousand duplicate graves. */
      if (!sec) {
        throw new BadRequestException(
          'Section Code is required. A plot is unique within its cemetery, section and row, and a plot loaded with no section has nothing stopping it being loaded a second time by the same file. If the cemetery genuinely has no sections, give it one section covering the whole ground.');
      }
      const sectionId = await resolveRef(ctx, prep.sections,
        `SELECT s.id FROM property.cemetery_section s
           JOIN property.cemetery c ON c.id = s.cemetery_id
          WHERE lower(c.code) || '|' || lower(s.code) = $1 LIMIT 1`,
        `${cem.toLowerCase()}|${sec.toLowerCase()}`, 'cemetery section', 'Cemetery Sections');
      const cemeteryId = await resolveRef(ctx, prep.cems,
        `SELECT id FROM property.cemetery WHERE lower(code)=$1 LIMIT 1`,
        cem, 'cemetery', 'Cemeteries');

      const capacity = numberCell(ctx, row, 'capacity', 'Capacity');
      if (capacity !== null && capacity < 1) {
        throw new BadRequestException(
          'A plot takes at least one interment, so its capacity cannot be nil. Ground that will not take a burial is recorded with Still Reservable set to N, which is a different fact and is loaded.');
      }
      const said = ctx.cell(row, 'status')
        ? oneOf(ctx.cell(row, 'status'), PLOT_STATES, 'Status (as a check)') : '';
      const reservable = boolCell(ctx, row, 'isReservable', said !== 'unavailable' && said !== 'reclaimed');
      /* Only the two decisions about the ground. The other four are computed by
         `cemetery_recalc_plot()` from the rights and the interments. */
      const ground = (GROUND_STATES as readonly string[]).includes(said) ? said : null;

      const lat = numberCell(ctx, row, 'latitude', 'Latitude');
      const lng = numberCell(ctx, row, 'longitude', 'Longitude');
      if (lat !== null && (lat < -90 || lat > 90)) {
        throw new BadRequestException(`"${lat}" is not a latitude. A plot in New South Wales is somewhere near -33.`);
      }
      if (lng !== null && (lng < -180 || lng > 180)) {
        throw new BadRequestException(`"${lng}" is not a longitude. A plot in New South Wales is somewhere near 151.`);
      }

      return {
        line: row.line, naturalKey: plotKeyOf(ctx, row),
        /* The council's own status, kept and not written. The interments load
           reads it back and reports the plots nobody is in. See the header. */
        facts: said ? { __said: said } : undefined,
        data: {
          cemeteryId, sectionId, plotNumber: plotNumber.trim(), capacity, reservable, ground, lat, lng,
          rowRef: ctx.cell(row, 'rowRef') || null,
          plotType: oneOf(ctx.cell(row, 'plotType'), PLOT_TYPES, 'Plot Type', 'single'),
          unavailableReason: ctx.cell(row, 'unavailableReason') || null,
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, p.id FROM unnest($1::text[]) AS u(key)
           JOIN (SELECT p.id,
                        lower(c.code) || '|' || lower(COALESCE(s.code,'')) || '|'
                        || lower(COALESCE(p.row_ref,'')) || '|' || lower(p.plot_number) AS nk
                   FROM property.cemetery_plot p
                   JOIN property.cemetery c ON c.id = p.cemetery_id
                   LEFT JOIN property.cemetery_section s ON s.id = p.section_id) p ON p.nk = u.key`,
        [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          /* `status`, `interment_count` and `right_count` are not in this
             statement except for the ground decision, and even that is left
             alone when the file did not make one: they are maintained by
             trigger from the rights and the interments. */
          await ctx.c.query(
            `UPDATE property.cemetery_plot
                SET plot_type=$2, capacity=COALESCE($3, capacity), is_reservable=$4,
                    status = CASE WHEN $5::text IS NOT NULL THEN $5::text ELSE status END,
                    unavailable_reason=COALESCE($6, unavailable_reason),
                    latitude = CASE WHEN $7::boolean THEN $8::numeric ELSE latitude END,
                    longitude = CASE WHEN $9::boolean THEN $10::numeric ELSE longitude END,
                    notes=COALESCE($11, notes)
              WHERE id=$1`,
            [id, d.plotType, d.capacity, d.reservable, d.ground, d.unavailableReason,
              d.lat !== null, d.lat, d.lng !== null, d.lng, d.notes]);
          ctx.record('property.cemetery_plot', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.cemetery_plot
             (id, cemetery_id, section_id, row_ref, plot_number, plot_type, status, capacity,
              is_reservable, unavailable_reason, latitude, longitude, notes)
           VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::text,'available'),COALESCE($8::int,1),$9,$10,$11,$12,$13)`,
          [newId, d.cemeteryId, d.sectionId, d.rowRef, d.plotNumber, d.plotType, d.ground,
            d.capacity, d.reservable, d.unavailableReason, d.lat, d.lng, d.notes]);
          ctx.record('property.cemetery_plot', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE status='available')::int AS avail,
                count(*) FILTER (WHERE status IN ('unavailable','reclaimed'))::int AS out,
                count(*) FILTER (WHERE latitude IS NULL)::int AS nocoords
           FROM property.cemetery_plot`)).rows[0];
      const said = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM imports.import_row
          WHERE batch_id=$1 AND mapped ? '__said'
            AND mapped->>'__said' IN ('occupied','full','reserved')`, [ctx.batchId])).rows[0];
      const checks: LoaderCheck[] = [{
        key: 'cemetery.plots', label: 'The plots this load brings across',
        state: 'ok', count: Number(r.n),
        detail: `${r.n} plot(s), ${r.avail} of them still showing as available and ${r.out} taken out of use. The available figure is not yet the truth: a plot is occupied because somebody is in it, and the interments are the next file but one.`,
      }];
      if (Number(said.n) > 0) {
        checks.push({
          key: 'cemetery.statusCheck', label: 'Statuses kept as a check',
          state: 'ok', count: Number(said.n),
          detail: `${said.n} plot(s) came in marked occupied, full or reserved. Nothing was written from that column, by design. It is kept on the migration ledger and the interments load reports how many of them nobody is in, which is how a half-extracted burial register is caught before a family finds it at the counter.`,
        });
      }
      if (Number(r.nocoords) > 0) {
        checks.push({
          key: 'cemetery.coords', label: 'Plots with no coordinates',
          state: 'warn', count: Number(r.nocoords),
          detail: `${r.nocoords} plot(s) have no latitude and longitude. The register works without them; what does not work is somebody standing in the cemetery trying to find a particular grave from a phone. If the council has a survey or a GIS layer, it can be loaded over the top later by running this file again with the two columns filled in.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- 6.86  The rights of burial ------------------------------------------ */
function cemeteryRights(): LoaderDefinition {
  return {
    key: 'cemetery_rights', module: 'registers', label: 'Rights of Burial', order: 6.86,
    table: 'property.cemetery_right', dependsOn: ['cemetery_plots'],
    naturalKey: {
      field: 'reference', label: 'Right Reference',
      describe: 'Your own reference for the right, kept. It is on the certificate the holder has in a drawer at home, so a minted one is a right the holder cannot prove.',
      sequence: 'CEMETERY_RIGHT_NUMBER',
    },
    guidance: 'The interests granted over plots: who holds the right to be buried in a grave, or to bury somebody in it.\n\n'
      + 'THE HOLDER IS NAMED AS WELL AS LINKED. A right granted in 1974 has a holder who was never in the customer register and may no longer be alive, so the name is required and the customer link is not. Link the living ones: it is what lets the holder be found from their own record rather than by searching a cemetery.\n\n'
      + 'A TRANSFER IS A NEW ROW, not an edit. If a right changed hands, load both rows: the old one in state "transferred" and the new one in state "current". The register is about who held it when, not only who holds it now.\n\n'
      + 'A PERPETUAL RIGHT HAS NO TERM. A renewable interment right under the Cemeteries and Crematoria Act has one, and the expiry date is what the council has to write before. Give the term in years and the load works the expiry out from the grant date if you have not got it.',
    fields: [
      { code: 'reference', label: 'Right Reference', hint: 'Yours, kept. Issued only if blank.' },
      ...plotFields(),
      { code: 'holderName', label: 'Holder Name', required: true },
      { code: 'holderCustomerNumber', label: 'Holder Customer Number',
        hint: 'Where the holder is in the customer register' },
      { code: 'holderContact', label: 'Holder Contact' },
      { code: 'holderAddress', label: 'Holder Address' },
      { code: 'debtorNumber', label: 'Debtor Number', hint: 'Who the fee was invoiced to, if not the holder' },
      { code: 'grantedDate', label: 'Granted', kind: 'date' },
      { code: 'termYears', label: 'Term (years)', kind: 'number', hint: 'Blank for a perpetual right' },
      { code: 'expiresOn', label: 'Expires', kind: 'date' },
      { code: 'state', label: 'State', kind: 'lookup',
        hint: 'current, exercised, transferred, surrendered, expired or cancelled',
        accepts: async () => fixed(RIGHT_STATES, 'the states a right of burial can be in') },
      { code: 'feeAmount', label: 'Fee', kind: 'money' },
      { code: 'note', label: 'Note' },
    ],
    sample: ['ROB-1974-0188', 'ROOKWOOD', 'LAWN-B', 'C', '0112', 'Margaret Ellen Fairweather',
      '', '02 4933 0000', '14 Poplar Avenue, Elizabeth Hills NSW 2320', '', '11/03/1974', '', '',
      'current', '48.00', ''],

    prepare: async () => ({
      plots: new Map<string, any>(), customers: new Map<string, string>(), debtors: new Map<string, string>(),
    }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const holderName = ctx.cell(row, 'holderName');
      if (!holderName) throw new BadRequestException(
        'Holder Name is required. A right granted decades ago has a holder who was never a customer in any system, and the name is the only thing that identifies them.');
      const plot = await resolvePlot(ctx, prep.plots, row);

      const granted = dateCell(ctx, row, 'grantedDate', 'Granted');
      const term = numberCell(ctx, row, 'termYears', 'Term (years)');
      let expires = dateCell(ctx, row, 'expiresOn', 'Expires');
      if (term !== null && term <= 0) {
        throw new BadRequestException('A term is a number of years. A perpetual right has no term at all, so leave the column blank rather than writing nil.');
      }
      /* A TERM WITH NO START CANNOT SAY WHEN IT ENDS, and a renewable right
         whose expiry is unknown is a right the council can never write about,
         which is the one obligation the term creates. */
      if (term !== null && !granted && !expires) {
        throw new BadRequestException(
          `This right runs for ${term} year(s) and carries neither a grant date nor an expiry, so nothing can work out when it ends. A renewable interment right the council cannot date is a right it can never write to the holder about, which is the only obligation the term creates. Supply the grant date, or the expiry.`);
      }
      if (term !== null && !expires && granted) {
        expires = isoPlusYears(granted, term);
      }
      if (granted && expires && expires < granted) {
        throw new BadRequestException(
          `This right expires (${expires}) before it was granted (${granted}). One of the two columns is the wrong way round, or the file's date format is reading them as day-month when they are month-day.`);
      }

      const customerId = await optionalRef(ctx, prep.customers,
        `SELECT id FROM property.customer WHERE lower(customer_number)=$1 LIMIT 1`,
        ctx.cell(row, 'holderCustomerNumber'), 'customer', 'Customers');
      const debtorId = await optionalRef(ctx, prep.debtors,
        `SELECT id FROM property.ar_debtor WHERE lower(debtor_number)=$1 LIMIT 1`,
        ctx.cell(row, 'debtorNumber'), 'sundry debtor', 'Sundry Debtors (AR)');

      const supplied = ctx.cell(row, 'reference').trim();
      return {
        line: row.line, naturalKey: (supplied || `line:${row.line}`).toLowerCase(),
        data: {
          supplied, holderName, plotId: plot.id, granted, term, expires, customerId, debtorId,
          state: oneOf(ctx.cell(row, 'state'), RIGHT_STATES, 'State', 'current'),
          holderContact: ctx.cell(row, 'holderContact') || null,
          holderAddress: ctx.cell(row, 'holderAddress') || null,
          fee: moneyCell(ctx, row, 'feeAmount', 'Fee'),
          note: ctx.cell(row, 'note') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, x.id FROM unnest($1::text[]) AS u(key)
           JOIN property.cemetery_right x ON lower(x.reference) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.cemetery_right
                SET plot_id=$2, holder_name=$3, holder_customer_id=COALESCE($4, holder_customer_id),
                    holder_contact=COALESCE($5, holder_contact),
                    holder_address=COALESCE($6, holder_address),
                    debtor_id=COALESCE($7, debtor_id), granted_date=COALESCE($8, granted_date),
                    term_years=COALESCE($9, term_years), expires_on=COALESCE($10, expires_on),
                    state=$11, fee_amount=COALESCE($12, fee_amount), note=COALESCE($13, note)
              WHERE id=$1`,
            [id, d.plotId, d.holderName, d.customerId, d.holderContact, d.holderAddress,
              d.debtorId, d.granted, d.term, d.expires, d.state, d.fee, d.note]);
          ctx.record('property.cemetery_right', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const reference = d.supplied || await ctx.seq('CEMETERY_RIGHT_NUMBER');
        if (d.supplied) ctx.claimSequence('CEMETERY_RIGHT_NUMBER', d.supplied);
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.cemetery_right
             (id, plot_id, reference, holder_customer_id, holder_name, holder_contact,
              holder_address, debtor_id, granted_date, term_years, expires_on, state,
              fee_amount, note)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [newId, d.plotId, reference, d.customerId, d.holderName, d.holderContact,
            d.holderAddress, d.debtorId, d.granted, d.term, d.expires, d.state, d.fee, d.note]);
        ctx.record('property.cemetery_right', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: reference.toLowerCase() });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE state='current')::int AS current,
                count(*) FILTER (WHERE state='current' AND expires_on IS NOT NULL
                                   AND expires_on < current_date)::int AS lapsed,
                count(*) FILTER (WHERE holder_customer_id IS NULL AND state='current')::int AS unlinked
           FROM property.cemetery_right`)).rows[0];
      const checks: LoaderCheck[] = [{
        key: 'cemetery.rights', label: 'The rights this load brings across',
        state: 'ok', count: Number(r.n),
        detail: `${r.n} right(s), ${r.current} of them current. Each current right makes its plot reserved, which is why the plot statuses move as this file loads.`,
      }];
      if (Number(r.lapsed) > 0) {
        checks.push({
          key: 'cemetery.rightsLapsed', label: 'Current rights already past their expiry',
          state: 'warn', count: Number(r.lapsed),
          detail: `${r.lapsed} right(s) are marked current and expired before today. Under the renewable interment right provisions the council has to write to the holder before a right lapses, so each of these is either a notice that was never sent or a right that should be in state "expired". Both are worth knowing on day one rather than finding out when somebody arrives expecting a grave.`,
        });
      }
      if (Number(r.unlinked) > 0) {
        checks.push({
          key: 'cemetery.rightsHolders', label: 'Current rights whose holder is not a customer',
          state: 'warn', count: Number(r.unlinked),
          detail: `${r.unlinked} current right(s) name a holder who is not linked to the customer register. For a right granted in 1974 that is correct and will stay that way. For a right granted last year it means the holder cannot be found from their own record, and the renewal notice has nowhere to go: the name and address on the right are all the council has.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- 6.87  The interments ------------------------------------------------ */
function cemeteryInterments(): LoaderDefinition {
  return {
    key: 'cemetery_interments', module: 'registers', label: 'Interments', order: 6.87,
    table: 'property.cemetery_interment', dependsOn: ['cemetery_plots'],
    chunkSize: 2000,
    naturalKey: {
      field: 'reference', label: 'Interment Reference',
      describe: 'Your own reference for the entry in the burial register, kept. It is what a certified extract quotes, so a minted one breaks every reference the council has already issued.',
      sequence: 'INTERMENT_NUMBER',
    },
    guidance: 'The burial register: everybody interred, where, and when. This is the largest file in the product and the one that matters most. It is a State archive under GA28 and FA428, required to be kept permanently, and it is what a family asks for at the counter.\n\n'
      + 'LOAD ALL OF IT, back to the first burial. A register that starts at 1994 because that is when the old system started is a register that cannot answer the questions it exists for, and the cards it came from do not get easier to read.\n\n'
      + 'THERE IS NO CAUSE OF DEATH COLUMN, deliberately. A cause of death in this product is read and written through a route of its own, gated on a permission of its own, because entering one is the same authority as reading one. A migration load holds the migration permission, so it is not allowed to write one, and giving this file a column for it would be that whole protection defeated by a spreadsheet heading. Record causes of death on the interment screen afterwards, by somebody who holds the permission.\n\n'
      + 'AN ASHES SCATTERING IS RECORDED AGAINST A PLOT and takes no space in it. That is what a memorial garden register is, and the capacity check skips it.\n\n'
      + 'THIS LOAD WILL ACCEPT AN INTERMENT THAT DOES NOT FIT. The screen refuses to put a fifth person into a four-person vault, because that is a decision somebody is making today. This file is recording what is already in the ground, so it loads and reports: the ground is the fact, and the capacity is somebody\'s record of it.',
    fields: [
      { code: 'reference', label: 'Interment Reference', hint: 'Yours, kept. Issued only if blank.' },
      ...plotFields(),
      { code: 'rightReference', label: 'Right Reference', hint: 'The right of burial this was exercised under' },
      { code: 'kind', label: 'Kind', kind: 'lookup',
        hint: 'burial, ashes_interment, ashes_scattering, entombment, exhumation or other',
        accepts: async () => fixed(INTERMENT_KINDS, 'the kinds of interment') },
      { code: 'deceasedName', label: 'Deceased Name', required: true },
      { code: 'deceasedDateOfBirth', label: 'Date of Birth', kind: 'date' },
      { code: 'dateOfDeath', label: 'Date of Death', kind: 'date' },
      { code: 'ageAtDeath', label: 'Age at Death', hint: 'As the register records it: "81", "3 months"' },
      { code: 'placeOfDeath', label: 'Place of Death' },
      { code: 'lastAddress', label: 'Last Address' },
      { code: 'dateOfInterment', label: 'Date of Interment', kind: 'date' },
      { code: 'timeOfInterment', label: 'Time of Interment' },
      { code: 'depthMetres', label: 'Depth (m)', kind: 'number' },
      { code: 'funeralDirector', label: 'Funeral Director' },
      { code: 'funeralDirectorContact', label: 'Funeral Director Contact' },
      { code: 'officiant', label: 'Officiant' },
      { code: 'denomination', label: 'Denomination' },
      { code: 'applicantName', label: 'Applicant Name' },
      { code: 'applicantCustomerNumber', label: 'Applicant Customer Number' },
      { code: 'applicantContact', label: 'Applicant Contact' },
      { code: 'bdmReference', label: 'BDM Reference', hint: 'Births Deaths and Marriages registration number' },
      { code: 'disposalCertificateRef', label: 'Disposal Certificate' },
      { code: 'feeAmount', label: 'Fee', kind: 'money' },
      { code: 'note', label: 'Note' },
    ],
    sample: ['INT-1974-0412', 'ROOKWOOD', 'LAWN-B', 'C', '0112', 'ROB-1974-0188', 'burial',
      'Albert James Fairweather', '09/06/1901', '28/02/1974', '72', 'Elizabeth Hills District Hospital',
      '14 Poplar Avenue, Elizabeth Hills', '04/03/1974', '10:30', '1.8', 'Hilliard and Sons',
      '', 'Rev J Latham', 'Anglican', 'Margaret Ellen Fairweather', '', '', '1974/014882', '', '48.00', ''],

    prepare: async () => ({
      plots: new Map<string, any>(), rights: new Map<string, string>(), customers: new Map<string, string>(),
    }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const deceasedName = ctx.cell(row, 'deceasedName');
      if (!deceasedName) throw new BadRequestException(
        'Deceased Name is required. It is the register entry: everything else on the row describes it.');
      const plot = await resolvePlot(ctx, prep.plots, row);

      const born = dateCell(ctx, row, 'deceasedDateOfBirth', 'Date of Birth');
      const died = dateCell(ctx, row, 'dateOfDeath', 'Date of Death');
      const interred = dateCell(ctx, row, 'dateOfInterment', 'Date of Interment');
      if (born && died && died < born) {
        throw new BadRequestException(
          `This entry has a death (${died}) before the birth (${born}). One of the two columns is the wrong way round, or the file's date format is reading them as day-month when they are month-day.`);
      }
      /* A BURIAL BEFORE THE DEATH is not a data quality warning. It is a
         register entry that cannot be certified, and a certified extract from
         the burial register is a document with legal effect. */
      if (died && interred && interred < died) {
        throw new BadRequestException(
          `This entry is interred (${interred}) before the death (${died}). A certified extract from the burial register is a document with legal effect, so an entry that cannot be true is refused rather than loaded and corrected later.`);
      }

      const rightId = await optionalRef(ctx, prep.rights,
        `SELECT id FROM property.cemetery_right WHERE lower(reference)=$1 LIMIT 1`,
        ctx.cell(row, 'rightReference'), 'right of burial', 'Rights of Burial');
      const applicantId = await optionalRef(ctx, prep.customers,
        `SELECT id FROM property.customer WHERE lower(customer_number)=$1 LIMIT 1`,
        ctx.cell(row, 'applicantCustomerNumber'), 'customer', 'Customers');

      const depth = numberCell(ctx, row, 'depthMetres', 'Depth (m)');
      if (depth !== null && (depth <= 0 || depth > 6)) {
        throw new BadRequestException(
          `"${depth}" is not a depth in metres. A grave is between about 0.9 and 3 metres deep; a figure like 1800 is millimetres and a figure like 6 feet is not metres.`);
      }

      const supplied = ctx.cell(row, 'reference').trim();
      return {
        line: row.line, naturalKey: (supplied || `line:${row.line}`).toLowerCase(),
        data: {
          supplied, deceasedName, plotId: plot.id, rightId, applicantId, born, died, interred, depth,
          kind: oneOf(ctx.cell(row, 'kind'), INTERMENT_KINDS, 'Kind', 'burial'),
          ageAtDeath: ctx.cell(row, 'ageAtDeath') || null,
          placeOfDeath: ctx.cell(row, 'placeOfDeath') || null,
          lastAddress: ctx.cell(row, 'lastAddress') || null,
          timeOfInterment: ctx.cell(row, 'timeOfInterment') || null,
          funeralDirector: ctx.cell(row, 'funeralDirector') || null,
          funeralDirectorContact: ctx.cell(row, 'funeralDirectorContact') || null,
          officiant: ctx.cell(row, 'officiant') || null,
          denomination: ctx.cell(row, 'denomination') || null,
          applicantName: ctx.cell(row, 'applicantName') || null,
          applicantContact: ctx.cell(row, 'applicantContact') || null,
          bdmReference: ctx.cell(row, 'bdmReference') || null,
          disposalCertificateRef: ctx.cell(row, 'disposalCertificateRef') || null,
          fee: moneyCell(ctx, row, 'feeAmount', 'Fee'),
          note: ctx.cell(row, 'note') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, x.id FROM unnest($1::text[]) AS u(key)
           JOIN property.cemetery_interment x ON lower(x.reference) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        /* `cause_of_death` is not in either statement. See the header and the
           same comment in `registers.service.ts` `saveInterment`. */
        if (id) {
          await ctx.c.query(
            `UPDATE property.cemetery_interment
                SET kind=$2, deceased_name=$3, deceased_date_of_birth=COALESCE($4, deceased_date_of_birth),
                    date_of_death=COALESCE($5, date_of_death), age_at_death=COALESCE($6, age_at_death),
                    place_of_death=COALESCE($7, place_of_death), last_address=COALESCE($8, last_address),
                    date_of_interment=COALESCE($9, date_of_interment),
                    time_of_interment=COALESCE($10, time_of_interment),
                    depth_metres=COALESCE($11, depth_metres),
                    funeral_director=COALESCE($12, funeral_director),
                    funeral_director_contact=COALESCE($13, funeral_director_contact),
                    officiant=COALESCE($14, officiant), denomination=COALESCE($15, denomination),
                    applicant_customer_id=COALESCE($16, applicant_customer_id),
                    applicant_name=COALESCE($17, applicant_name),
                    applicant_contact=COALESCE($18, applicant_contact),
                    bdm_reference=COALESCE($19, bdm_reference),
                    disposal_certificate_ref=COALESCE($20, disposal_certificate_ref),
                    fee_amount=COALESCE($21, fee_amount), note=COALESCE($22, note),
                    right_id=COALESCE($23, right_id)
              WHERE id=$1`,
            [id, d.kind, d.deceasedName, d.born, d.died, d.ageAtDeath, d.placeOfDeath,
              d.lastAddress, d.interred, d.timeOfInterment, d.depth, d.funeralDirector,
              d.funeralDirectorContact, d.officiant, d.denomination, d.applicantId,
              d.applicantName, d.applicantContact, d.bdmReference, d.disposalCertificateRef,
              d.fee, d.note, d.rightId]);
          ctx.record('property.cemetery_interment', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const reference = d.supplied || await ctx.seq('INTERMENT_NUMBER');
        if (d.supplied) ctx.claimSequence('INTERMENT_NUMBER', d.supplied);
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.cemetery_interment
             (id, plot_id, right_id, reference, kind, deceased_name, deceased_date_of_birth,
              date_of_death, age_at_death, place_of_death, last_address, date_of_interment,
              time_of_interment, depth_metres, funeral_director, funeral_director_contact,
              officiant, denomination, applicant_customer_id, applicant_name, applicant_contact,
              bdm_reference, disposal_certificate_ref, fee_amount, note)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
                   $21,$22,$23,$24,$25)`,
          [newId, d.plotId, d.rightId, reference, d.kind, d.deceasedName, d.born, d.died,
            d.ageAtDeath, d.placeOfDeath, d.lastAddress, d.interred, d.timeOfInterment, d.depth,
            d.funeralDirector, d.funeralDirectorContact, d.officiant, d.denomination,
            d.applicantId, d.applicantName, d.applicantContact, d.bdmReference,
            d.disposalCertificateRef, d.fee, d.note]);
        ctx.record('property.cemetery_interment', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: reference.toLowerCase() });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE date_of_interment IS NULL)::int AS undated,
                count(*) FILTER (WHERE bdm_reference IS NULL OR bdm_reference='')::int AS nobdm,
                min(date_of_interment)::text AS earliest
           FROM property.cemetery_interment`)).rows[0];
      const over = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                (array_agg(c.code || ' ' || COALESCE(s.code,'') || ' ' || COALESCE(p.row_ref,'')
                           || ' ' || p.plot_number ORDER BY p.interment_count - p.capacity DESC))[1:5] AS examples
           FROM property.cemetery_plot p
           JOIN property.cemetery c ON c.id = p.cemetery_id
           LEFT JOIN property.cemetery_section s ON s.id = p.section_id
          WHERE p.interment_count > p.capacity`)).rows[0];
      /* THE CHECK THE PLOTS LOAD SET UP: the plots a council called occupied
         that nobody is in. Read off the ledger of the plots batches, and scoped
         to the ones whose ledger has not been redacted — it is cleared after
         thirty days so it cannot become a second copy of the register, and a
         check that silently read nothing would report a clean reconciliation of
         no plots at all. */
      const empty = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                (array_agg(c.code || ' ' || COALESCE(s.code,'') || ' ' || COALESCE(p.row_ref,'')
                           || ' ' || p.plot_number))[1:5] AS examples
           FROM imports.import_row ir
           JOIN imports.import_batch b ON b.id = ir.batch_id
           JOIN property.cemetery_plot p ON p.id = ir.target_id
           JOIN property.cemetery c ON c.id = p.cemetery_id
           LEFT JOIN property.cemetery_section s ON s.id = p.section_id
          WHERE b.target_entity = 'cemetery_plots' AND b.reverted_at IS NULL
            AND b.ledger_redacted_at IS NULL
            AND ir.mapped->>'__said' IN ('occupied','full')
            AND p.interment_count = 0`)).rows[0];

      const checks: LoaderCheck[] = [{
        key: 'cemetery.interments', label: 'The burial register this load brings across',
        state: 'ok', count: Number(r.n),
        detail: `${r.n} interment(s)${r.earliest ? `, the earliest on ${r.earliest}` : ''}. This is now the council's permanent record under GA28 and the thing a certified extract is taken from.`,
      }];
      checks.push({
        key: 'cemetery.occupied', label: 'Plots the council called occupied with nobody in them',
        state: Number(empty.n) > 0 ? 'fail' : 'ok', count: Number(empty.n),
        detail: Number(empty.n) > 0
          ? `${empty.n} plot(s) came in on the plots file marked occupied or full and have no interment against them${(empty.examples || []).length ? `: ${(empty.examples as string[]).filter(Boolean).join(', ')}` : ''}. Each one is a burial the council believes happened and this register cannot account for. That is almost always an interment file that does not go back far enough, or a row reference written differently in the two files. Fix it before go-live: once the old system is off, the only place that burial exists is the paper.`
          : 'Every plot the plots file called occupied has somebody in it, and every plot it called available has nobody. The two files agree, which is the strongest thing that can be said about a cemetery migration.',
      });
      if (Number(over.n) > 0) {
        checks.push({
          key: 'cemetery.capacity', label: 'Plots holding more than their capacity says',
          state: 'warn', count: Number(over.n),
          detail: `${over.n} plot(s) hold more interments than their recorded capacity: ${(over.examples as string[]).filter(Boolean).join(', ')}. The load allowed it on purpose. What is in the ground is the fact; the capacity is somebody's record of it, and on a register kept on cards since the 1880s the record is the thing that is wrong. Raise the capacity on those plots, or check whether an interment is against the wrong grave.`,
        });
      }
      if (Number(r.undated) > 0) {
        checks.push({
          key: 'cemetery.undated', label: 'Interments with no date',
          state: 'warn', count: Number(r.undated),
          detail: `${r.undated} interment(s) have no date of interment. On a nineteenth-century entry that is often all the paper says and there is nothing to be done about it. On a recent one it means the column was not mapped, and "when" is half of what the register is for.`,
        });
      }
      if (Number(r.nobdm) > 0) {
        checks.push({
          key: 'cemetery.bdm', label: 'Interments with no BDM reference',
          state: 'warn', count: Number(r.nobdm),
          detail: `${r.nobdm} interment(s) carry no Births Deaths and Marriages registration number. It is what ties the council's entry to the State's, and it is the first thing asked for when the two disagree. Old entries will not have one; recent ones should.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- 6.875  The memorials ------------------------------------------------ */
function cemeteryMemorials(): LoaderDefinition {
  return {
    key: 'cemetery_memorials', module: 'registers', label: 'Memorials and Monuments', order: 6.875,
    table: 'property.cemetery_memorial', dependsOn: ['cemetery_plots'],
    naturalKey: {
      field: 'kind', label: 'Plot + Kind + Inscription',
      describe: 'A memorial has no reference of its own in most councils\' records, so it is identified by the plot it stands on, what it is, and what it says. Those three together are the row.',
    },
    guidance: 'The headstones, plaques, monuments and kerbing on the plots: what is there, who built it, when it was approved and what condition it is in.\n\n'
      + 'THE INSCRIPTION IS THE SEARCHABLE PART. It is how a family finds a grave when they know the words and not the number, and it is the thing a transcription society has usually already done for the council. Load it as it reads, including the spelling on the stone.\n\n'
      + 'THE CONDITION IS WHAT MAKES THE REGISTER USEFUL FORWARD. A monument in poor condition is a safety obligation, and the inspection date is what says how old that assessment is. A council with no condition data can start by loading the plot, the kind and the inscription, and add the inspections as they are done.',
    fields: [
      ...plotFields(),
      { code: 'intermentReference', label: 'Interment Reference', hint: 'Who the memorial is for' },
      { code: 'kind', label: 'Kind', kind: 'lookup',
        hint: 'headstone, plaque, niche_plaque, monument, kerbing or other',
        accepts: async () => fixed(MEMORIAL_KINDS, 'the kinds of memorial') },
      { code: 'inscription', label: 'Inscription' },
      { code: 'material', label: 'Material', hint: 'granite, marble, sandstone, bronze' },
      { code: 'mason', label: 'Mason' },
      { code: 'appliedDate', label: 'Applied', kind: 'date' },
      { code: 'approvedBy', label: 'Approved By' },
      { code: 'installedDate', label: 'Installed', kind: 'date' },
      { code: 'lastInspected', label: 'Last Inspected', kind: 'date' },
      { code: 'condition', label: 'Condition', hint: 'good, fair, poor, unsafe' },
      { code: 'note', label: 'Note' },
    ],
    sample: ['ROOKWOOD', 'LAWN-B', 'C', '0112', 'INT-1974-0412', 'headstone',
      'In loving memory of Albert James Fairweather 1901-1974', 'granite', 'Hilliard Memorials',
      '18/03/1974', 'Town Clerk', '02/06/1974', '14/08/2024', 'fair', ''],

    prepare: async () => ({ plots: new Map<string, any>(), interments: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const plot = await resolvePlot(ctx, prep.plots, row);
      const kind = oneOf(ctx.cell(row, 'kind'), MEMORIAL_KINDS, 'Kind', 'headstone');
      const inscription = ctx.cell(row, 'inscription') || null;
      const applied = dateCell(ctx, row, 'appliedDate', 'Applied');
      const installed = dateCell(ctx, row, 'installedDate', 'Installed');
      if (applied && installed && installed < applied) {
        throw new BadRequestException(
          `This memorial was installed (${installed}) before it was applied for (${applied}). If that is what happened, it is a memorial erected without approval, which is a different record: load it with the application date blank and say so in the note.`);
      }
      const intermentId = await optionalRef(ctx, prep.interments,
        `SELECT id FROM property.cemetery_interment WHERE lower(reference)=$1 LIMIT 1`,
        ctx.cell(row, 'intermentReference'), 'interment', 'Interments');
      return {
        line: row.line,
        /* The inscription, normalised and clipped: it is what distinguishes two
           plaques on one niche wall plot, and a key is not a place to keep a
           paragraph. */
        naturalKey: [
          plotKeyOf(ctx, row), kind,
          (inscription || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 60),
        ].join('|'),
        data: {
          plotId: plot.id, intermentId, kind, inscription, applied, installed,
          material: ctx.cell(row, 'material') || null,
          mason: ctx.cell(row, 'mason') || null,
          approvedBy: ctx.cell(row, 'approvedBy') || null,
          lastInspected: dateCell(ctx, row, 'lastInspected', 'Last Inspected'),
          condition: ctx.cell(row, 'condition') || null,
          note: ctx.cell(row, 'note') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, m.id FROM unnest($1::text[]) AS u(key)
           JOIN (SELECT m.id,
                        lower(c.code) || '|' || lower(COALESCE(s.code,'')) || '|'
                        || lower(COALESCE(p.row_ref,'')) || '|' || lower(p.plot_number) || '|'
                        || m.kind || '|'
                        || left(btrim(regexp_replace(lower(COALESCE(m.inscription,'')), '\\s+', ' ', 'g')), 60) AS nk
                   FROM property.cemetery_memorial m
                   JOIN property.cemetery_plot p ON p.id = m.plot_id
                   JOIN property.cemetery c ON c.id = p.cemetery_id
                   LEFT JOIN property.cemetery_section s ON s.id = p.section_id) m ON m.nk = u.key`,
        [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.cemetery_memorial
                SET interment_id=COALESCE($2, interment_id), kind=$3,
                    inscription=COALESCE($4, inscription), material=COALESCE($5, material),
                    mason=COALESCE($6, mason), applied_date=COALESCE($7, applied_date),
                    approved_by=COALESCE($8, approved_by), installed_date=COALESCE($9, installed_date),
                    last_inspected=COALESCE($10, last_inspected), condition=COALESCE($11, condition),
                    note=COALESCE($12, note) WHERE id=$1`,
            [id, d.intermentId, d.kind, d.inscription, d.material, d.mason, d.applied,
              d.approvedBy, d.installed, d.lastInspected, d.condition, d.note]);
          ctx.record('property.cemetery_memorial', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.cemetery_memorial
             (id, plot_id, interment_id, kind, inscription, material, mason, applied_date,
              approved_by, installed_date, last_inspected, condition, note)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [newId, d.plotId, d.intermentId, d.kind, d.inscription, d.material, d.mason,
            d.applied, d.approvedBy, d.installed, d.lastInspected, d.condition, d.note]);
        ctx.record('property.cemetery_memorial', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE lower(COALESCE(condition,'')) IN ('poor','unsafe'))::int AS bad,
                count(*) FILTER (WHERE inscription IS NULL OR inscription='')::int AS noinscription,
                count(*) FILTER (WHERE interment_id IS NULL)::int AS unlinked
           FROM property.cemetery_memorial`)).rows[0];
      const checks: LoaderCheck[] = [{
        key: 'cemetery.memorials', label: 'The memorials this load brings across',
        state: 'ok', count: Number(r.n),
        detail: `${r.n} memorial(s) on the register.`,
      }];
      if (Number(r.bad) > 0) {
        checks.push({
          key: 'cemetery.condition', label: 'Memorials recorded as poor or unsafe',
          state: 'warn', count: Number(r.bad),
          detail: `${r.bad} memorial(s) came in recorded as poor or unsafe. A leaning monument in a public cemetery is a safety obligation the council now holds in writing, so each of these is work to be scheduled rather than data to be tidied.`,
        });
      }
      if (Number(r.noinscription) > 0) {
        checks.push({
          key: 'cemetery.inscriptions', label: 'Memorials with no inscription',
          state: 'warn', count: Number(r.noinscription),
          detail: `${r.noinscription} memorial(s) have no inscription recorded. It is how a family finds a grave when they remember the words and not the number, and a local transcription society has usually already done the work: it is worth asking before anybody photographs a cemetery twice.`,
        });
      }
      if (Number(r.unlinked) > 0) {
        checks.push({
          key: 'cemetery.memorialInterment', label: 'Memorials not linked to an interment',
          state: 'warn', count: Number(r.unlinked),
          detail: `${r.unlinked} memorial(s) are on a plot but not against a person. The register still shows them on the plot. What it cannot do is answer "is there a stone for my grandmother" from her name, which is how the question is actually asked.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- 6.88  The leases and licences --------------------------------------- */
function leases(): LoaderDefinition {
  return {
    key: 'leases', module: 'registers', label: 'Leases and Licences', order: 6.88,
    table: 'property.lease_agreement',
    naturalKey: {
      field: 'reference', label: 'Lease Reference',
      describe: 'Your own reference for the lease, kept. It is quoted in the deed and in every piece of correspondence with the tenant.',
      sequence: 'LEASE_NUMBER',
    },
    guidance: 'Everything the council has let somebody else occupy: halls, sportsgrounds, shops, telecommunications sites, grazing permissive occupancies, easements, licences over a footpath.\n\n'
      + 'COMMUNITY LAND IS DIFFERENT and the register knows it. Under section 47 of the Local Government Act a lease or licence of community land for more than five years needs public notice, and over twenty-one years needs the Minister. Mark the community land ones and give the notice and consent dates where you have them: the load reports the ones that needed notice and have none recorded, which is a question better answered at cutover than at an audit.\n\n'
      + 'THE RENT IS A SEPARATE FILE. A lease\'s rent is a schedule with dates on it, not a figure on the lease, because a rent that was reviewed in 2019 is two amounts and one editable field would lose the first. Load this file, then Lease Charges.\n\n'
      + 'THE REVIEW IS WHAT THE COUNCIL FORGETS. A CPI review that nobody did is rent the council did not collect and cannot backdate, so the review kind, month and next review date are worth getting right even where the rest is approximate.',
    fields: [
      { code: 'reference', label: 'Lease Reference', hint: 'Yours, kept. Issued only if blank.' },
      { code: 'kind', label: 'Kind', kind: 'lookup',
        hint: 'lease, licence, permissive_occupancy, easement, agreement or other',
        accepts: async () => fixed(LEASE_KINDS, 'the kinds of occupation agreement') },
      { code: 'title', label: 'Title', required: true },
      { code: 'premises', label: 'Premises', required: true, hint: 'What is being occupied, as the deed describes it' },
      { code: 'lesseeName', label: 'Lessee Name', required: true },
      { code: 'lesseeCustomerNumber', label: 'Lessee Customer Number' },
      { code: 'lesseeContact', label: 'Lessee Contact' },
      { code: 'debtorNumber', label: 'Debtor Number', hint: 'Who the rent is invoiced to' },
      { code: 'propertyNumber', label: 'Property Number', hint: 'The council property the premises are part of' },
      { code: 'permittedUse', label: 'Permitted Use' },
      { code: 'isCommunityLand', label: 'Community Land', kind: 'boolean' },
      { code: 'publicNoticeDate', label: 'Public Notice Given', kind: 'date' },
      { code: 'ministerialConsentDate', label: 'Ministerial Consent', kind: 'date' },
      { code: 'startDate', label: 'Start Date', kind: 'date' },
      { code: 'endDate', label: 'End Date', kind: 'date' },
      { code: 'state', label: 'State', kind: 'lookup',
        hint: 'draft, current, holdover, expired, terminated or surrendered',
        accepts: async () => fixed(LEASE_STATES, 'the states a lease can be in') },
      { code: 'noticeDays', label: 'Notice Days', kind: 'number' },
      { code: 'reviewKind', label: 'Rent Review', kind: 'lookup', hint: 'none, cpi, fixed_percent, market or as_agreed',
        accepts: async () => fixed(REVIEW_KINDS, 'the ways a rent can be reviewed') },
      { code: 'reviewPercent', label: 'Review %', kind: 'number' },
      { code: 'reviewMonth', label: 'Review Month', kind: 'number', hint: '1 to 12' },
      { code: 'nextReviewDate', label: 'Next Review', kind: 'date' },
      { code: 'bondAmount', label: 'Bond', kind: 'money' },
      { code: 'bondHeld', label: 'Bond Held', kind: 'boolean' },
      { code: 'contractNumber', label: 'Contract Number', hint: 'Where the lease sits under a contract' },
      { code: 'notes', label: 'Notes' },
    ],
    sample: ['L-00042', 'lease', 'Elizabeth Hills Senior Citizens Centre',
      'Elizabeth Hills Senior Citizens Centre, 2 Church Street', 'Elizabeth Hills Senior Citizens Club Inc',
      '', '02 4933 1188', 'DB-00188', '', 'Senior citizens club rooms and activities', 'Y',
      '14/02/2019', '', '01/07/2019', '30/06/2029', 'current', '90', 'cpi', '', '7', '01/07/2027',
      '', 'N', '', ''],

    prepare: async () => ({
      customers: new Map<string, string>(), debtors: new Map<string, string>(),
      properties: new Map<string, string>(), contracts: new Map<string, string>(),
    }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const title = ctx.cell(row, 'title');
      if (!title) throw new BadRequestException('Title is required: it is what the lease is called on every list.');
      const premises = ctx.cell(row, 'premises');
      if (!premises) throw new BadRequestException(
        'Premises is required. A lease of nothing in particular cannot be found by anybody looking for what is in the building, which is how the register is used.');
      const lesseeName = ctx.cell(row, 'lesseeName');
      if (!lesseeName) throw new BadRequestException('Lessee Name is required.');

      const start = dateCell(ctx, row, 'startDate', 'Start Date');
      const end = dateCell(ctx, row, 'endDate', 'End Date');
      if (start && end && end < start) {
        throw new BadRequestException(
          `This lease ends (${end}) before it starts (${start}). One of the two columns is the wrong way round, or the file's date format is reading them as day-month when they are month-day.`);
      }
      const reviewKind = oneOf(ctx.cell(row, 'reviewKind'), REVIEW_KINDS, 'Rent Review', 'none');
      const reviewPercent = numberCell(ctx, row, 'reviewPercent', 'Review %');
      /* A FIXED-PERCENT REVIEW WITH NO PERCENT cannot review anything, and the
         review is the part a council forgets: rent not reviewed is rent not
         collected and it cannot be backdated. */
      if (reviewKind === 'fixed_percent' && (reviewPercent === null || reviewPercent <= 0)) {
        throw new BadRequestException(
          'This lease is reviewed by a fixed percentage and no percentage is given, so the review can never be worked out. Supply the percentage, or set the review to CPI, market or as agreed.');
      }
      const reviewMonth = numberCell(ctx, row, 'reviewMonth', 'Review Month');
      if (reviewMonth !== null && (reviewMonth < 1 || reviewMonth > 12)) {
        throw new BadRequestException(`"${reviewMonth}" is not a month. Write the review month as a number from 1 to 12.`);
      }

      const customerId = await optionalRef(ctx, prep.customers,
        `SELECT id FROM property.customer WHERE lower(customer_number)=$1 LIMIT 1`,
        ctx.cell(row, 'lesseeCustomerNumber'), 'customer', 'Customers');
      const debtorId = await optionalRef(ctx, prep.debtors,
        `SELECT id FROM property.ar_debtor WHERE lower(debtor_number)=$1 LIMIT 1`,
        ctx.cell(row, 'debtorNumber'), 'sundry debtor', 'Sundry Debtors (AR)');
      const propertyId = await optionalRef(ctx, prep.properties,
        `SELECT id FROM property.property WHERE lower(property_number)=$1 LIMIT 1`,
        ctx.cell(row, 'propertyNumber'), 'property', 'Properties');
      const contractId = await optionalRef(ctx, prep.contracts,
        `SELECT id FROM property.procurement_contract WHERE lower(contract_number)=$1 LIMIT 1`,
        ctx.cell(row, 'contractNumber'), 'contract', 'Contracts');

      const supplied = ctx.cell(row, 'reference').trim();
      return {
        line: row.line, naturalKey: (supplied || `line:${row.line}`).toLowerCase(),
        data: {
          supplied, title, premises, lesseeName, start, end, reviewKind, reviewPercent, reviewMonth,
          customerId, debtorId, propertyId, contractId,
          kind: oneOf(ctx.cell(row, 'kind'), LEASE_KINDS, 'Kind', 'lease'),
          state: oneOf(ctx.cell(row, 'state'), LEASE_STATES, 'State', 'current'),
          lesseeContact: ctx.cell(row, 'lesseeContact') || null,
          permittedUse: ctx.cell(row, 'permittedUse') || null,
          community: boolCell(ctx, row, 'isCommunityLand'),
          notice: dateCell(ctx, row, 'publicNoticeDate', 'Public Notice Given'),
          consent: dateCell(ctx, row, 'ministerialConsentDate', 'Ministerial Consent'),
          noticeDays: numberCell(ctx, row, 'noticeDays', 'Notice Days'),
          nextReview: dateCell(ctx, row, 'nextReviewDate', 'Next Review'),
          bond: moneyCell(ctx, row, 'bondAmount', 'Bond'),
          bondHeld: boolCell(ctx, row, 'bondHeld'),
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, l.id FROM unnest($1::text[]) AS u(key)
           JOIN property.lease_agreement l ON lower(l.reference) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.lease_agreement
                SET kind=$2, title=$3, premises=$4, lessee_name=$5,
                    lessee_customer_id=COALESCE($6, lessee_customer_id),
                    lessee_contact=COALESCE($7, lessee_contact), debtor_id=COALESCE($8, debtor_id),
                    property_id=COALESCE($9, property_id), permitted_use=COALESCE($10, permitted_use),
                    is_community_land=$11, public_notice_date=COALESCE($12, public_notice_date),
                    ministerial_consent_date=COALESCE($13, ministerial_consent_date),
                    start_date=COALESCE($14, start_date), end_date=COALESCE($15, end_date),
                    state=$16, notice_days=COALESCE($17, notice_days), review_kind=$18,
                    review_percent=COALESCE($19, review_percent),
                    review_month=COALESCE($20, review_month),
                    next_review_date=COALESCE($21, next_review_date),
                    bond_amount=COALESCE($22, bond_amount), bond_held=$23,
                    contract_id=COALESCE($24, contract_id), notes=COALESCE($25, notes),
                    updated_at=now()
              WHERE id=$1`,
            [id, d.kind, d.title, d.premises, d.lesseeName, d.customerId, d.lesseeContact,
              d.debtorId, d.propertyId, d.permittedUse, d.community, d.notice, d.consent,
              d.start, d.end, d.state, d.noticeDays, d.reviewKind, d.reviewPercent,
              d.reviewMonth, d.nextReview, d.bond, d.bondHeld, d.contractId, d.notes]);
          ctx.record('property.lease_agreement', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const reference = d.supplied || await ctx.seq('LEASE_NUMBER');
        if (d.supplied) ctx.claimSequence('LEASE_NUMBER', d.supplied);
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.lease_agreement
             (id, reference, kind, title, lessee_customer_id, lessee_name, lessee_contact,
              debtor_id, property_id, premises, permitted_use, is_community_land,
              public_notice_date, ministerial_consent_date, start_date, end_date, state,
              notice_days, review_kind, review_percent, review_month, next_review_date,
              bond_amount, bond_held, contract_id, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
                   $21,$22,$23,$24,$25,$26)`,
          [newId, reference, d.kind, d.title, d.customerId, d.lesseeName, d.lesseeContact,
            d.debtorId, d.propertyId, d.premises, d.permittedUse, d.community, d.notice,
            d.consent, d.start, d.end, d.state, d.noticeDays, d.reviewKind, d.reviewPercent,
            d.reviewMonth, d.nextReview, d.bond, d.bondHeld, d.contractId, d.notes]);
        ctx.record('property.lease_agreement', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: reference.toLowerCase() });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE state IN ('current','holdover'))::int AS live,
                count(*) FILTER (WHERE state IN ('current','holdover') AND end_date IS NOT NULL
                                   AND end_date < current_date)::int AS past,
                count(*) FILTER (WHERE is_community_land AND public_notice_date IS NULL
                                   AND start_date IS NOT NULL AND end_date IS NOT NULL
                                   AND end_date > start_date + ($1::int * interval '1 year'))::int AS nonotice,
                count(*) FILTER (WHERE state IN ('current','holdover') AND review_kind <> 'none'
                                   AND (next_review_date IS NULL
                                        OR next_review_date < current_date))::int AS reviewdue,
                count(*) FILTER (WHERE debtor_id IS NULL AND state IN ('current','holdover'))::int AS nodebtor
           FROM property.lease_agreement`, [COMMUNITY_NOTICE_YEARS])).rows[0];
      const checks: LoaderCheck[] = [{
        key: 'leases.loaded', label: 'The leases this load brings across',
        state: 'ok', count: Number(r.n),
        detail: `${r.n} agreement(s), ${r.live} of them live. The rent is the next file: until it is loaded these leases have premises and a tenant and nothing to invoice.`,
      }];
      if (Number(r.nonotice) > 0) {
        checks.push({
          key: 'leases.s47', label: 'Community land leases with no public notice recorded',
          state: 'warn', count: Number(r.nonotice),
          detail: `${r.nonotice} lease(s) are over community land, run for more than ${COMMUNITY_NOTICE_YEARS} years and have no public notice date. Section 47 of the Local Government Act requires public notice for those, and over twenty-one years the Minister's consent as well. The notice may well have been given and simply not be in the extract. That is exactly why it is worth finding the date now and putting it on the record, rather than being asked for it by an auditor.`,
        });
      }
      if (Number(r.past) > 0) {
        checks.push({
          key: 'leases.expired', label: 'Live leases already past their end date',
          state: 'warn', count: Number(r.past),
          detail: `${r.past} lease(s) are marked current or holdover and ended before today. A tenant occupying past the end of a lease is a holdover, which has consequences for what the council can charge and how it gets the premises back. Set them to holdover deliberately, or renew them.`,
        });
      }
      if (Number(r.reviewdue) > 0) {
        checks.push({
          key: 'leases.reviews', label: 'Live leases with a review due or undated',
          state: 'warn', count: Number(r.reviewdue),
          detail: `${r.reviewdue} live lease(s) have a rent review that is due, overdue or has no date at all. Rent that was not reviewed is rent the council did not collect and generally cannot backdate, and a review with no date is one nothing will ever remind anybody about. Put the next review date on each of them: from go-live they appear on the review list by themselves.`,
        });
      }
      if (Number(r.nodebtor) > 0) {
        checks.push({
          key: 'leases.debtors', label: 'Live leases with nobody to invoice',
          state: 'warn', count: Number(r.nodebtor),
          detail: `${r.nodebtor} live lease(s) have no sundry debtor against them. The rent run raises its invoices to the debtor, so a lease without one is a lease whose rent cannot be billed however carefully the schedule is loaded. Add the debtor number and run this file again, which matches on the lease reference rather than adding a second lease.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- 6.885  The rent -------------------------------------------------------*/
function leaseCharges(): LoaderDefinition {
  return {
    key: 'lease_charges', module: 'registers', label: 'Lease Rent and Charges', order: 6.885,
    table: 'property.lease_charge', dependsOn: ['leases'],
    naturalKey: {
      field: 'effectiveFrom', label: 'Lease + Charge + Effective From',
      describe: 'A charge is one lease, one kind of charge and one start date. Those three together are the row, which is what lets a rent reviewed in 2019 be two charges rather than one overwritten amount.',
    },
    guidance: 'The rent and the other charges on each lease, as a schedule with dates on it.\n\n'
      + 'INVOICED TO IS THE MOST IMPORTANT COLUMN IN THIS FILE and the easiest to leave out. It is the last day already billed, and the rent run raises the next invoice from the day after it. A charge loaded without it bills from its effective date, so the first rent run after go-live sends the tenant of a 1998 lease an invoice for twenty-eight years of rent. The load refuses a live lease\'s charge with no Invoiced To: if the old system has billed up to the end of last quarter, that is the date, and if the council is starting fresh it is the day before go-live.\n\n'
      + 'A REVIEWED RENT IS TWO ROWS. The old amount with an Effective To, and the new amount with its own Effective From. Load both: the register keeps what the tenant was billed before the review, which is the question asked when they query an invoice.\n\n'
      + 'THE FREQUENCY IS WHAT THE AMOUNT MEANS. $1,200 monthly and $1,200 annually are different leases, and nothing else in the file says which.',
    fields: [
      { code: 'leaseReference', label: 'Lease Reference', required: true, hint: 'Must already be loaded' },
      { code: 'chargeKind', label: 'Charge', kind: 'lookup',
        hint: 'rent, outgoings, rates_recovery, insurance, service or other',
        accepts: async () => fixed(CHARGE_KINDS, 'the kinds of charge on a lease') },
      { code: 'description', label: 'Description' },
      { code: 'amount', label: 'Amount', kind: 'money', required: true },
      { code: 'frequency', label: 'Frequency', kind: 'lookup',
        hint: 'weekly, fortnightly, monthly, quarterly, half_yearly, annual or one_off',
        accepts: async () => fixed(FREQUENCIES, 'the frequencies a charge can be raised on') },
      { code: 'isTaxable', label: 'GST Applies', kind: 'boolean' },
      { code: 'revenueAccount', label: 'Revenue Account Code', hint: 'Where the rent is taken to' },
      { code: 'effectiveFrom', label: 'Effective From', kind: 'date' },
      { code: 'effectiveTo', label: 'Effective To', kind: 'date', hint: 'Set where the amount was superseded by a review' },
      { code: 'invoicedTo', label: 'Invoiced To', kind: 'date', required: true,
        hint: 'The last day already billed. Read the guidance.' },
      { code: 'isActive', label: 'Active', kind: 'boolean' },
      { code: 'note', label: 'Note' },
    ],
    sample: ['L-00042', 'rent', 'Annual rent, reviewed by CPI each July', '1.00', 'annual', 'N',
      '', '01/07/2019', '', '30/06/2026', 'Y', 'Peppercorn rent, community lease'],

    prepare: async () => ({ leases: new Map<string, any>(), accounts: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const ref = ctx.cell(row, 'leaseReference');
      if (!ref) throw new BadRequestException('Lease Reference is required: a charge belongs to one lease.');
      const key = ref.trim().toLowerCase();
      let lease = prep.leases.get(key);
      if (!lease) {
        lease = (await ctx.c.query(
          `SELECT id, state, to_char(start_date,'YYYY-MM-DD') AS start_date
             FROM property.lease_agreement WHERE lower(reference)=$1 LIMIT 1`, [key])).rows[0];
        if (!lease) {
          throw new BadRequestException(
            `No lease carries the reference "${ref}". Load Leases and Licences before this file, or correct the column: a reference that is simply spelled differently reads exactly like a register that was never loaded.`);
        }
        prep.leases.set(key, lease);
      }

      const amount = moneyCell(ctx, row, 'amount', 'Amount');
      if (amount === null) {
        throw new BadRequestException(
          'Amount is required. A charge with no amount cannot be invoiced, and a blank cell reads as nil: a peppercorn rent is written as the amount the deed says, usually 1.00, rather than left empty.');
      }
      if (amount < 0) {
        throw new BadRequestException('A charge cannot be negative. A credit to a tenant is an adjustment on their debtor account, not a rent.');
      }

      const from = dateCell(ctx, row, 'effectiveFrom', 'Effective From') ?? lease.start_date ?? null;
      const to = dateCell(ctx, row, 'effectiveTo', 'Effective To');
      if (from && to && to < from) {
        throw new BadRequestException(
          `This charge ends (${to}) before it takes effect (${from}). If the amount was superseded by a review, Effective To is the last day of the OLD amount and the new amount is a second row.`);
      }
      const invoicedTo = dateCell(ctx, row, 'invoicedTo', 'Invoiced To');
      /* THE REFUSAL THIS FILE EXISTS FOR. See the header. */
      if (!invoicedTo && LIVE_LEASE_STATES.includes(String(lease.state))) {
        throw new BadRequestException(
          'Invoiced To is required on a live lease. It is the last day already billed, and the rent run raises the next invoice from the day after it: without one this charge would be invoiced from its effective date, so a lease running since the 1990s would send the tenant an invoice for every year of it on the first run after go-live. If the old system has billed to the end of last quarter, that is the date. If the council is starting fresh, it is the day before go-live.');
      }
      if (invoicedTo && from && invoicedTo < from) {
        throw new BadRequestException(
          `This charge is invoiced to ${invoicedTo}, before it takes effect (${from}). The next invoice would be raised for a period that ends before the charge began. One of the two dates is wrong.`);
      }

      const accountId = await optionalRef(ctx, prep.accounts,
        `SELECT id FROM property.gl_account WHERE lower(code)=$1 LIMIT 1`,
        ctx.cell(row, 'revenueAccount'), 'general ledger account', 'the Chart of Accounts');

      const chargeKind = oneOf(ctx.cell(row, 'chargeKind'), CHARGE_KINDS, 'Charge', 'rent');
      return {
        line: row.line,
        naturalKey: `${key}|${chargeKind}|${from ?? 'none'}`,
        data: {
          leaseId: lease.id, chargeKind, amount, from, to, invoicedTo, accountId,
          description: ctx.cell(row, 'description') || null,
          frequency: oneOf(ctx.cell(row, 'frequency'), FREQUENCIES, 'Frequency', 'annual'),
          isTaxable: boolCell(ctx, row, 'isTaxable', true),
          isActive: boolCell(ctx, row, 'isActive', !to),
          note: ctx.cell(row, 'note') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, x.id FROM unnest($1::text[]) AS u(key)
           JOIN (SELECT ch.id,
                        lower(l.reference) || '|' || ch.charge_kind || '|'
                        || COALESCE(to_char(ch.effective_from,'YYYY-MM-DD'),'none') AS nk
                   FROM property.lease_charge ch
                   JOIN property.lease_agreement l ON l.id = ch.lease_id) x ON x.nk = u.key`,
        [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.lease_charge
                SET description=COALESCE($2, description), amount=$3, frequency=$4,
                    is_taxable=$5, revenue_account_id=COALESCE($6, revenue_account_id),
                    effective_to=COALESCE($7, effective_to), invoiced_to=COALESCE($8, invoiced_to),
                    is_active=$9, note=COALESCE($10, note), updated_at=now()
              WHERE id=$1`,
            [id, d.description, d.amount, d.frequency, d.isTaxable, d.accountId, d.to,
              d.invoicedTo, d.isActive, d.note]);
          ctx.record('property.lease_charge', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.lease_charge
             (id, lease_id, charge_kind, description, amount, frequency, is_taxable,
              revenue_account_id, effective_from, effective_to, invoiced_to, is_active, note)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9::date, current_date),$10,$11,$12,$13)`,
          [newId, d.leaseId, d.chargeKind, d.description, d.amount, d.frequency, d.isTaxable,
            d.accountId, d.from, d.to, d.invoicedTo, d.isActive, d.note]);
        ctx.record('property.lease_charge', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE invoiced_to IS NULL AND is_active)::int AS nobilled,
                count(*) FILTER (WHERE revenue_account_id IS NULL AND is_active)::int AS noaccount,
                COALESCE(SUM(CASE frequency
                  WHEN 'weekly' THEN amount * 52 WHEN 'fortnightly' THEN amount * 26
                  WHEN 'monthly' THEN amount * 12 WHEN 'quarterly' THEN amount * 4
                  WHEN 'half_yearly' THEN amount * 2 WHEN 'annual' THEN amount
                  ELSE 0 END) FILTER (WHERE is_active AND superseded_by IS NULL), 0) AS annual
           FROM property.lease_charge`)).rows[0];
      const norent = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                (array_agg(l.reference))[1:5] AS examples
           FROM property.lease_agreement l
          WHERE l.state IN ('current','holdover')
            AND NOT EXISTS (SELECT 1 FROM property.lease_charge ch
                             WHERE ch.lease_id = l.id AND ch.is_active
                               AND ch.charge_kind = 'rent')`)).rows[0];
      const money = (v: any) => `$${Number(v).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const checks: LoaderCheck[] = [{
        key: 'leases.rentRoll', label: 'The rent roll this load brings across',
        state: 'ok', count: Number(r.n),
        detail: `${r.n} charge(s), worth ${money(r.annual)} a year across the active ones. That figure is the council's rent roll and is worth comparing to what the old system was billing: the two should agree to the dollar, and where they do not it is usually a frequency column that means something different in the two systems.`,
      }];
      checks.push({
        key: 'leases.invoicedTo', label: 'Charges that know how far they have been billed',
        state: Number(r.nobilled) > 0 ? 'warn' : 'ok', count: Number(r.nobilled),
        detail: Number(r.nobilled) > 0
          ? `${r.nobilled} active charge(s) have no Invoiced To date. These are on leases that are not live, so the load allowed them. If any of those leases is set to current later, its first rent run will invoice from the charge's effective date: put the date on before that happens.`
          : 'Every active charge knows the last day it was billed to, so the first rent run after go-live raises one period and not a history.',
      });
      if (Number(norent.n) > 0) {
        checks.push({
          key: 'leases.noRent', label: 'Live leases with no rent',
          state: 'warn', count: Number(norent.n),
          detail: `${norent.n} live lease(s) have no active rent charge: ${(norent.examples as string[]).filter(Boolean).join(', ')}. Some of these are genuine — a peppercorn community lease is a rent of a dollar and an easement in gross may have none at all — and the rest are rent the council is not going to bill. A peppercorn is loaded as the amount the deed says rather than left out, so that the register can tell the two apart.`,
        });
      }
      if (Number(r.noaccount) > 0) {
        checks.push({
          key: 'leases.accounts', label: 'Charges with no revenue account',
          state: 'warn', count: Number(r.noaccount),
          detail: `${r.noaccount} active charge(s) have no revenue account, so their invoices will fall to the default rather than to the account the council reports rent in. It is worth mapping: lease revenue split across halls, sportsgrounds and telecommunications sites is a report somebody asks for every year.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- 6.89  The legal documents ------------------------------------------- */
function legalDocuments(): LoaderDefinition {
  return {
    key: 'legal_documents', module: 'registers', label: 'Legal Documents', order: 6.89,
    table: 'property.legal_document',
    naturalKey: {
      field: 'reference', label: 'Document Reference',
      describe: 'Your own reference for the document, kept. It is what the file in the strongroom is labelled with.',
      sequence: 'LEGAL_DOCUMENT_NUMBER',
    },
    guidance: 'The register of the council\'s deeds, agreements, titles, easements, covenants and court orders: what it is, who it is with, where the original is, and the date somebody has to do something about it.\n\n'
      + 'WHERE IS THE ORIGINAL? That is what this register is for. A deed the council holds and cannot find is a deed the council does not have, so a document marked as an original held has to say where it is: a strongroom, a safe, a box number, a solicitor\'s office. The load refuses one without a location.\n\n'
      + 'THE ACTION DATE IS WHAT MAKES IT A REGISTER instead of a list. A covenant that has to be re-registered, a lease option that has to be exercised by a date, a court order with a compliance date: load the date and what has to be done, and the document appears on the action list by itself. The load refuses a date with no action written against it, because a diary entry nobody can read is worse than none.\n\n'
      + 'A DOCUMENT IS SUPERSEDED, NEVER OVERWRITTEN. If a deed was replaced, load both and put the old one\'s reference in Supersedes. The load joins the chain up afterwards and marks the old one superseded. "What did the agreement say in 2014" is a question asked in a dispute, and it needs the 2014 document.\n\n'
      + 'MARK THE CONFIDENTIAL ONES. Legal advice and settlement terms are not GIPA-releasable, and the register treats a confidential document differently.',
    fields: [
      { code: 'reference', label: 'Document Reference', hint: 'Yours, kept. Issued only if blank.' },
      { code: 'category', label: 'Category', kind: 'lookup',
        hint: 'deed, agreement, contract, land_title, easement, covenant, court_order, licence, memorandum, policy or other',
        accepts: async () => fixed(DOC_CATEGORIES, 'the kinds of legal document') },
      { code: 'title', label: 'Title', required: true },
      { code: 'description', label: 'Description' },
      { code: 'parties', label: 'Parties', hint: 'Who it is between, as the document names them' },
      { code: 'partyCustomerNumber', label: 'Party Customer Number' },
      { code: 'partyCreditorNumber', label: 'Party Creditor Number' },
      { code: 'propertyNumber', label: 'Property Number' },
      { code: 'leaseReference', label: 'Lease Reference' },
      { code: 'contractNumber', label: 'Contract Number' },
      { code: 'executedDate', label: 'Executed', kind: 'date' },
      { code: 'commencedDate', label: 'Commenced', kind: 'date' },
      { code: 'expiryDate', label: 'Expires', kind: 'date' },
      { code: 'actionDate', label: 'Action Date', kind: 'date' },
      { code: 'actionDetail', label: 'What Has To Be Done' },
      { code: 'noticeDays', label: 'Notice Days', kind: 'number' },
      { code: 'originalHeld', label: 'Original Held', kind: 'boolean' },
      { code: 'physicalLocation', label: 'Where The Original Is' },
      { code: 'custodian', label: 'Custodian' },
      { code: 'versionNo', label: 'Version', kind: 'number' },
      { code: 'supersedesReference', label: 'Supersedes', hint: 'The reference of the document this replaces' },
      { code: 'state', label: 'State', kind: 'lookup',
        hint: 'draft, current, superseded, expired, terminated or archived',
        accepts: async () => fixed(DOC_STATES, 'the states a legal document can be in') },
      { code: 'isConfidential', label: 'Confidential', kind: 'boolean' },
      { code: 'notes', label: 'Notes' },
    ],
    sample: ['LD-00118', 'easement', 'Easement for drainage, 14 Poplar Avenue',
      'Easement for drainage 3 wide over Lot 4 DP 219884', 'Council and A J Fairweather', '', '', '',
      '', '', '14/03/1974', '14/03/1974', '', '', '', '', 'Y',
      'Strongroom, cabinet 4, box 18', 'Governance', '1', '', 'current', 'N', ''],

    prepare: async () => ({
      customers: new Map<string, string>(), creditors: new Map<string, string>(),
      properties: new Map<string, string>(), leases: new Map<string, string>(),
      contracts: new Map<string, string>(),
    }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const title = ctx.cell(row, 'title');
      if (!title) throw new BadRequestException('Title is required: it is what the document is called in the register.');

      const actionDate = dateCell(ctx, row, 'actionDate', 'Action Date');
      const actionDetail = ctx.cell(row, 'actionDetail') || null;
      /* A DATE WITH NO ACTION is a diary entry nobody can act on. It will come
         up on the action list, and whoever it comes up for will have no idea
         what they are meant to do. */
      if (actionDate && !actionDetail) {
        throw new BadRequestException(
          `This document carries an action date (${actionDate}) and nothing saying what has to be done. It would appear on the action list as a date with no instruction, and whoever it came up for would have to go and read the deed to find out why. Write the action, even briefly: "re-register the covenant", "option to renew expires".`);
      }
      const originalHeld = boolCell(ctx, row, 'originalHeld', true);
      const location = ctx.cell(row, 'physicalLocation') || null;
      /* THE WHOLE POINT OF THE REGISTER. */
      if (originalHeld && !location) {
        throw new BadRequestException(
          'This document is marked as an original the council holds, and nothing says where it is. A deed the council holds and cannot find is a deed the council does not have, which is the question this register exists to answer. Give the location — a strongroom, a cabinet, a box number, a solicitor\'s office — or set Original Held to N if the council only has a copy.');
      }

      const executed = dateCell(ctx, row, 'executedDate', 'Executed');
      const commenced = dateCell(ctx, row, 'commencedDate', 'Commenced');
      const expiry = dateCell(ctx, row, 'expiryDate', 'Expires');
      if (executed && expiry && expiry < executed) {
        throw new BadRequestException(
          `This document expires (${expiry}) before it was executed (${executed}). One of the two columns is the wrong way round, or the file's date format is reading them as day-month when they are month-day.`);
      }

      const customerId = await optionalRef(ctx, prep.customers,
        `SELECT id FROM property.customer WHERE lower(customer_number)=$1 LIMIT 1`,
        ctx.cell(row, 'partyCustomerNumber'), 'customer', 'Customers');
      const creditorId = await optionalRef(ctx, prep.creditors,
        `SELECT id FROM property.ap_creditor WHERE lower(creditor_number)=$1 LIMIT 1`,
        ctx.cell(row, 'partyCreditorNumber'), 'creditor', 'Creditors (AP)');
      const propertyId = await optionalRef(ctx, prep.properties,
        `SELECT id FROM property.property WHERE lower(property_number)=$1 LIMIT 1`,
        ctx.cell(row, 'propertyNumber'), 'property', 'Properties');
      const leaseId = await optionalRef(ctx, prep.leases,
        `SELECT id FROM property.lease_agreement WHERE lower(reference)=$1 LIMIT 1`,
        ctx.cell(row, 'leaseReference'), 'lease', 'Leases and Licences');
      const contractId = await optionalRef(ctx, prep.contracts,
        `SELECT id FROM property.procurement_contract WHERE lower(contract_number)=$1 LIMIT 1`,
        ctx.cell(row, 'contractNumber'), 'contract', 'Contracts');

      const version = numberCell(ctx, row, 'versionNo', 'Version');
      if (version !== null && version < 1) {
        throw new BadRequestException('A version is counted from 1. The first version of a document is version 1, not version 0.');
      }
      const supersedes = ctx.cell(row, 'supersedesReference').trim();
      const supplied = ctx.cell(row, 'reference').trim();
      if (supersedes && supplied && supersedes.toLowerCase() === supplied.toLowerCase()) {
        throw new BadRequestException(
          'This document supersedes itself. A chain that points at its own link makes the version history of the document infinite, and the register would never be able to say which version is current.');
      }
      return {
        line: row.line, naturalKey: (supplied || `line:${row.line}`).toLowerCase(),
        /* The chain is joined up in `finalize`, once every document in the file
           exists, because a file is not in dependency order and a document may
           supersede one further down it. */
        facts: supersedes ? { __supersedes: supersedes.toLowerCase() } : undefined,
        data: {
          supplied, title, actionDate, actionDetail, originalHeld, location,
          executed, commenced, expiry, customerId, creditorId, propertyId, leaseId, contractId, version,
          category: oneOf(ctx.cell(row, 'category'), DOC_CATEGORIES, 'Category', 'agreement'),
          state: oneOf(ctx.cell(row, 'state'), DOC_STATES, 'State', 'current'),
          description: ctx.cell(row, 'description') || null,
          parties: ctx.cell(row, 'parties') || null,
          noticeDays: numberCell(ctx, row, 'noticeDays', 'Notice Days'),
          custodian: ctx.cell(row, 'custodian') || null,
          confidential: boolCell(ctx, row, 'isConfidential'),
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, d.id FROM unnest($1::text[]) AS u(key)
           JOIN property.legal_document d ON lower(d.reference) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.legal_document
                SET category=$2, title=$3, description=COALESCE($4, description),
                    parties=COALESCE($5, parties), party_customer_id=COALESCE($6, party_customer_id),
                    party_creditor_id=COALESCE($7, party_creditor_id),
                    property_id=COALESCE($8, property_id), lease_id=COALESCE($9, lease_id),
                    contract_id=COALESCE($10, contract_id), executed_date=COALESCE($11, executed_date),
                    commenced_date=COALESCE($12, commenced_date),
                    action_date=COALESCE($13, action_date), action_detail=COALESCE($14, action_detail),
                    expiry_date=COALESCE($15, expiry_date), notice_days=COALESCE($16, notice_days),
                    original_held=$17, physical_location=COALESCE($18, physical_location),
                    custodian=COALESCE($19, custodian), version_no=COALESCE($20, version_no),
                    state=$21, is_confidential=$22, notes=COALESCE($23, notes), updated_at=now()
              WHERE id=$1`,
            [id, d.category, d.title, d.description, d.parties, d.customerId, d.creditorId,
              d.propertyId, d.leaseId, d.contractId, d.executed, d.commenced, d.actionDate,
              d.actionDetail, d.expiry, d.noticeDays, d.originalHeld, d.location, d.custodian,
              d.version, d.state, d.confidential, d.notes]);
          ctx.record('property.legal_document', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const reference = d.supplied || await ctx.seq('LEGAL_DOCUMENT_NUMBER');
        if (d.supplied) ctx.claimSequence('LEGAL_DOCUMENT_NUMBER', d.supplied);
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.legal_document
             (id, reference, category, title, description, parties, party_customer_id,
              party_creditor_id, property_id, lease_id, contract_id, executed_date,
              commenced_date, action_date, action_detail, expiry_date, notice_days,
              original_held, physical_location, custodian, version_no, state,
              is_confidential, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
                   COALESCE($21::int,1),$22,$23,$24)`,
          [newId, reference, d.category, d.title, d.description, d.parties, d.customerId,
            d.creditorId, d.propertyId, d.leaseId, d.contractId, d.executed, d.commenced,
            d.actionDate, d.actionDetail, d.expiry, d.noticeDays, d.originalHeld, d.location,
            d.custodian, d.version, d.state, d.confidential, d.notes]);
        ctx.record('property.legal_document', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: reference.toLowerCase() });
      }
      return out;
    },

    /**
     * JOIN UP THE SUPERSESSION CHAIN, once every document in the file exists.
     *
     * It cannot be done per row: a file is not in dependency order, and the
     * document a row supersedes may be three thousand lines further down it. So
     * the reference is kept on the ledger during validation and the chain is
     * resolved here in one statement, reading `imports.import_row` rather than
     * memory so that a resumed load joins the same chain a straight-through one
     * does.
     */
    finalize: async (ctx) => {
      /* TWO STATEMENTS, NOT ONE, and the reason matters. Written as a single
         statement with a data-modifying CTE, the two UPDATEs would both be able
         to target the same row — a document in the middle of a chain is the
         newer of one pair and the older of the next — and Postgres does not
         define what happens when one statement updates a row twice. One of the
         two pointers would be silently dropped, on exactly the documents whose
         history is longest. */
      const pairs = `
        SELECT d.id AS newer, o.id AS older
          FROM imports.import_row r
          JOIN property.legal_document d ON d.id = r.target_id
          JOIN property.legal_document o ON lower(o.reference) = r.mapped->>'__supersedes'
         WHERE r.batch_id = $1 AND r.mapped ? '__supersedes' AND o.id <> d.id`;
      await ctx.c.query(
        `UPDATE property.legal_document d SET supersedes_id = p.older
           FROM (${pairs}) p
          WHERE d.id = p.newer AND d.supersedes_id IS DISTINCT FROM p.older`, [ctx.batchId]);
      const joined = await ctx.c.query(
        `UPDATE property.legal_document o
            SET superseded_by = p.newer,
                state = CASE WHEN o.state = 'current' THEN 'superseded' ELSE o.state END
           FROM (${pairs}) p
          WHERE o.id = p.older AND o.superseded_by IS DISTINCT FROM p.newer`, [ctx.batchId]);
      return { supersessionsJoined: joined.rowCount ?? 0 };
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE state='current')::int AS current,
                count(*) FILTER (WHERE is_confidential)::int AS confidential,
                count(*) FILTER (WHERE state='current' AND action_date IS NOT NULL
                                   AND action_date < current_date)::int AS overdue,
                count(*) FILTER (WHERE original_held AND
                                   (physical_location IS NULL OR physical_location=''))::int AS nowhere,
                count(*) FILTER (WHERE category IN ('deed','land_title','easement','covenant')
                                   AND NOT original_held)::int AS copyonly
           FROM property.legal_document`)).rows[0];
      const orphan = (await ctx.c.query(
        /* Quoted from the MAPPED cell, not from the fact: the fact is
           lower-cased because it is what the join matches on, and a message
           that echoed it back would print the council's own reference in a case
           they never wrote it in. */
        `SELECT count(*)::int AS n,
                (array_agg(r.mapped->>'supersedesReference'))[1:5] AS examples
           FROM imports.import_row r
           JOIN property.legal_document d ON d.id = r.target_id
          WHERE r.batch_id=$1 AND r.mapped ? '__supersedes' AND d.supersedes_id IS NULL`,
        [ctx.batchId])).rows[0];

      const checks: LoaderCheck[] = [{
        key: 'legal.loaded', label: 'The documents this load brings across',
        state: 'ok', count: Number(r.n),
        detail: `${r.n} document(s), ${r.current} of them current and ${r.confidential} marked confidential. Every one of them now says where the original is, which is the question the register exists to answer.`,
      }];
      if (Number(r.overdue) > 0) {
        checks.push({
          key: 'legal.overdue', label: 'Current documents with an action date already past',
          state: 'warn', count: Number(r.overdue),
          detail: `${r.overdue} current document(s) carry an action date that has already gone by. Each one is something the council undertook to do and may not have done: a covenant to re-register, an option to exercise, an order to comply with. They are on the action list from go-live, which is the first time anything has put them in front of anybody.`,
        });
      }
      if (Number(orphan.n) > 0) {
        checks.push({
          key: 'legal.chain', label: 'Supersessions that found nothing to supersede',
          state: 'warn', count: Number(orphan.n),
          detail: `${orphan.n} document(s) say they supersede a reference that is not in the register${(orphan.examples || []).length ? `: ${(orphan.examples as string[]).filter(Boolean).join(', ')}` : ''}. The newer document loaded perfectly; what is missing is the older one it replaced, so the version history of that document starts in the middle. Load the superseded documents too, even in state "superseded": "what did the agreement say in 2014" is asked in a dispute and needs the 2014 document.`,
        });
      }
      if (Number(r.copyonly) > 0) {
        checks.push({
          key: 'legal.originals', label: 'Deeds and titles the council holds only a copy of',
          state: 'warn', count: Number(r.copyonly),
          detail: `${r.copyonly} deed(s), title(s), easement(s) or covenant(s) are recorded as a copy rather than an original. For a registered dealing that is normal — the original is at Land Registry Services. For an unregistered deed it means the council cannot produce the instrument it relies on, and that is worth knowing before somebody disputes it.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- one date helper ----------------------------------------------------- */

/**
 * An ISO date plus a whole number of years, kept in ISO.
 *
 * Done on the string rather than through `Date` on purpose: a renewable
 * interment right granted in 1974 and running fifty years expires in 2024, and
 * `new Date('1974-03-11')` parses as UTC midnight while `getFullYear()` reads
 * local time, so in any timezone behind UTC the answer comes back a day early.
 * On a register whose whole purpose is the date the council must write before,
 * a day is not a rounding error.
 */
function isoPlusYears(iso: string, years: number): string {
  const [y, m, d] = iso.split('-').map((p) => Number(p));
  const ny = y + Math.trunc(years);
  /* 29 February plus a year is 28 February: the last day of the month it lands
     in, which is what every lease and every right does with it. */
  const last = new Date(Date.UTC(ny, m, 0)).getUTCDate();
  return `${String(ny).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/* =============================================================================
 * loaders.parking.ts — a council's PARKING SCHEME, loaded from the files it
 * already has.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 *
 * The parking module can do nothing at all until somebody has drawn the scheme:
 * an area is the zone a permit is valid in, and an area with no streets in it
 * places no address, so no permit can be issued and no resident can apply. That
 * is not a few rows. A council with four permit areas has every street in the
 * inner suburbs mapped to one of them, often by house-number range and
 * sometimes by side of the road — hundreds of lines, which exist today as the
 * schedule attached to the council's parking policy or as the spreadsheet the
 * rangers work off.
 *
 * Without a loader, "Set Up Your Council" would hand that back to an officer
 * and a mouse, on the one dataset where a wrong row means a resident holds a
 * permit that is valid where they do not park and invalid where they do.
 *
 * ---- WHAT IS HERE, AND IN WHICH ORDER ---------------------------------------
 *
 *   7.61  Parking Permit Areas        property.parking_area
 *   7.62  Streets In Permit Areas     property.parking_area_street
 *   7.63  Parking Area Exceptions     property.parking_entitlement
 *   7.64  Parking Permit Fees         property.parking_fee
 *
 * The streets depend on the areas AND on the street register loaded at 1.3, and
 * say so, so the wizard greys the step out and names the step that is missing
 * rather than letting an operator run it and meet four hundred unmatched street
 * names.
 *
 * The last two depend on the PERMIT TYPES, which are configured on the staff
 * screen rather than loaded: a council has one to four parking permit types, not
 * hundreds, and each carries fifteen rules that are decisions rather than data.
 * The two files that are genuinely bulky — the streets, and the fee tiers where
 * a council prices per area — are the two that have a loader. This is the same
 * line loaders.sr-config.ts draws around `sr_workflow`, and it is written down
 * here for the same reason: so nobody wonders which step they missed.
 *
 * ---- THE FOUR THINGS THAT GO WRONG, AND ARE REFUSED OR REPORTED BY NAME -----
 *
 * 1. A HOUSE-NUMBER RANGE WITH ONLY ONE END. "From 1" with no end reads as part
 *    of a street to a person and as the whole street to the matcher, and the two
 *    disagree the first time somebody at the far end applies. Refused, with the
 *    sentence that says what to do instead.
 *
 * 2. A STREET IN TWO AREAS BY ACCIDENT. Councils really do divide a street
 *    between two zones, so this cannot be refused — but a WHOLE street in two
 *    areas makes every address on it ambiguous, and every resident applying is
 *    then asked a question the council did not mean to ask. Loaded, counted, and
 *    named in the report.
 *
 * 3. AN AREA WITH NO STREETS. It looks like finished configuration on every
 *    screen in the product and can place no address at all. Reported as a
 *    failing check, because it is the state in which the module appears set up
 *    and does nothing.
 *
 * 4. AN EXCEPTION THAT REFUSES AND SAYS NOTHING. An area entitlement of zero is
 *    "no permit here", and the resident is shown the reason. Without one they
 *    are shown a door. Refused.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import type {
  ApplyOutcome, IndexQuery, LoaderDefinition, PrepareResult,
} from './loader.types';
import { lookupIndex, resolveLookup, viaClient } from './loaders';

const yesNo = (raw: string, dflt: boolean): boolean => {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return dflt;
  return ['y', 'yes', 'true', '1', 't'].includes(v);
};

const intOr = (raw: string, dflt: number): number => {
  const n = Number(String(raw ?? '').trim());
  return Number.isFinite(n) ? Math.round(n) : dflt;
};

const intOrNull = (raw: string): number | null => {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : null;
};

const moneyOrNull = (raw: string): number | null => {
  const s = String(raw ?? '').trim().replace(/[$,\s]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};

/** A code the council supplied, kept as they wrote it bar whitespace, or minted
 *  from the name when the column is blank. Every other file in this family
 *  points at an area by code, so it has to be stable and it has to be theirs. */
function codeOrMint(given: string, name: string, what: string): string {
  const g = String(given ?? '').trim();
  if (g) return g;
  const minted = String(name ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
  if (!minted) throw new BadRequestException(`${what} needs a code or a name to make one from.`);
  return minted;
}

/* The three ways a council divides a street, as a fixed lookup so the
   value-mapping screen OFFERS them rather than leaving an operator to guess and
   be refused on load. `cutovertest.js` holds the rule that every value a lookup
   field offers is one it accepts. */
const SIDES = ['both', 'odd', 'even'] as const;
const fixedIndex = (values: readonly string[], source: string) =>
  lookupIndex(values.map((v) => ({ id: v, code: v, label: v })), source);
const SIDE_INDEX = () => fixedIndex(SIDES, 'both sides, odd numbers or even numbers');
const RULE_INDEX = () => fixedIndex(['ignore', 'disclose', 'refuse'] as const,
  'what off-street parking does: ignore, disclose or refuse');

/* -------------------------------------------------------------------------
 * The reference indexes. ONE function serving both the mapping screen
 * (`accepts`, on the pool) and the load itself (`prepare`, on the
 * transaction's client), so the screen cannot tell an operator a value is
 * unmatched and then load it perfectly.
 * ---------------------------------------------------------------------- */
export const PARKING_REF = {
  areas: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.parking_area ORDER BY code`),
    'the Parking Permit Areas loaded at the previous step'),
  /* The PARKING permit types only, and not the whole permit catalogue: a food
     premises approval has no area and no household entitlement, and offering it
     here would be offering a row that can only be refused. */
  types: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT t.id, t.code, t.name AS label
               FROM property.parking_type pt
               JOIN property.permit_type t ON t.id = pt.permit_type_id
              ORDER BY t.code`),
    'the parking permit types configured in Permits & Approvals'),
  /* `fee_code` and not `code`: the fees register spells it the long way, and a
     lookup that names the wrong column is a 500 on the mapping screen rather
     than an empty list, which is how this was found. */
  fees: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, fee_code AS code, name AS label FROM property.fee WHERE is_active ORDER BY fee_code`),
    'the council\'s own Fees register'),
};

/* =========================================================================
 *  7.61  THE AREAS
 * ====================================================================== */
export function parkingAreas(): LoaderDefinition {
  return {
    key: 'parking_areas', module: 'parking', label: 'Parking Permit Areas', order: 7.61,
    table: 'property.parking_area', keyColumn: 'code',
    naturalKey: {
      field: 'code', label: 'Area Code',
      describe: 'Your own code for the area. The street mappings, the area exceptions and every issued permit point at it, so it is kept exactly as supplied. Re-loading the file updates each area rather than creating a second one.',
    },
    guidance: 'An AREA is the zone a permit is valid in. SIGN TEXT is the wording on the council\'s own signs, typed by the council rather than chosen by this product: NSW councils use both "Permit Holders Excepted" and "Permit Holders Accepted", and a resident comparing their permit against a sign is entitled to read the same words on both. DESCRIPTION is how the area is explained to a resident deciding whether it is theirs, in words rather than a code: "the streets between the railway line and the river".',
    fields: [
      { code: 'code', label: 'Area Code', hint: 'Yours. Kept. Blank makes one from the name.' },
      { code: 'name', label: 'Area Name', required: true, hint: 'What a resident and a parking officer both see' },
      { code: 'signText', label: 'Sign Text', aliases: ['sign'], hint: 'The wording on the council\'s signs, e.g. 2P PERMIT HOLDERS EXCEPTED AREA A' },
      { code: 'description', label: 'Description For Residents', aliases: ['description'], hint: 'How to tell a resident whether this area is theirs' },
      { code: 'notes', label: 'Notes For Staff' },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number' },
      { code: 'isActive', label: 'In Use', kind: 'boolean', hint: 'Blank is in use' },
    ],
    sample: ['AREA_A', 'Central business area', '2P PERMIT HOLDERS EXCEPTED AREA A', 'The streets between the railway line and the river', '', '10', 'Y'],

    async validate(ctx, row) {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Area Name is required');
      const code = codeOrMint(ctx.cell(row, 'code'), name, 'A parking area');
      return {
        line: row.line, naturalKey: code.toLowerCase(),
        data: {
          code, name,
          signText: ctx.cell(row, 'signText') || null,
          description: ctx.cell(row, 'description') || null,
          notes: ctx.cell(row, 'notes') || null,
          sortOrder: intOr(ctx.cell(row, 'sortOrder'), 100),
          isActive: yesNo(ctx.cell(row, 'isActive'), true),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT id, lower(code::text) AS k FROM property.parking_area WHERE lower(code::text) = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.parking_area
                SET name=$2, sign_text=$3, description=$4, notes=$5, seq=$6, is_active=$7, updated_at=now()
              WHERE id=$1`,
            [id, d.name, d.signText, d.description, d.notes, d.sortOrder, d.isActive]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.parking_area (code, name, sign_text, description, notes, seq, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, sign_text=EXCLUDED.sign_text
           RETURNING id, (xmax=0) AS inserted`,
          [d.code, d.name, d.signText, d.description, d.notes, d.sortOrder, d.isActive]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.parking_area', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id });
      }
      return out;
    },

    /* AN AREA WITH NO SIGN TEXT is not an error and is worth knowing about: the
       resident's permit screen and the parking officer's answer both quote it,
       and a council that has not supplied it has two screens quoting nothing. */
    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS areas,
                count(*) FILTER (WHERE sign_text IS NULL OR btrim(sign_text) = '')::int AS "noSign",
                count(*) FILTER (WHERE description IS NULL OR btrim(description) = '')::int AS "noDescription"
           FROM property.parking_area WHERE is_active`)).rows[0];
      const unsigned = (await ctx.c.query(
        `SELECT name FROM property.parking_area
          WHERE is_active AND (sign_text IS NULL OR btrim(sign_text) = '') ORDER BY name LIMIT 5`)).rows.map((x: any) => x.name);
      return {
        checks: [
          {
            key: 'parking_areas_loaded', label: 'Parking permit areas in use',
            state: r.areas > 0 ? 'ok' : 'fail',
            count: r.areas,
            detail: r.areas > 0
              ? `${r.areas} area(s). Each one still needs its streets, at the next step: an area with no streets places no address, so no permit can be issued for it and no resident can apply.`
              : 'No parking permit areas exist, so nothing can be issued and no resident can apply. Load this file, or draw the areas on the Permit Areas & Streets screen.',
          },
          {
            key: 'parking_areas_signs', label: 'Areas with no sign wording',
            state: r.noSign ? 'warn' : 'ok',
            count: r.noSign,
            detail: r.noSign
              ? `${r.noSign} area(s) have no sign wording. The resident's permit screen and the parking officer's answer both quote it, so both will show nothing. It is the one line that lets a resident check their permit against the sign in front of them.`
              : 'Every area carries the wording on its own signs.',
            examples: unsigned,
          },
        ],
      };
    },
  };
}

/* =========================================================================
 *  7.62  THE STREETS IN EACH AREA
 * ====================================================================== */
export function parkingAreaStreets(): LoaderDefinition {
  return {
    key: 'parking_area_streets', module: 'parking', label: 'Streets In Permit Areas', order: 7.62,
    table: 'property.parking_area_street', keyColumn: 'id',
    dependsOn: ['streets', 'parking_areas'],
    naturalKey: {
      field: 'areaCode', label: 'Area Code + Street + Range',
      describe: 'One row per piece of street in an area. The same area, street and house-number range re-loaded updates that row rather than adding a second copy, so the file can be loaded again after a correction.',
    },
    guidance: 'This is the schedule attached to the council\'s parking policy: which streets are in which area, and where a street is divided. A WHOLE STREET is a row with both house-number columns blank. PART OF A STREET gives BOTH ends of the range — one end on its own reads as part of a street to a person and as the rest of the street to the matcher, and the two disagree the first time somebody at the far end applies, so it is refused. Where the council only knows the boundary in words ("east of the roundabout"), leave the numbers blank and put the words in BOUNDARY NOTE: that row is then offered to the resident as a candidate for a person to decide rather than placing an address on its own, and it is counted as unfinished setup until somebody gives it numbers.',
    fields: [
      { code: 'areaCode', label: 'Area Code', required: true, kind: 'lookup', aliases: ['area'],
        hint: 'Matched against the Parking Permit Areas loaded at the previous step',
        accepts: (o) => PARKING_REF.areas(o.query) },
      { code: 'streetName', label: 'Street Name', required: true, aliases: ['street'],
        hint: 'As it appears in the street register loaded at step 1.3' },
      { code: 'suburb', label: 'Suburb', hint: 'Needed only where the same street name is in more than one suburb' },
      { code: 'houseFrom', label: 'House Numbers From', aliases: ['from'], hint: 'Blank for the whole street. Give both ends or neither.' },
      { code: 'houseTo', label: 'House Numbers To', aliases: ['to'] },
      { code: 'side', label: 'Side', kind: 'lookup', hint: 'both, odd or even. Blank is both sides.',
        accepts: async () => SIDE_INDEX() },
      { code: 'boundaryNote', label: 'Boundary Note', aliases: ['segmentNote', 'note'],
        hint: 'Where the boundary is, in words, when the council has no numbers for it' },
      { code: 'isActive', label: 'In Use', kind: 'boolean', hint: 'Blank is in use' },
    ],
    sample: ['AREA_A', 'Poplar', 'Armidale', '1', '99', 'odd', '', 'Y'],

    prepare: async (ctx) => ({
      areas: await PARKING_REF.areas(viaClient(ctx)),
      /* The street cache, exactly as the property loader keeps one: a council's
         schedule names the same street on many rows and a lookup per row would
         be a query per row. */
      streets: new Map<string, string>(),
    }),

    async validate(ctx, row, prep: PrepareResult) {
      const areaCode = ctx.cell(row, 'areaCode');
      const areaId = resolveLookup(prep.areas, areaCode, 'Area Code');
      if (!areaId) throw new BadRequestException('Area Code is required and must name a loaded parking area');

      const streetName = ctx.cell(row, 'streetName');
      if (!streetName) throw new BadRequestException('Street Name is required');
      const suburb = ctx.cell(row, 'suburb');
      const cacheKey = `${streetName.toLowerCase()}|${suburb.toLowerCase()}`;
      let streetId = prep.streets.get(cacheKey) || null;
      if (!streetId) {
        const r = await ctx.c.query(
          `SELECT s.id FROM property.street s LEFT JOIN property.suburb su ON su.id = s.suburb_id
            WHERE (lower(s.name) = lower($1) OR lower(s.full_name) LIKE lower($1) || ' %')
              AND ($2 = '' OR lower(su.name) = lower($2)) LIMIT 2`, [streetName, suburb]);
        if (!r.rowCount) {
          throw new BadRequestException(
            `Street "${streetName}${suburb ? ', ' + suburb : ''}" is not in the street register — load Streets first, at step 1.3.`);
        }
        if (r.rowCount > 1) {
          throw new BadRequestException(
            `"${streetName}" matches more than one street — add a Suburb column to say which. A parking area mapped onto the wrong suburb's street is a permit valid where the holder does not park.`);
        }
        streetId = r.rows[0].id;
        prep.streets.set(cacheKey, streetId!);
      }

      const from = ctx.cell(row, 'houseFrom') || null;
      const to = ctx.cell(row, 'houseTo') || null;
      /* REFUSAL 1. The same sentence the staff screen and the API give, because
         it is the same mistake arriving by a different door. */
      if ((from && !to) || (!from && to)) {
        throw new BadRequestException(
          'Give both ends of the house-number range, or neither. One end on its own reads as part of a street to a person and as the rest of the street to the matcher, and they disagree the first time somebody at the far end applies. If the council only knows the boundary in words, leave the numbers blank and put the words in Boundary Note.');
      }
      const sideRaw = String(ctx.cell(row, 'side') ?? '').trim().toLowerCase();
      if (sideRaw && !SIDES.includes(sideRaw as any)) {
        throw new BadRequestException(`Side "${ctx.cell(row, 'side')}" is not one of ours. We accept ${SIDES.join(', ')}.`);
      }
      const side = sideRaw === 'odd' || sideRaw === 'even' ? sideRaw : null;

      return {
        line: row.line,
        naturalKey: `${String(areaCode).toLowerCase()}|${streetId}|${(from || '').toLowerCase()}|${(to || '').toLowerCase()}`,
        data: {
          areaId, streetId, houseFrom: from, houseTo: to, side,
          boundaryNote: ctx.cell(row, 'boundaryNote') || null,
          isActive: yesNo(ctx.cell(row, 'isActive'), true),
        },
      };
    },

    findExisting: async (ctx, _keys) => {
      const r = await ctx.c.query(
        `SELECT s.id,
                lower(a.code::text) || '|' || s.street_id::text || '|'
                  || lower(COALESCE(s.house_from, '')) || '|' || lower(COALESCE(s.house_to, '')) AS k
           FROM property.parking_area_street s
           JOIN property.parking_area a ON a.id = s.area_id`);
      return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.parking_area_street
                SET segment_note=$2, side=$3, is_active=$4, updated_at=now() WHERE id=$1`,
            [id, d.boundaryNote, d.side, d.isActive]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.parking_area_street
             (area_id, street_id, house_from, house_to, segment_note, side, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (area_id, street_id, house_from, house_to, segment_note)
             DO UPDATE SET is_active = true, side = EXCLUDED.side
           RETURNING id, (xmax=0) AS inserted`,
          [d.areaId, d.streetId, d.houseFrom, d.houseTo, d.boundaryNote, d.side, d.isActive]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.parking_area_street', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        const o: ApplyOutcome = { line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id };
        /* SAID ON THE ROW, not only in the report. A boundary given in words
           cannot place an address, and an operator who loads four hundred lines
           and reads one summary number will not find the six that need a
           person unless each one says so where they are looking. */
        if (d.boundaryNote && !d.houseFrom) {
          o.note = 'Loaded as a candidate, not an answer: a boundary described in words cannot place an address on its own, so a resident applying in this street will be asked which area they are in until somebody gives this row house numbers';
        }
        out.push(o);
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS mappings,
                count(DISTINCT area_id)::int AS areas,
                count(*) FILTER (WHERE segment_note IS NOT NULL AND house_from IS NULL AND house_to IS NULL)::int AS "needPerson"
           FROM property.parking_area_street WHERE is_active`)).rows[0];
      /* CHECK 3. An area with no streets looks like finished configuration on
         every screen in this product and can place no address at all. */
      const empty = (await ctx.c.query(
        `SELECT a.name FROM property.parking_area a
          WHERE a.is_active
            AND NOT EXISTS (SELECT 1 FROM property.parking_area_street s WHERE s.area_id = a.id AND s.is_active)
          ORDER BY a.name LIMIT 5`)).rows.map((x: any) => x.name);
      /* CHECK 2. A WHOLE street in two areas, which makes every address on it
         ambiguous. Councils really do divide a street between two zones, and
         that is the row with house numbers on it; this counts the rows with
         none, which is the accident. */
      const overlap = (await ctx.c.query(
        `SELECT st.name || COALESCE(' ' || st.street_type_name, '')
                  || COALESCE(', ' || st.suburb_name, '') AS label
           FROM property.parking_area_street s
           JOIN property.street st ON st.id = s.street_id
          WHERE s.is_active AND s.house_from IS NULL AND s.house_to IS NULL AND s.segment_note IS NULL
          GROUP BY st.id, st.name, st.street_type_name, st.suburb_name
         HAVING count(DISTINCT s.area_id) > 1
          ORDER BY label LIMIT 5`)).rows.map((x: any) => x.label);
      return {
        checks: [
          {
            key: 'parking_streets_loaded', label: 'Streets mapped to a permit area',
            state: r.mappings > 0 ? 'ok' : 'fail',
            count: r.mappings,
            detail: r.mappings > 0
              ? `${r.mappings} mapping(s) across ${r.areas} area(s).`
              : 'No street is in any permit area, so no address resolves to one and no permit can be issued. This is the file that makes the module work.',
          },
          {
            key: 'parking_areas_empty', label: 'Areas with no streets in them',
            state: empty.length ? 'fail' : 'ok',
            count: empty.length,
            detail: empty.length
              ? `${empty.length === 1 ? 'One area has' : `${empty.length} areas have`} no streets, so no address resolves to ${empty.length === 1 ? 'it' : 'them'} and no permit can be issued. On every other screen in this product ${empty.length === 1 ? 'it looks' : 'they look'} like finished configuration.`
              : 'Every area in use has at least one street in it.',
            examples: empty,
          },
          {
            key: 'parking_streets_overlap', label: 'Whole streets in more than one area',
            state: overlap.length ? 'warn' : 'ok',
            count: overlap.length,
            detail: overlap.length
              ? `${overlap.length} street(s) are mapped WHOLE into more than one area, so every address on them is ambiguous and every resident applying is asked which area they are in. Where a street really is divided between two areas, give each row its house-number range instead.`
              : 'No street is mapped whole into two areas.',
            examples: overlap,
          },
          {
            key: 'parking_streets_need_person', label: 'Boundaries described in words',
            state: r.needPerson ? 'warn' : 'ok',
            count: r.needPerson,
            detail: r.needPerson
              ? `${r.needPerson} mapping(s) describe their boundary in words rather than house numbers. Those cannot place an address on their own: they are offered to the resident as a candidate for a person to decide. That is honest, and it is unfinished setup — give them house numbers and the applications stop asking.`
              : 'Every street mapping can place an address on its own.',
          },
        ],
      };
    },
  };
}

/* =========================================================================
 *  7.63  THE AREAS WHERE THE RULES ARE DIFFERENT
 * ====================================================================== */
export function parkingEntitlements(): LoaderDefinition {
  return {
    key: 'parking_entitlements', module: 'parking', label: 'Parking Area Exceptions', order: 7.63,
    table: 'property.parking_entitlement', keyColumn: 'id',
    dependsOn: ['parking_areas'],
    naturalKey: {
      field: 'typeCode', label: 'Permit Type Code + Area Code',
      describe: 'One row per permit type and area. Re-loading the file updates the exception on each pair rather than adding a second copy.',
    },
    guidance: 'The permit type carries the council\'s GENERAL rule; a row here overrides it for one area. That is the shape every scheme this product has met actually has: one resident permit type, and three streets where the rule is different because the parking there is worse. WHAT THE RESIDENT IS TOLD is required wherever this exception refuses or limits somebody, because they are shown that sentence: "not eligible" is a door, and "properties in these streets are eligible for one permit, and only where there is no off-street parking" is an answer. The permit types themselves are configured on the Parking Permit Rules screen rather than loaded: a council has one to four of them and each carries fifteen rules that are decisions rather than data.',
    fields: [
      { code: 'typeCode', label: 'Permit Type Code', required: true, kind: 'lookup', aliases: ['type', 'permitType'],
        hint: 'Matched against the parking permit types configured in Permits & Approvals',
        accepts: (o) => PARKING_REF.types(o.query) },
      { code: 'areaCode', label: 'Area Code', required: true, kind: 'lookup', aliases: ['area'],
        accepts: (o) => PARKING_REF.areas(o.query) },
      { code: 'maxPerHousehold', label: 'Permits Per Household Here', kind: 'number', aliases: ['max'],
        hint: 'Blank uses the permit type\'s own number. Zero means no permit is issued in this area at all.' },
      { code: 'offstreetRule', label: 'Off-Street Parking Here', kind: 'lookup',
        hint: 'ignore, disclose or refuse. Blank uses the permit type\'s own rule.',
        accepts: async () => RULE_INDEX() },
      { code: 'minLeaseMonths', label: 'Lease Months A Tenant Needs', kind: 'number',
        hint: 'Blank uses the permit type\'s own number' },
      { code: 'reason', label: 'What The Resident Is Told',
        hint: 'Required where this exception refuses or limits. The resident reads this sentence.' },
      { code: 'isActive', label: 'In Use', kind: 'boolean', hint: 'Blank is in use' },
    ],
    sample: ['RES_PARK', 'AREA_C', '1', 'refuse', '', 'These streets are too narrow for parking on both sides, and the properties in them were built with off-street parking, so a permit is issued only where there is none.', 'Y'],

    prepare: async (ctx) => ({
      types: await PARKING_REF.types(viaClient(ctx)),
      areas: await PARKING_REF.areas(viaClient(ctx)),
    }),

    async validate(ctx, row, prep: PrepareResult) {
      const typeCode = ctx.cell(row, 'typeCode');
      const areaCode = ctx.cell(row, 'areaCode');
      const permitTypeId = resolveLookup(prep.types, typeCode, 'Permit Type Code');
      const areaId = resolveLookup(prep.areas, areaCode, 'Area Code');
      if (!permitTypeId) {
        throw new BadRequestException(
          'Permit Type Code is required and must name a parking permit type. Parking permit types are configured on the Parking Permit Rules screen; a food premises approval or a works zone is not one and has no area.');
      }
      if (!areaId) throw new BadRequestException('Area Code is required and must name a loaded parking area');

      const maxPerHousehold = intOrNull(ctx.cell(row, 'maxPerHousehold'));
      const ruleRaw = String(ctx.cell(row, 'offstreetRule') ?? '').trim().toLowerCase();
      if (ruleRaw && !['ignore', 'disclose', 'refuse'].includes(ruleRaw)) {
        throw new BadRequestException(
          `Off-Street Parking Here "${ctx.cell(row, 'offstreetRule')}" is not one of ours. We accept ignore, disclose, refuse.`);
      }
      const reason = ctx.cell(row, 'reason') || null;
      /* REFUSAL 4. An exception that refuses and says nothing leaves the
         resident at a door. The same rule the API enforces, so a council cannot
         get past it by loading a file instead of using the screen. */
      if (!reason && (maxPerHousehold === 0 || ruleRaw === 'refuse')) {
        throw new BadRequestException(
          'This exception refuses a permit, so What The Resident Is Told is required: they are shown that sentence, and "not eligible" on its own is a door rather than an answer.');
      }

      return {
        line: row.line,
        naturalKey: `${String(typeCode).toLowerCase()}|${String(areaCode).toLowerCase()}`,
        data: {
          permitTypeId, areaId, maxPerHousehold,
          offstreetRule: ruleRaw || null,
          minLeaseMonths: intOrNull(ctx.cell(row, 'minLeaseMonths')),
          reason,
          isActive: yesNo(ctx.cell(row, 'isActive'), true),
        },
      };
    },

    findExisting: async (ctx, _keys) => {
      const r = await ctx.c.query(
        `SELECT e.id, lower(t.code::text) || '|' || lower(a.code::text) AS k
           FROM property.parking_entitlement e
           JOIN property.permit_type t ON t.id = e.permit_type_id
           JOIN property.parking_area a ON a.id = e.area_id`);
      return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.parking_entitlement
                SET max_per_household=$2, offstreet_rule=$3, min_lease_months=$4, reason=$5, is_active=$6, updated_at=now()
              WHERE id=$1`,
            [id, d.maxPerHousehold, d.offstreetRule, d.minLeaseMonths, d.reason, d.isActive]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.parking_entitlement
             (permit_type_id, area_id, max_per_household, offstreet_rule, min_lease_months, reason, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (permit_type_id, area_id)
             DO UPDATE SET max_per_household=EXCLUDED.max_per_household, offstreet_rule=EXCLUDED.offstreet_rule,
                           min_lease_months=EXCLUDED.min_lease_months, reason=EXCLUDED.reason, is_active=true
           RETURNING id, (xmax=0) AS inserted`,
          [d.permitTypeId, d.areaId, d.maxPerHousehold, d.offstreetRule, d.minLeaseMonths, d.reason, d.isActive]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.parking_entitlement', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS exceptions,
                count(*) FILTER (WHERE max_per_household = 0)::int AS "noPermit",
                count(*) FILTER (WHERE offstreet_rule = 'refuse')::int AS "offstreetRefuses"
           FROM property.parking_entitlement WHERE is_active`)).rows[0];
      return {
        checks: [
          {
            key: 'parking_entitlements', label: 'Areas where the rules are different',
            state: 'ok',
            count: r.exceptions,
            detail: `${r.exceptions} exception(s). ${r.noPermit} area(s) issue no permit of that type at all, and ${r.offstreetRefuses} refuse a permit where the property has any off-street parking. Every area without an exception uses the permit type's own entitlement.`,
          },
        ],
      };
    },
  };
}

/* =========================================================================
 *  7.64  THE FEE TIERS
 * ====================================================================== */
export function parkingFees(): LoaderDefinition {
  return {
    key: 'parking_fees', module: 'parking', label: 'Parking Permit Fees', order: 7.64,
    table: 'property.parking_fee', keyColumn: 'id',
    naturalKey: {
      field: 'typeCode', label: 'Permit Type Code + From Permit + Concession',
      describe: 'One row per permit type, starting permit number and concession flag. Re-loading the file updates the price on each tier rather than adding a second copy.',
    },
    guidance: 'A TIER applies from its permit number upwards until a later tier says otherwise, so a council charging $81 for a household\'s first permit and $219 for its second needs two rows: "1" and "2". Which permit of the household a permit is, is stored on the permit rather than recomputed, because a permit whose sequence changed later would be a permit whose price changed. A row marked REPLACEMENT is different: it is what the council charges to print a permit again that has been lost, stolen or damaged, it is one price for the whole permit type rather than a tier, and the permit number column is ignored on it. Leave it out entirely where the council does not charge for a reprint, because no row means no fee rather than the permit\'s own price. Give either an AMOUNT or a FEE CODE from the council\'s own Fees register, never both: two prices for one tier is a question nobody can answer and the database refuses it. The fee register is the better answer where the council has one, because the price then moves with the adopted fees and schedules rather than being retyped here each year.',
    fields: [
      { code: 'typeCode', label: 'Permit Type Code', required: true, kind: 'lookup', aliases: ['type', 'permitType'],
        accepts: (o) => PARKING_REF.types(o.query) },
      { code: 'fromSeq', label: 'Applies From Permit Number', kind: 'number', aliases: ['from', 'seq'],
        hint: '1 is a household\'s first permit. Blank is 1.' },
      { code: 'concession', label: 'Concession Price', kind: 'boolean', hint: 'Blank is no' },
      { code: 'amount', label: 'Amount', kind: 'number', hint: 'A price typed here. Leave blank if you give a Fee Code.' },
      { code: 'feeCode', label: 'Fee Code', kind: 'lookup', aliases: ['fee'],
        hint: 'A fee from the council\'s own Fees register. Leave blank if you give an Amount.',
        accepts: (o) => PARKING_REF.fees(o.query) },
      { code: 'label', label: 'What The Receipt Says',
        hint: '"Permit fee" beside an unexpected number is a complaint. A sentence is an explanation.' },
      { code: 'purpose', label: 'What The Fee Is For',
        hint: 'Blank or "Permit" is the permit itself. "Replacement" is the charge for printing a permit again that has been lost, and the permit number column is ignored on it.' },
      { code: 'isActive', label: 'In Use', kind: 'boolean', hint: 'Blank is in use' },
    ],
    sample: ['RES_PARK', '2', 'N', '219.00', '', 'Second resident parking permit for this household', 'Permit', 'Y'],

    prepare: async (ctx) => ({
      types: await PARKING_REF.types(viaClient(ctx)),
      fees: await PARKING_REF.fees(viaClient(ctx)),
    }),

    async validate(ctx, row, prep: PrepareResult) {
      const typeCode = ctx.cell(row, 'typeCode');
      const permitTypeId = resolveLookup(prep.types, typeCode, 'Permit Type Code');
      if (!permitTypeId) {
        throw new BadRequestException(
          'Permit Type Code is required and must name a parking permit type. Parking permit types are configured on the Parking Permit Rules screen.');
      }
      const fromSeq = intOr(ctx.cell(row, 'fromSeq'), 1);
      if (fromSeq < 1 || fromSeq > 99) {
        throw new BadRequestException('Applies From Permit Number has to be between 1 and 99. 1 is a household\'s first permit.');
      }
      const amount = moneyOrNull(ctx.cell(row, 'amount'));
      const feeId = resolveLookup(prep.fees, ctx.cell(row, 'feeCode'), 'Fee Code');
      /* The database's own CHECK, said here in words, because a council whose
         file carries both columns filled in for every row would otherwise meet
         a constraint violation rather than a sentence. */
      if (amount != null && feeId) {
        throw new BadRequestException(
          'Give either an Amount or a Fee Code, not both. Two prices for one tier is a question nobody can answer.');
      }
      if (amount == null && !feeId) {
        throw new BadRequestException(
          'Give an Amount or a Fee Code. A tier with no price is not "free": leave the tier out of the file entirely if the council does not charge for that permit.');
      }
      const concession = yesNo(ctx.cell(row, 'concession'), false);
      /* ---- WHAT THE FEE IS FOR -----------------------------------------
         A word rather than a code, because the council's own file says
         "Replacement permit" in a column of its own and a loader that made an
         officer look up a value for it would be a loader nobody finished. */
      const rawPurpose = String(ctx.cell(row, 'purpose') || '').trim().toLowerCase();
      let purpose = 'permit';
      if (rawPurpose) {
        if (/^(replace|replacement|reprint|reissue|lost)$/.test(rawPurpose)) purpose = 'replacement';
        else if (/^(permit|new|original|standard)$/.test(rawPurpose)) purpose = 'permit';
        else {
          throw new BadRequestException(
            `"${ctx.cell(row, 'purpose')}" is not something a parking fee can be for. Use "Permit" for the permit itself or "Replacement" for the charge to print one again, or leave it blank for the permit.`);
        }
      }
      /* THE PERMIT NUMBER IS MEANINGLESS ON A REPLACEMENT, so it is forced to 1
         rather than carried: a council whose file left 2 in that column on the
         replacement row would otherwise get a fee the module looks for under a
         key it never asks about, which is a fee that silently does nothing. */
      const seq = purpose === 'replacement' ? 1 : fromSeq;
      return {
        line: row.line,
        naturalKey: purpose === 'replacement'
          ? `${String(typeCode).toLowerCase()}|r|${concession ? 'c' : 'f'}`
          : `${String(typeCode).toLowerCase()}|${seq}|${concession ? 'c' : 'f'}`,
        data: {
          permitTypeId, fromSeq: seq, concession, amount, feeId, purpose,
          label: ctx.cell(row, 'label') || null,
          isActive: yesNo(ctx.cell(row, 'isActive'), true),
        },
      };
    },

    findExisting: async (ctx, _keys) => {
      const r = await ctx.c.query(
        `SELECT f.id, lower(t.code::text) || '|'
                  || CASE WHEN f.purpose = 'replacement' THEN 'r' ELSE f.from_seq::text END || '|'
                  || CASE WHEN f.concession THEN 'c' ELSE 'f' END AS k
           FROM property.parking_fee f
           JOIN property.permit_type t ON t.id = f.permit_type_id
          WHERE f.book_passes IS NULL`);
      return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.parking_fee SET amount=$2, fee_id=$3, label=$4, is_active=$5, updated_at=now() WHERE id=$1`,
            [id, d.amount, d.feeId, d.label, d.isActive]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        /* THE CONFLICT TARGET HAS TO NAME THE INDEX'S OWN PREDICATE. Both
           uniqueness rules on this table are PARTIAL indexes, and Postgres will
           not infer a partial index from a bare column list: the clause has to
           repeat the predicate or the insert fails to plan at all. */
        const ins = await ctx.c.query(
          d.purpose === 'replacement'
            ? `INSERT INTO property.parking_fee (permit_type_id, from_seq, concession, amount, fee_id, label, is_active, purpose)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'replacement')
               ON CONFLICT (permit_type_id, concession) WHERE purpose = 'replacement'
                 DO UPDATE SET amount=EXCLUDED.amount, fee_id=EXCLUDED.fee_id, label=EXCLUDED.label, is_active=true
               RETURNING id, (xmax=0) AS inserted`
            : `INSERT INTO property.parking_fee (permit_type_id, from_seq, concession, amount, fee_id, label, is_active, purpose)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'permit')
               ON CONFLICT (permit_type_id, from_seq, concession) WHERE book_passes IS NULL AND purpose = 'permit'
                 DO UPDATE SET amount=EXCLUDED.amount, fee_id=EXCLUDED.fee_id, label=EXCLUDED.label, is_active=true
               RETURNING id, (xmax=0) AS inserted`,
          [d.permitTypeId, d.fromSeq, d.concession, d.amount, d.feeId, d.label, d.isActive]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.parking_fee', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS tiers,
                count(DISTINCT permit_type_id)::int AS types,
                count(*) FILTER (WHERE concession)::int AS concessions,
                count(*) FILTER (WHERE purpose = 'replacement')::int AS replacements
           FROM property.parking_fee WHERE is_active`)).rows[0];
      /* A PERMIT TYPE WITH NO FIRST TIER is priced at nothing for a household's
         first permit, whatever its later tiers say, because a tier applies from
         its own number upwards. A council that loaded only its "second permit"
         row would be giving first permits away and would not find out from any
         screen. */
      const noFirst = (await ctx.c.query(
        `SELECT t.name FROM property.parking_type pt
           JOIN property.permit_type t ON t.id = pt.permit_type_id
          WHERE t.is_active
            AND EXISTS (SELECT 1 FROM property.parking_fee f
                         WHERE f.permit_type_id = pt.permit_type_id AND f.is_active
                           AND f.purpose = 'permit')
            AND NOT EXISTS (SELECT 1 FROM property.parking_fee f
                             WHERE f.permit_type_id = pt.permit_type_id AND f.is_active
                               AND f.purpose = 'permit'
                               AND f.from_seq <= 1 AND NOT f.concession)
          ORDER BY t.name LIMIT 5`)).rows.map((x: any) => x.name);
      return {
        checks: [
          {
            key: 'parking_fees', label: 'Parking permit fee tiers',
            state: 'ok',
            count: r.tiers,
            detail: `${r.tiers} price row(s) across ${r.types} permit type(s), ${r.concessions} of them concession prices`
              + `${r.replacements ? ` and ${r.replacements} the charge to print a permit again` : ', and none for printing a permit again'}`
              + '. A permit type with no price row at all is free, which is a decision rather than an omission, and so is a type with no replacement row.',
          },
          {
            key: 'parking_fees_first', label: 'Priced types with no tier for a first permit',
            state: noFirst.length ? 'fail' : 'ok',
            count: noFirst.length,
            detail: noFirst.length
              ? `${noFirst.length === 1 ? 'One permit type has' : `${noFirst.length} permit types have`} fee tiers but none that applies to a household's FIRST permit, so first permits are issued free. A tier applies from its own number upwards, so a file carrying only the "second permit" row prices the second and not the first.`
              : 'Every priced permit type has a tier covering a household\'s first permit.',
            examples: noFirst,
          },
        ],
      };
    },
  };
}

export function parkingLoaders(): LoaderDefinition[] {
  return [parkingAreas(), parkingAreaStreets(), parkingEntitlements(), parkingFees()];
}

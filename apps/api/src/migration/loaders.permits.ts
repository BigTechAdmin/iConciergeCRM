/* =============================================================================
 * loaders.permits.ts — THE PERMITS A COUNCIL ISSUES, and the questions it asks
 * before it issues one.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 *
 * The permits module shipped with no loader at all, which meant "Set Up Your
 * Council" had nothing to say about a module whose entire configuration is a
 * list a council already holds. That list is not short. A metropolitan council
 * issues between forty and ninety kinds of permit: a footpath dining approval, a
 * mobile food vending approval, a skip bin placement, a works zone, a hoarding,
 * an awning over the footpath, a street tree removal, a filming consent, a
 * busking permit, a swimming pool fence certificate, a septic approval to
 * operate, a keeping-of-animals approval, and the twenty more that exist because
 * somebody once asked for one. Each carries a fee, a term, whether it is tied to
 * a property, whether it needs an inspection, the statutory reference it is
 * issued under, and between two and a dozen questions of its own.
 *
 * Keyed by hand that is a fortnight of an officer's time, every minute of it
 * re-typing a table the council already has in its fees and charges schedule and
 * its old system's type list. Worse, it is the configuration a resident meets
 * first: a type keyed with the wrong fee or the wrong term is money charged
 * incorrectly from the first application.
 *
 * ---- WHAT IS HERE -----------------------------------------------------------
 *
 *   7.40  Permit Types        property.permit_type
 *   7.41  Permit Questions    property.permit_type_field
 *
 * This is deliberately the same two-step shape as the service request types and
 * their questions at 7.55 and 7.56, because it is the same problem: a register
 * of types, then the per-type questions that hang off it. An operator who has
 * done one has done the other.
 *
 * ---- WHAT IS REFUSED, AND WHY -----------------------------------------------
 *
 * 1. A FEE CODE THAT IS NOT IN THE FEE CATALOGUE. A permit type may point at an
 *    adopted fee instead of carrying its own amount, which is how a council that
 *    revalues its fees annually wants it: change the fee, every type follows. A
 *    code that does not resolve would silently leave the type charging its own
 *    default instead, which is a different number. Refused by name.
 *
 * 2. A TERM OF ZERO MONTHS. A permit that expires the moment it is issued is
 *    nobody's intention, and the renewal sweep would offer to renew it on the
 *    day. Refused, with the sentence that says to leave the column blank for a
 *    permit that does not expire.
 *
 * 3. A REQUIRED QUESTION THAT IS NOT ASKED IN THE RESIDENT APP. The same refusal
 *    the service request questions carry, for the same reason and with the same
 *    history behind it: a question that is enforced on save and never rendered
 *    makes every resident application of that type fail, with nothing on the
 *    screen to fix. It cost a contract audit to find the first time.
 *
 * 4. A SELECT WITH NO CHOICES, which draws an empty dropdown nobody can answer.
 *
 * And one thing REPORTED rather than refused: a type that is active, asks for a
 * property and has no questions at all. That is a legitimate permit, and it is
 * also what a half-finished extract looks like, so it is counted and named.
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

const moneyOr = (raw: string, dflt: number): number => {
  const s = String(raw ?? '').trim().replace(/[$,\s]/g, '');
  if (!s) return dflt;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : dflt;
};

function codeOrMint(given: string, name: string, what: string): string {
  const g = String(given ?? '').trim();
  if (g) return g;
  const minted = String(name ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
  if (!minted) throw new BadRequestException(`${what} needs a code or a name to make one from.`);
  return minted;
}

/** The fee catalogue, by the council's own fee code. */
const feeIndex = async (q: IndexQuery) => lookupIndex(
  await q(`SELECT id, fee_code AS code, name AS label FROM property.fee WHERE is_active ORDER BY fee_code`),
  'the council\'s own Fees & Charges catalogue');

/** The permit types, by code, for the questions file. */
const typeIndex = async (q: IndexQuery) => lookupIndex(
  await q(`SELECT id, code, name AS label FROM property.permit_type ORDER BY code`),
  'the Permit Types loaded at the previous step');

const FIELD_TYPES = ['text', 'textarea', 'number', 'date', 'select', 'phone', 'checkbox'] as const;
const FIELD_TYPE_INDEX = () => lookupIndex(
  FIELD_TYPES.map((t) => ({ id: t, code: t, label: t })), 'the answer types this product draws');

/* =========================================================================
 *  7.40  THE PERMIT TYPES
 * ====================================================================== */
export function permitTypes(): LoaderDefinition {
  return {
    key: 'permit_types', module: 'permits', label: 'Permit Types', order: 7.40,
    table: 'property.permit_type', keyColumn: 'code',
    naturalKey: {
      field: 'code', label: 'Permit Type Code',
      describe: 'Your own code for the kind of permit. The questions loaded at the next step point at it by code, so it is kept exactly as supplied and re-loading the file updates each type rather than creating a second one.',
    },
    guidance: 'The KINDS of permit the council issues, not the permits themselves. One row per kind. The Fee Code column is the better way to price one: point the type at an adopted fee and the type follows the fee when the council revalues it, instead of carrying a number that somebody has to remember to change. Use Default Fee only for a type with no adopted fee behind it. Term Months is how long an issued permit runs for, left blank for one that does not expire. Needs A Property means the application is about an address and cannot be lodged without one, which is true of most of them and not of a filming consent or a busking permit.',
    fields: [
      { code: 'code', label: 'Permit Type Code', hint: 'Yours. Kept. Blank makes one from the name.' },
      { code: 'name', label: 'Permit Name', required: true, hint: 'As a resident would see it on the apply screen' },
      { code: 'category', label: 'Category', hint: 'How the council groups them: Health, Building, Roads, Events. Blank is General.' },
      { code: 'description', label: 'Description For Residents',
        hint: 'What this permit is for, in a sentence a resident can tell apart from the one above and below it' },
      { code: 'feeCode', label: 'Fee Code', kind: 'lookup',
        hint: 'From the Fees & Charges catalogue. Preferred: the type then follows the adopted fee.',
        accepts: (o) => feeIndex(o.query) },
      { code: 'defaultFee', label: 'Default Fee', kind: 'number',
        hint: 'Only for a type with no adopted fee. Ignored when a Fee Code is given.' },
      { code: 'termMonths', label: 'Term Months', kind: 'number', hint: 'Blank for a permit that does not expire' },
      { code: 'requiresProperty', label: 'Needs A Property', kind: 'boolean', hint: 'Blank is no' },
      { code: 'requiresInspection', label: 'Needs An Inspection', kind: 'boolean', hint: 'Blank is no' },
      { code: 'statutoryReference', label: 'Issued Under',
        hint: 'The Act and section, e.g. Local Government Act 1993 s 68. Printed on the permit.' },
      { code: 'asksLocation', label: 'Asks Where', kind: 'boolean',
        hint: 'Blank is yes. A permit about a place asks where; a dog registration does not.' },
      { code: 'locationLabel', label: 'Wording For "Where"', hint: 'e.g. Where the skip will stand' },
      { code: 'descriptionLabel', label: 'Wording For "What"', hint: 'e.g. What the works involve' },
      { code: 'isActive', label: 'Still Issued', kind: 'boolean',
        hint: 'Blank is yes. Load a discontinued type as No: permits already issued under it stay readable and nobody can apply for a new one.' },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number' },
    ],
    sample: ['SKIP_BIN', 'Skip bin placement', 'Roads',
      'To stand a skip bin on the road or footpath outside a property while work is going on.',
      'PERMIT_DINING', '', '3', 'Y', 'N', 'Local Government Act 1993 s 138', 'Y',
      'Where the skip will stand', 'What the skip is for', 'Y', '10'],

    prepare: async (ctx) => ({ fees: await feeIndex(viaClient(ctx)) }),

    async validate(ctx, row, prep: PrepareResult) {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Permit name is required');
      const code = codeOrMint(ctx.cell(row, 'code'), name, 'A permit type');
      /* THE FEE. Resolved by the council's own fee code, and refused by name
         when it does not resolve: falling back to the type's own default would
         charge a different number without saying so. */
      const feeId = resolveLookup(prep.fees, ctx.cell(row, 'feeCode'), 'Fee Code', { required: false });
      const termMonths = intOrNull(ctx.cell(row, 'termMonths'));
      if (termMonths !== null && termMonths <= 0) {
        throw new BadRequestException(
          `"${name}" has a term of ${termMonths} months, so every permit issued under it would expire the moment it was issued and the renewal sweep would offer to renew it the same day. `
          + 'Leave Term Months blank for a permit that does not expire.');
      }
      return {
        line: row.line,
        naturalKey: code,
        data: {
          code, name,
          category: ctx.cell(row, 'category') || 'General',
          description: ctx.cell(row, 'description') || null,
          feeId,
          /* A type pointing at an adopted fee keeps its own default at zero, so
             there is one price and not two that can disagree. */
          defaultFee: feeId ? 0 : moneyOr(ctx.cell(row, 'defaultFee'), 0),
          termMonths,
          requiresProperty: yesNo(ctx.cell(row, 'requiresProperty'), false),
          requiresInspection: yesNo(ctx.cell(row, 'requiresInspection'), false),
          statutoryReference: ctx.cell(row, 'statutoryReference') || null,
          asksLocation: yesNo(ctx.cell(row, 'asksLocation'), true),
          locationLabel: ctx.cell(row, 'locationLabel') || null,
          descriptionLabel: ctx.cell(row, 'descriptionLabel') || null,
          isActive: yesNo(ctx.cell(row, 'isActive'), true),
          sortOrder: intOr(ctx.cell(row, 'sortOrder'), 100),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT id, code FROM property.permit_type WHERE code = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.code as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.permit_type
                SET name=$2, category=$3, description=$4, fee_id=$5, default_fee=$6, term_months=$7,
                    requires_property=$8, requires_inspection=$9, statutory_reference=$10,
                    asks_location=$11, location_label=$12, description_label=$13,
                    is_active=$14, sort_order=$15, updated_at=now()
              WHERE id=$1`,
            [id, d.name, d.category, d.description, d.feeId, d.defaultFee, d.termMonths,
              d.requiresProperty, d.requiresInspection, d.statutoryReference,
              d.asksLocation, d.locationLabel, d.descriptionLabel, d.isActive, d.sortOrder]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.permit_type
             (code, name, category, description, fee_id, default_fee, term_months,
              requires_property, requires_inspection, statutory_reference,
              asks_location, location_label, description_label, is_active, sort_order)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
           ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id, (xmax=0) AS inserted`,
          [d.code, d.name, d.category, d.description, d.feeId, d.defaultFee, d.termMonths,
            d.requiresProperty, d.requiresInspection, d.statutoryReference,
            d.asksLocation, d.locationLabel, d.descriptionLabel, d.isActive, d.sortOrder]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.permit_type', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS types,
                count(*) FILTER (WHERE fee_id IS NULL AND default_fee = 0)::int AS "free",
                count(*) FILTER (WHERE statutory_reference IS NULL OR btrim(statutory_reference) = '')::int AS "noAct"
           FROM property.permit_type WHERE is_active`)).rows[0];
      const freeNames = (await ctx.c.query(
        `SELECT name FROM property.permit_type
          WHERE is_active AND fee_id IS NULL AND default_fee = 0 ORDER BY name LIMIT 5`)).rows.map((x: any) => x.name);
      return {
        checks: [
          {
            key: 'permit_types_loaded', label: 'Permit types a resident can apply for',
            state: r.types > 0 ? 'ok' : 'fail',
            count: r.types,
            detail: r.types > 0
              ? `${r.types} type(s). Each one may ask questions of its own, at the next step.`
              : 'No permit types are active, so the apply screen is empty on both sides and nothing can be lodged. Load this file, or add them on the Permits & Approvals screen.',
          },
          {
            key: 'permit_types_free', label: 'Types that charge nothing',
            state: r.free ? 'warn' : 'ok',
            count: r.free,
            detail: r.free
              ? `${r.free} active type(s) have neither an adopted fee nor a default amount, so they are free. Some genuinely are. Check these are the ones the council meant: a type that should carry a fee and does not is money not charged from the first application, and nothing else in the product will notice.`
              : 'Every active type is priced, by an adopted fee or its own amount.',
            examples: freeNames,
          },
          {
            key: 'permit_types_statute', label: 'Types with no statutory reference',
            state: r.noAct ? 'warn' : 'ok',
            count: r.noAct,
            detail: r.noAct
              ? `${r.noAct} type(s) do not say what they are issued under. It is printed on the permit, so the permit goes out without it.`
              : 'Every active type names the Act it is issued under.',
          },
        ],
      };
    },
  };
}

/* =========================================================================
 *  7.41  THE QUESTIONS A PERMIT TYPE ASKS
 * ====================================================================== */
export function permitTypeFields(): LoaderDefinition {
  return {
    key: 'permit_type_fields', module: 'permits', label: 'Permit Questions', order: 7.41,
    dependsOn: ['permit_types'],
    naturalKey: {
      field: 'code', label: 'Permit Type and Field Code',
      describe: 'A question is identified by the permit type it belongs to and its own field code together, which is the pair the register already treats as unique. Re-loading the same file updates each question rather than adding it twice.',
    },
    guidance: 'The EXTRA QUESTIONS a permit type asks beyond what it is for and where: the skip size, the species of tree, the number of tables and chairs, the depth of the excavation. The Field Code is what the answer is stored under and it must not change afterwards, or the answers already recorded stop lining up with the question. A question marked Asked In The Resident App is put to a resident as well as to an officer at the counter; one that is not is asked only by staff, and marking such a question required as well is how a council ends up with resident applications that can never be submitted, which is refused here rather than discovered later.',
    fields: [
      { code: 'typeCode', label: 'Permit Type Code', required: true, kind: 'lookup',
        hint: 'Matched against the Permit Types loaded at the previous step',
        accepts: (o) => typeIndex(o.query) },
      { code: 'code', label: 'Field Code', required: true, hint: 'Stable. Lower case, no spaces: skip_size, tree_species' },
      { code: 'label', label: 'Question', required: true },
      { code: 'fieldType', label: 'Answer Type', kind: 'lookup',
        hint: 'text, textarea, number, date, select, phone or checkbox',
        accepts: async () => FIELD_TYPE_INDEX() },
      { code: 'options', label: 'Choices', hint: 'Comma separated, for a select' },
      { code: 'required', label: 'Required', kind: 'boolean' },
      { code: 'showPublic', label: 'Asked In The Resident App', kind: 'boolean', hint: 'Blank is yes' },
      { code: 'helpText', label: 'Help Text' },
      { code: 'sortOrder', label: 'Order', kind: 'number' },
    ],
    sample: ['SKIP_BIN', 'skip_size', 'What size is the skip?', 'select', '2m3, 4m3, 6m3, 9m3', 'Y', 'Y',
      'The size the hire company quoted', '1'],

    prepare: async (ctx) => ({ types: await typeIndex(viaClient(ctx)) }),

    async validate(ctx, row, prep: PrepareResult) {
      const typeId = resolveLookup(prep.types, ctx.cell(row, 'typeCode'), 'Permit Type Code', { required: true })!;
      const rawCode = ctx.cell(row, 'code');
      if (!rawCode) throw new BadRequestException('Field Code is required');
      const code = rawCode.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      if (!code) throw new BadRequestException(`Field Code "${rawCode}" has no letters or numbers in it.`);
      const label = ctx.cell(row, 'label');
      if (!label) throw new BadRequestException('The question itself is required');
      const rawType = String(ctx.cell(row, 'fieldType') || '').trim().toLowerCase();
      const fieldType = rawType ? (FIELD_TYPES as readonly string[]).find((t) => t === rawType) : 'text';
      if (!fieldType) {
        throw new BadRequestException(`"${rawType}" is not an answer type. Use one of: ${FIELD_TYPES.join(', ')}.`);
      }
      const rawOptions = ctx.cell(row, 'options');
      const options = rawOptions
        ? rawOptions.split(',').map((s) => s.trim()).filter(Boolean)
        : [];
      if (fieldType === 'select' && !options.length) {
        throw new BadRequestException(`"${label}" is a select with no choices, so it would draw an empty dropdown nobody can answer. Fill in the Choices column, or change the Answer Type.`);
      }
      const showPublic = yesNo(ctx.cell(row, 'showPublic'), true);
      const required = yesNo(ctx.cell(row, 'required'), false);
      /* THE REFUSAL THIS PRODUCT HAS ALREADY PAID FOR ONCE. A required question
         that is not asked in the resident app is never rendered there and IS
         enforced on save, so every resident application of that type is refused
         with nothing on the screen to fix. */
      if (required && !showPublic) {
        throw new BadRequestException(
          `"${label}" is required but not asked in the resident app, so every resident application for this permit would be refused on save with nothing on screen to fix. `
          + 'Either ask it in the app, or make it optional and have staff fill it in.');
      }
      return {
        line: row.line,
        naturalKey: `${typeId}|${code}`,
        data: {
          typeId, code, label, fieldType, options, required, showPublic,
          helpText: ctx.cell(row, 'helpText') || null,
          sortOrder: intOr(ctx.cell(row, 'sortOrder'), 100),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT id, permit_type_id::text || '|' || code AS k FROM property.permit_type_field
          WHERE permit_type_id::text || '|' || code = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.permit_type_field
                SET label=$2, field_type=$3, options=$4::jsonb, required=$5, show_public=$6,
                    help_text=$7, sort_order=$8, updated_at=now()
              WHERE id=$1`,
            [id, d.label, d.fieldType, JSON.stringify(d.options), d.required, d.showPublic, d.helpText, d.sortOrder]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.permit_type_field
             (permit_type_id, code, label, field_type, options, required, show_public, help_text, sort_order)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)
           ON CONFLICT (permit_type_id, code) DO UPDATE SET label=EXCLUDED.label
           RETURNING id, (xmax=0) AS inserted`,
          [d.typeId, d.code, d.label, d.fieldType, JSON.stringify(d.options), d.required, d.showPublic, d.helpText, d.sortOrder]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.permit_type_field', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS fields FROM property.permit_type_field`)).rows[0];
      /* A TYPE THAT ASKS NOTHING is legitimate and is also what a half-loaded
         questions file looks like, so it is named rather than judged. */
      const bare = (await ctx.c.query(
        `SELECT t.name FROM property.permit_type t
          WHERE t.is_active AND t.requires_property
            AND NOT EXISTS (SELECT 1 FROM property.permit_type_field f WHERE f.permit_type_id = t.id)
          ORDER BY t.name LIMIT 8`)).rows.map((x: any) => x.name);
      return {
        checks: [
          {
            key: 'permit_fields_loaded', label: 'Questions on permit types',
            state: 'ok', count: r.fields,
            detail: `${r.fields} question(s) across the council's permit types.`,
          },
          {
            key: 'permit_types_without_questions', label: 'Types that ask nothing of their own',
            state: bare.length ? 'warn' : 'ok',
            count: bare.length,
            detail: bare.length
              ? `${bare.length} active type(s) about a property ask no questions beyond what it is for and where. Some genuinely need nothing more. Check these are those: it is also what a questions file that loaded only half of itself looks like.`
              : 'Every active property permit type asks at least one question of its own.',
            examples: bare,
          },
        ],
      };
    },
  };
}

export function permitLoaders(): LoaderDefinition[] {
  return [permitTypes(), permitTypeFields()];
}

/* =============================================================================
 * loaders.sr-config.ts — the service request CONFIGURATION a council brings
 * across, as six wizard steps that run before their history.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 *
 * "Set up your council" had twenty-six datasets and ran to thirty-two steps, and
 * two of those steps were about service requests: the HISTORY at step 28 and the
 * NOTES at step 30. Neither loaded the catalogue those requests hang off, and
 * the history loader's own guidance said so out loud:
 *
 *     Set up your request types, statuses and departments in Service Requests
 *     first. The mapping screen lists every value it will accept and names back
 *     anything it does not know, rather than guessing.
 *
 * So the wizard routed a council out of itself, into the staff screens, to key
 * the catalogue by hand, and only then could step 28 run. Nothing in the step
 * rail said so, because there was no step for it to be "not loaded yet" against,
 * which is exactly why the screen read as complete when it was not.
 *
 * The demonstration data ships thirty request types. A council coming off
 * iConciergeCRM typically has between one and three hundred, each with a
 * category, a response time, a target duration, a department, an action group
 * and its own intake questions. That is days of keying, with no way to load the
 * extract they already have, on the one dataset where a typo decides what a
 * resident is allowed to report and how long the council has to fix it.
 *
 * ---- WHAT IS HERE, AND IN WHICH ORDER ---------------------------------------
 *
 *   7.51  Service Request Departments   property.sr_org_unit
 *   7.52  Service Request Categories    property.sr_category
 *   7.53  Service Request Statuses      property.sr_status
 *   7.54  Service Request Action Groups property.sr_action_group
 *   7.55  Service Request Types         property.sr_request_type
 *   7.56  Service Request Questions     property.sr_type_field
 *
 * Then 7.57, the history, and 7.58, the notes. Those two were at 8.1 and 8.2,
 * which put them in the middle of the four DISPOSAL AUTHORITY steps (8.05 to
 * 8.2) and under the recordkeeping heading, so the rail read "Disposal
 * Authority Classes, Service Request History, Disposal Class Mapping, Service
 * Request Notes". Moving them here gathers the whole family under one heading
 * and leaves the eights to recordkeeping, where they belong.
 *
 * The history now declares the types and the statuses as dependencies, so the
 * wizard greys it out and names the step that is missing rather than letting an
 * operator run it and meet five thousand unmatched type names.
 *
 * ---- AND WHAT IS DELIBERATELY NOT HERE --------------------------------------
 *
 * `sr_vendor` (the contractor a type is referred to) and `sr_workflow` (the
 * stage machine a type runs through) have no loader, on purpose. Both are
 * genuinely low-volume — a council has a handful of each, not hundreds — and
 * neither blocks loading the history, because a request carries its own status
 * and its own department. A workflow in particular is a sequence with
 * conditions, which is a thing to build on the screen that draws it rather than
 * to describe in a flat CSV. They stay staff-screen configuration and this file
 * says so rather than leaving somebody to wonder which step they missed.
 *
 * ---- THE THREE THINGS THAT GO WRONG, AND ARE REFUSED BY NAME ----------------
 *
 * 1. A STATUS SET WITH NOTHING FINAL IN IT. `is_final` is what finalises a
 *    request, stops its SLA clock and moves it off every open queue. A council
 *    whose extract maps every status to "open" loads perfectly and then cannot
 *    close a single request, and nothing says why. Gated, like the position
 *    loader's reporting-line cycle.
 *
 * 2. A LOCATION MODE THAT IS NOT ONE OF OURS. This product has already been
 *    bitten by it: eight councillor request types were seeded `location_mode =
 *    'address'`, which is not one of the three recognised values, so the form
 *    drew NO location field at all on exactly the types that need one.
 *    Migration 0186 exists to repair that. The loader refuses the value rather
 *    than storing it.
 *
 * 3. A TYPE NOBODY CAN SEE. `is_public` defaults to FALSE, which is the right
 *    default for a migration (a council decides what residents may lodge), and
 *    is the opposite of what somebody loading two hundred types expects. The
 *    guidance says so in the first sentence, and the loader reports how many
 *    came in private so it is a number on the screen rather than a discovery.
 * ===========================================================================*/
import { sanitizeRichHtml } from '../common/html-sanitize';
import { toIsoDate } from './csv';
import { BadRequestException } from '@nestjs/common';
import type {
  ApplyOutcome, IndexQuery, LoaderCheck, LoaderContext, LoaderDefinition, MappedRow, PrepareResult,
} from './loader.types';
import { lookupIndex, resolveLookup, viaClient } from './loaders';

/* The four Kanban lanes, and the three location modes. Written here as the one
   copy, because the whole point of the second refusal above is that a value not
   on one of these lists must never reach a column. */
const STAGES = ['received', 'investigation', 'actioned', 'finalised'] as const;
const LOCATION_MODES = ['required', 'optional', 'none'] as const;
const FIELD_TYPES = ['text', 'textarea', 'number', 'date', 'select', 'phone', 'checkbox'] as const;

/* A fixed list of values as a lookup index, so the value-mapping screen OFFERS
   the four stages, the three location modes and the seven answer types as a
   dropdown rather than leaving an operator to guess and be refused on load.
   `cutovertest.js` holds the rule that every value a lookup field offers is one
   it accepts; a lookup field with no `accepts` offers nothing, and it caught
   these four the first time they were written. */
const fixedIndex = (values: readonly string[], source: string) =>
  lookupIndex(values.map((v) => ({ id: v, code: v, label: v })), source);

const STAGE_INDEX = () => fixedIndex(STAGES, 'the four stages of the staff board');
const LOCATION_INDEX = () => fixedIndex(LOCATION_MODES, 'the three ways a type can ask for a location');
const FIELD_TYPE_INDEX = () => fixedIndex(FIELD_TYPES, 'the answer types a question can have');
const DEPT_KIND_INDEX = () => fixedIndex(['division', 'department', 'section'] as const, 'the three levels of a department');

/** A code a council supplied, kept as they wrote it bar whitespace, or minted
 *  from the name when the column is blank. A code is what every other file in
 *  this family points at, so it has to be stable and it has to be theirs. */
function codeOrMint(given: string, name: string, what: string): string {
  const supplied = String(given ?? '').trim();
  if (supplied) return supplied.slice(0, 60);
  const minted = String(name ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!minted) throw new BadRequestException(`${what} needs a code, or a name with at least one letter or number in it to make one from.`);
  return minted.slice(0, 60);
}

/** Minutes from a number of DAYS, which is the unit a council's extract and a
 *  council's service standard are both written in. The column is minutes
 *  because the clock is; nobody should have to multiply by 1,440 in Excel. */
function minutesFromDays(raw: string, label: string): number | null {
  const v = String(raw ?? '').trim();
  if (!v) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new BadRequestException(`${label} "${v}" is not a number of days.`);
  if (n > 3650) throw new BadRequestException(`${label} is ${n} days, which is over ten years. Check the column is days rather than minutes or hours.`);
  return Math.round(n * 24 * 60);
}

function minutesFromHours(raw: string, label: string): number | null {
  const v = String(raw ?? '').trim();
  if (!v) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new BadRequestException(`${label} "${v}" is not a number of hours.`);
  if (n > 87600) throw new BadRequestException(`${label} is ${n} hours, which is over ten years. Check the column is hours rather than minutes.`);
  return Math.round(n * 60);
}

const yesNo = (raw: string, dflt = false): boolean => {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return dflt;
  return ['y', 'yes', 'true', '1', 't'].includes(v);
};

const oneOf = <T extends string>(allowed: readonly T[], raw: string, label: string, dflt: T): T => {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return dflt;
  const hit = allowed.find((a) => a === v);
  if (!hit) {
    throw new BadRequestException(
      `${label} "${String(raw).trim()}" is not one of ours. We accept ${allowed.join(', ')}. `
      + `Either correct the file or map it onto one of those on the value-mapping screen.`);
  }
  return hit;
};

const intOr = (raw: string, dflt: number): number => {
  const n = Number(String(raw ?? '').trim());
  return Number.isFinite(n) ? Math.round(n) : dflt;
};

/* -------------------------------------------------------------------------
 * The reference indexes, built the way every other loader builds them: ONE
 * function serving both the mapping screen (`accepts`, on the pool) and the
 * load itself (`prepare`, on the transaction's client), so the screen cannot
 * tell an operator a value is unmatched and then load it perfectly.
 * ---------------------------------------------------------------------- */
/** Build 39: formatted text from a file, cleaned as the request type form cleans it. */
function richCell(v: string): string | null { const h = v ? sanitizeRichHtml(v.includes('<') ? v : v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')) : ''; return h.trim() ? h : null; }
function badDate(label: string, v: string): never { throw new BadRequestException(`${label}: "${v}" is not a date`); }

export const SR_REF = {
  departments: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.sr_org_unit WHERE is_active ORDER BY code`),
    'the Service Request Departments list'),
  /* Build 48: the Org Structure (People & Payroll) is the structure Service
     Requests use. Its units are matched by code or name. */
  structureUnits: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.org_unit WHERE is_active AND structure_id = property.workflow_structure('service_requests') ORDER BY code`),
    'the Org Structure (People & Payroll, Organisation Units)'),
  /* Staff who can be a Responsible Officer: a sign-in, matched by sign-in name or email. */
  staff: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, username AS code, email AS label, display_name AS alias FROM platform.app_user WHERE is_active AND NOT is_service_account ORDER BY username`),
    'the staff sign-ins'),
  categories: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.sr_category WHERE is_active ORDER BY code`),
    'the Service Request Categories list'),
  actionGroups: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.sr_action_group WHERE is_active AND domain = 'requests' ORDER BY code`),
    'the Service Request Action Groups list'),
  types: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.sr_request_type WHERE kind='service' ORDER BY code`),
    'the Service Request Types list'),
  /* The other organisations that own things in this council's area. Includes
     the switched-off ones deliberately: a council loading its mappings will
     name an authority it has not yet switched on, and refusing that row with
     "not in the register" when it plainly is would be the wrong refusal. The
     mapping loader checks is_active itself and says the useful thing instead. */
  /* Build 39: the rest of what the request type form links to. */
  workflows: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT DISTINCT ON (coalesce(family_code, code)) id, coalesce(family_code, code) AS code, name AS label FROM property.sr_workflow WHERE is_active ORDER BY coalesce(family_code, code), (state = 'published') DESC, version DESC NULLS LAST`),
    'the Service Request Workflows list'),
  vendors: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.sr_vendor WHERE is_active ORDER BY code`),
    'the Third Party Vendors list'),
  orgUnitsOf: (kind: string) => async (q: IndexQuery) => lookupIndex(
    /* A section or a team may be any unit below a division (the type editor offers the
       same), so a council whose structure has departments but no unit named a team can
       still name one. */
    await q(`SELECT id, code, name AS label FROM property.sr_org_unit WHERE is_active AND ${kind === 'division' ? `kind = 'division'` : `kind <> 'division'`} ORDER BY kind = '${kind}' DESC, code`),
    `the Service Request ${kind === 'division' ? 'Divisions' : kind === 'section' ? 'Sections' : 'Teams'} list`),
  feeStructures: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.fee_structure WHERE is_active ORDER BY code`),
    'the Fee Structures list (Fees and Charges)'),
  authorities: async (q: IndexQuery) => lookupIndex(
    await q(`SELECT id, code, name AS label FROM property.external_authority ORDER BY code`),
    'the Other Authorities register'),
};

/* =========================================================================
 *  7.51  DEPARTMENTS
 * ====================================================================== */
export function srDepartments(): LoaderDefinition {
  return {
    key: 'sr_departments', module: 'requests', label: 'Service Request Departments', order: 7.51,
    table: 'property.sr_org_unit', keyColumn: 'code',
    naturalKey: {
      field: 'code', label: 'Department Code',
      describe: 'Your own code for the department. Action groups, request types and every historic request point at it, so it is kept exactly as supplied. Re-loading the file updates each department rather than creating a second one.',
    },
    guidance: 'Build 48: Service Requests no longer use this list. Their Directorate, Department, Section and Team come from the Org Structure in People & Payroll (the Organisation Units and positions at step 11), through each request type\'s Responsible Officer. This sheet is kept so an older file still loads; nothing on the Service Requests screens reads it. These were the departments SERVICE REQUESTS routed to, which is not the same list as the Organisation Units loaded at step 11: that one is the structure approvals and positions hang off. Councils often keep them the same and they are two registers, so load this file even if the names look familiar. A division or section names its parent by code; parents may appear anywhere in the file.',
    fields: [
      { code: 'code', label: 'Department Code', hint: 'Yours. Kept. Blank makes one from the name.' },
      { code: 'name', label: 'Department Name', required: true },
      { code: 'kind', label: 'Kind', kind: 'lookup', hint: 'division, department or section. Defaults to department.',
        accepts: async () => DEPT_KIND_INDEX() },
      { code: 'parentCode', label: 'Parent Department Code', aliases: ['parent', 'division'], hint: 'The unit above this one. Leave blank for a top-level one.' },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number' },
      { code: 'isActive', label: 'Active', kind: 'boolean', hint: 'Blank is active' },
    ],
    sample: ['BR-WORKS', 'Works & Operations', 'department', 'DIR-INFRA', '10', 'Y'],

    async validate(ctx, row) {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Department name is required');
      const code = codeOrMint(ctx.cell(row, 'code'), name, 'A department');
      return {
        line: row.line, naturalKey: code.toLowerCase(),
        data: {
          code, name,
          kind: oneOf(['division', 'department', 'section'] as const, ctx.cell(row, 'kind'), 'Kind', 'department'),
          parentCode: ctx.cell(row, 'parentCode') || null,
          sortOrder: intOr(ctx.cell(row, 'sortOrder'), 100),
          isActive: yesNo(ctx.cell(row, 'isActive'), true),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT id, lower(code) AS k FROM property.sr_org_unit WHERE lower(code) = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      /* The parent is resolved in a SECOND pass, after every row in the chunk
         exists, because a file routinely lists a section above the division it
         belongs to and refusing that would make the operator sort their export
         by hand. The same reasoning as the positions loader's reporting lines. */
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.sr_org_unit SET name=$2, kind=$3, sort_order=$4, is_active=$5, updated_at=now() WHERE id=$1`,
            [id, d.name, d.kind, d.sortOrder, d.isActive]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.sr_org_unit (code, name, kind, sort_order, is_active) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id, (xmax=0) AS inserted`,
          [d.code, d.name, d.kind, d.sortOrder, d.isActive]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.sr_org_unit', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id });
      }
      for (const r of rows) {
        if (!r.data.parentCode) continue;
        const parent = (await ctx.c.query(`SELECT id FROM property.sr_org_unit WHERE lower(code)=lower($1)`, [r.data.parentCode])).rows[0];
        if (!parent) {
          const at = out.find((o) => o.line === r.line);
          if (at) at.note = `Loaded, but the parent "${r.data.parentCode}" is not in the register or in this file, so it is top-level for now`;
          continue;
        }
        await ctx.c.query(`UPDATE property.sr_org_unit SET parent_id=$2 WHERE lower(code)=lower($1) AND id<>$2`, [r.data.code, parent.id]);
      }
      return out;
    },
  };
}

/* =========================================================================
 *  7.52  CATEGORIES
 * ====================================================================== */
export function srCategories(): LoaderDefinition {
  return {
    key: 'sr_categories', module: 'requests', label: 'Service Request Categories', order: 7.52,
    table: 'property.sr_category', keyColumn: 'code',
    naturalKey: {
      field: 'code', label: 'Category Code',
      describe: 'Your own code for the category. Request types point at it by code, so it is kept exactly as supplied and re-loading the file updates each category rather than creating a second one.',
    },
    guidance: 'A CATEGORY is the heading a request type sits under, and it is what a resident chooses first in the app. Keep the names in a resident\'s words rather than the council\'s: "Roads and Footpaths" rather than "Infrastructure Services Division".',
    fields: [
      { code: 'code', label: 'Category Code', hint: 'Yours. Kept. Blank makes one from the name.' },
      { code: 'name', label: 'Category Name', required: true },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number', hint: 'The order a resident sees them in' },
      { code: 'isActive', label: 'Active', kind: 'boolean', hint: 'Blank is active' },
    ],
    sample: ['ROADS', 'Roads and Footpaths', '10', 'Y'],

    async validate(ctx, row) {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Category name is required');
      const code = codeOrMint(ctx.cell(row, 'code'), name, 'A category');
      return {
        line: row.line, naturalKey: code.toLowerCase(),
        data: { code, name, sortOrder: intOr(ctx.cell(row, 'sortOrder'), 100), isActive: yesNo(ctx.cell(row, 'isActive'), true) },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT id, lower(code) AS k FROM property.sr_category WHERE lower(code) = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(`UPDATE property.sr_category SET name=$2, sort_order=$3, is_active=$4, updated_at=now() WHERE id=$1`,
            [id, d.name, d.sortOrder, d.isActive]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.sr_category (code, name, sort_order, is_active) VALUES ($1,$2,$3,$4)
           ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id, (xmax=0) AS inserted`,
          [d.code, d.name, d.sortOrder, d.isActive]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.sr_category', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id });
      }
      return out;
    },
  };
}

/* =========================================================================
 *  7.53  STATUSES, and the gate that stops a register nobody can close
 * ====================================================================== */
export function srStatuses(): LoaderDefinition {
  return {
    key: 'sr_statuses', module: 'requests', label: 'Service Request Statuses', order: 7.53,
    table: 'property.sr_status', keyColumn: 'code',
    naturalKey: {
      field: 'code', label: 'Status Code',
      describe: 'Your own code for the status. Every historic request names one, so it is kept exactly as supplied and re-loading the file updates each status rather than creating a second one.',
    },
    guidance: 'Every status belongs to one of four STAGES, which are the columns of the staff board: received, investigation, actioned, finalised. The stage is what a council sees on the board; the status is what it is called. Mark the statuses that CLOSE a request as Final — that is what stops the clock and takes the request off the open queues, and a set with nothing final in it is refused rather than loaded.',
    fields: [
      { code: 'code', label: 'Status Code', hint: 'Yours. Kept. Blank makes one from the name.' },
      { code: 'name', label: 'Status Name', required: true },
      { code: 'stage', label: 'Stage', kind: 'lookup', hint: 'received, investigation, actioned or finalised. Defaults to received.',
        accepts: async () => STAGE_INDEX() },
      { code: 'isOpen', label: 'Counts as Open', kind: 'boolean', hint: 'Blank is open' },
      { code: 'isFinal', label: 'Final', kind: 'boolean', hint: 'Y for the statuses that close a request' },
      { code: 'color', label: 'Colour', hint: 'A hex colour for the pill, e.g. #107856' },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number' },
      { code: 'isActive', label: 'Active', kind: 'boolean', hint: 'Blank is active' },
    ],
    sample: ['CLOSED', 'Closed', 'finalised', 'N', 'Y', '#107856', '90', 'Y'],

    /* THE REFUSAL. A status set with nothing final in it loads perfectly and
       then cannot close a single request: the SLA clock never stops, every
       request stays on every open queue for ever, and nothing anywhere says
       why. It is checked against the file AND the statuses already in the
       register, because a council loading a second tranche should not be
       refused for a final status they loaded last week. */
    gate: async (ctx: LoaderContext, rows: MappedRow[]) => {
      const already = Number((await ctx.c.query(
        `SELECT count(*)::int AS n FROM property.sr_status WHERE is_final AND is_active`)).rows[0].n);
      if (already > 0) return;
      const anyFinal = rows.some((r) => yesNo(String(r.cells.isFinal ?? '')));
      if (!anyFinal) {
        throw new BadRequestException(
          'Not one status in this file is marked Final, and there is none in the register either. '
          + 'A request is finalised by its status: that is what stops the service clock and takes it off the open queues. '
          + 'Loaded as it stands, no request this council ever receives could be closed. '
          + 'Mark the statuses that close a request (Closed, Completed, Resolved, Rejected) with Y in the Final column.');
      }
    },

    async validate(ctx, row) {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Status name is required');
      const code = codeOrMint(ctx.cell(row, 'code'), name, 'A status');
      const isFinal = yesNo(ctx.cell(row, 'isFinal'), false);
      return {
        line: row.line, naturalKey: code.toLowerCase(),
        data: {
          code, name,
          stage: oneOf(STAGES, ctx.cell(row, 'stage'), 'Stage', 'received'),
          /* A final status that still counts as open is a contradiction the
             board cannot draw, so the file's Open column is overruled by the
             Final one rather than both being stored. */
          isOpen: isFinal ? false : yesNo(ctx.cell(row, 'isOpen'), true),
          isFinal,
          color: ctx.cell(row, 'color') || null,
          sortOrder: intOr(ctx.cell(row, 'sortOrder'), 100),
          isActive: yesNo(ctx.cell(row, 'isActive'), true),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT id, lower(code) AS k FROM property.sr_status WHERE lower(code) = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.sr_status SET name=$2, stage=$3, is_open=$4, is_final=$5, color=$6, sort_order=$7, is_active=$8, updated_at=now() WHERE id=$1`,
            [id, d.name, d.stage, d.isOpen, d.isFinal, d.color, d.sortOrder, d.isActive]);
          out.push({ line: r.line, action: 'update', id, note: d.isFinal ? 'Finalises a request' : undefined });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.sr_status (code, name, stage, is_open, is_final, color, sort_order, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id, (xmax=0) AS inserted`,
          [d.code, d.name, d.stage, d.isOpen, d.isFinal, d.color, d.sortOrder, d.isActive]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.sr_status', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id, note: d.isFinal ? 'Finalises a request' : undefined });
      }
      return out;
    },
  };
}

/* =========================================================================
 *  7.54  ACTION GROUPS
 * ====================================================================== */
export function srActionGroups(): LoaderDefinition {
  return {
    key: 'sr_action_groups', module: 'requests', label: 'Service Request Action Groups', order: 7.54,
    table: 'property.sr_action_group', keyColumn: 'code',
    dependsOn: ['sr_departments'],
    naturalKey: {
      field: 'code', label: 'Action Group Code',
      describe: 'Your own code for the group. Request types point at it by code, so it is kept exactly as supplied and re-loading the file updates each group rather than creating a second one.',
    },
    guidance: 'An ACTION GROUP is the team a request type lands on, and the email address the council is reached at for it. A request type names a group; the group names a department. Load the departments first, or a group that names one will come in without it and say so on its row.',
    fields: [
      { code: 'code', label: 'Action Group Code', hint: 'Yours. Kept. Blank makes one from the name.' },
      { code: 'name', label: 'Action Group Name', required: true },
      { code: 'email', label: 'Group Email', hint: 'Where the council is reached about these requests' },
      { code: 'structureUnitCode', label: 'Org Structure Unit Code', kind: 'lookup', aliases: ['structureUnit', 'orgStructureUnit', 'unit'],
        hint: 'The unit of the Org Structure (People & Payroll) the team belongs to. Its people become the team\'s members.',
        accepts: (o) => SR_REF.structureUnits(o.query) },
      { code: 'departmentCode', label: 'Department Code (older files)', kind: 'lookup', aliases: ['orgUnit', 'department'],
        hint: 'The old Service Request Departments list. Kept so an older file loads; Service Requests do not read it.',
        accepts: (o) => SR_REF.departments(o.query) },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number' },
      { code: 'isActive', label: 'Active', kind: 'boolean', hint: 'Blank is active' },
    ],
    sample: ['AG-ROADS', 'Roads Maintenance Crew', 'roads@council.nsw.gov.au', 'WORKS', '', '10', 'Y'],

    prepare: async (ctx) => ({ departments: await SR_REF.departments(viaClient(ctx)), structureUnits: await SR_REF.structureUnits(viaClient(ctx)) }),

    async validate(ctx, row, prep: PrepareResult) {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Action group name is required');
      const code = codeOrMint(ctx.cell(row, 'code'), name, 'An action group');
      return {
        line: row.line, naturalKey: code.toLowerCase(),
        data: {
          code, name,
          email: ctx.cell(row, 'email') || null,
          orgUnitId: resolveLookup(prep.departments, ctx.cell(row, 'departmentCode'), 'Department Code'),
          structureUnitId: resolveLookup(prep.structureUnits, ctx.cell(row, 'structureUnitCode'), 'Org Structure Unit Code'),
          sortOrder: intOr(ctx.cell(row, 'sortOrder'), 100),
          isActive: yesNo(ctx.cell(row, 'isActive'), true),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT id, lower(code) AS k FROM property.sr_action_group WHERE lower(code) = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.sr_action_group SET name=$2, email=$3, org_unit_id=COALESCE($4, org_unit_id), sort_order=$5, is_active=$6, updated_at=now() WHERE id=$1`,
            [id, d.name, d.email, d.orgUnitId, d.sortOrder, d.isActive]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.sr_action_group (code, name, email, org_unit_id, sort_order, is_active) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id, (xmax=0) AS inserted`,
          [d.code, d.name, d.email, d.orgUnitId, d.sortOrder, d.isActive]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.sr_action_group', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id,
          note: d.structureUnitId || d.orgUnitId ? undefined : 'No Org Structure unit named, so the team has no unit for now' });
      }
      /* Build 48: the Org Structure unit, and the team's members from it. */
      for (const o of out) {
        const d = rows.find((x) => x.line === o.line)?.data;
        if (o.id && d?.structureUnitId) await ctx.c.query(`UPDATE property.sr_action_group SET structure_unit_id=$2 WHERE id=$1`, [o.id, d.structureUnitId]);
      }
      return out;
    },
  };
}

/* =========================================================================
 *  7.55  REQUEST TYPES — the one this family exists for
 * ====================================================================== */
export function srTypes(): LoaderDefinition {
  return {
    key: 'sr_types', module: 'requests', label: 'Service Request Types', order: 7.55,
    table: 'property.sr_request_type', keyColumn: 'code',
    dependsOn: ['sr_categories', 'sr_departments', 'sr_action_groups'],
    naturalKey: {
      field: 'code', label: 'Request Type Code',
      describe: 'Your own code for the request type. Every historic request names one, and so does every intake question, so it is kept exactly as supplied. Re-loading the file updates each type rather than creating a second one, which is what makes a corrected file safe to load again.',
    },
    guidance: 'EVERY TYPE COMES IN PRIVATE unless the Public column says otherwise, so a resident sees none of them until the council decides which it will accept online. That is deliberate and it is the opposite of what loading two hundred types looks like it should do, so the count of public types is reported at the end. Durations are in DAYS and response times in HOURS, which is how a service standard is written; the register keeps minutes and does the arithmetic. A type is lodgeable with a location only if the Location column says required or optional.',
    fields: [
      { code: 'code', label: 'Request Type Code', hint: 'Yours. Kept. Blank makes one from the name.' },
      { code: 'name', label: 'Request Type Name', required: true },
      { code: 'categoryCode', label: 'Category Code', kind: 'lookup', aliases: ['category'],
        hint: 'Matched against the Service Request Categories', accepts: (o) => SR_REF.categories(o.query) },
      { code: 'publicDescription', label: 'Description shown to residents', aliases: ['description', 'publicDescr'] },
      { code: 'synonyms', label: 'Search Synonyms', hint: 'Comma separated. What a resident might call it: "pothole, road hole, broken road"' },
      { code: 'slaDays', label: 'Target Duration (business days)', kind: 'number', aliases: ['sla', 'targetDays', 'businessDays'],
        hint: 'The service standard: how long the council has. Days, not minutes.' },
      { code: 'responseHours', label: 'Response Time (hours)', kind: 'number', aliases: ['response', 'acknowledgeHours'],
        hint: 'How long until somebody acknowledges it. Hours, not minutes.' },
      { code: 'departmentCode', label: 'Department Code', kind: 'lookup', aliases: ['orgUnit', 'department'],
        accepts: (o) => SR_REF.departments(o.query) },
      { code: 'actionGroupCode', label: 'Action Group Code', kind: 'lookup', aliases: ['actionGroup', 'team'],
        accepts: (o) => SR_REF.actionGroups(o.query) },
      { code: 'responsibleOfficer', label: 'Responsible Officer', kind: 'lookup', aliases: ['responsibleOfficerEmail', 'officer'],
        hint: 'A sign-in name or email. Their position in the Org Structure gives the type its Directorate, Department, Section and Team.',
        accepts: (o) => SR_REF.staff(o.query) },
      { code: 'responsibleEmail', label: 'Responsible Email' },
      { code: 'actioningOfficerEmail', label: 'Actioning Officer Email' },
      { code: 'isPublic', label: 'Public (residents may lodge it)', kind: 'boolean', hint: 'Blank is PRIVATE. Y puts it in the resident app.' },
      { code: 'locationMode', label: 'Location', kind: 'lookup', hint: 'required, optional or none. Defaults to optional.',
        accepts: async () => LOCATION_INDEX() },
      { code: 'feeAmount', label: 'Fee', kind: 'money' },
      { code: 'duplicateWindowDays', label: 'Duplicate Window (days)', kind: 'number',
        hint: 'How far back to look for an existing report of the same thing at the same place' },
      { code: 'isPossibleHazard', label: 'Possible Hazard', kind: 'boolean' },
      { code: 'isPossibleClaim', label: 'Possible Claim', kind: 'boolean' },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number' },
      { code: 'isActive', label: 'Active', kind: 'boolean', hint: 'Blank is active' },
      /* Build 39 (Changes for Claude version 9): every field of the Create Request Type form. */
      { code: 'workflowCode', label: 'Workflow Code', kind: 'lookup', aliases: ['workflow'], hint: 'Blank uses the default workflow', accepts: (o) => SR_REF.workflows(o.query) },
      { code: 'vendorCode', label: 'Third Party Vendor Code', kind: 'lookup', aliases: ['vendor'], accepts: (o) => SR_REF.vendors(o.query) },
      { code: 'divisionCode', label: 'Division Code', kind: 'lookup', aliases: ['division'], accepts: (o) => SR_REF.orgUnitsOf('division')(o.query) },
      { code: 'sectionCode', label: 'Section Code', kind: 'lookup', aliases: ['section'], accepts: (o) => SR_REF.orgUnitsOf('section')(o.query) },
      { code: 'teamCode', label: 'Team Code', kind: 'lookup', aliases: ['teamUnit'], accepts: (o) => SR_REF.orgUnitsOf('team')(o.query) },
      { code: 'feeStructureCode', label: 'Fee Structure Code', kind: 'lookup', aliases: ['feeStructure'], hint: 'Prices the request through the Fees module instead of the flat fee', accepts: (o) => SR_REF.feeStructures(o.query) },
      { code: 'slaEditable', label: 'Officers may adjust the SLA', kind: 'boolean', hint: 'Blank is Y' },
      { code: 'expiryDate', label: 'Expiry Date', kind: 'date' },
      { code: 'availableFrom', label: 'Available From', kind: 'date' },
      { code: 'icon', label: 'Icon' },
      { code: 'overview', label: 'Service Request Overview', hint: 'Formatted text (HTML) is kept; plain text is fine' },
      { code: 'informationRequired', label: 'Information Required', hint: 'Formatted text (HTML) is kept; plain text is fine' },
      { code: 'actionByCouncil', label: 'Action By Council', hint: 'Formatted text (HTML) is kept; plain text is fine' },
      { code: 'immediateAction', label: 'Immediate Action Instructions', hint: 'Formatted text (HTML) is kept; plain text is fine' },
      { code: 'customerInstructions', label: 'Instructions for customers after submission', hint: 'Formatted text (HTML) is kept; plain text is fine' },
      { code: 'showAsReferral', label: 'Show as a referral to another authority', kind: 'boolean' },
    ],
    sample: ['POTHOLE', 'Pothole', 'ROADS', 'Report a pothole on a council road or footpath.', 'pothole, road hole, broken road',
      '10', '24', '', 'AG-ROADS', 'works.manager@council.nsw.gov.au', 'roads@council.nsw.gov.au', '', 'Y', 'required', '', '14', 'Y', 'Y', '10', 'Y',
      '', '', '', '', '', '', 'Y', '', '', 'road', '<p>Council repairs potholes on council roads.</p>', '<ol><li>Where is it?</li><li>How big is it?</li></ol>', '<p>Council will inspect and make it safe.</p>', '<p>If it is a danger to traffic, phone now.</p>', '<p>A works officer will inspect within 5 business days.</p>', 'N'],

    prepare: async (ctx) => ({
      categories: await SR_REF.categories(viaClient(ctx)),
      departments: await SR_REF.departments(viaClient(ctx)),
      actionGroups: await SR_REF.actionGroups(viaClient(ctx)),
      workflows: await SR_REF.workflows(viaClient(ctx)),
      vendors: await SR_REF.vendors(viaClient(ctx)),
      divisions: await SR_REF.orgUnitsOf('division')(viaClient(ctx)),
      sections: await SR_REF.orgUnitsOf('section')(viaClient(ctx)),
      teams: await SR_REF.orgUnitsOf('team')(viaClient(ctx)),
      feeStructures: await SR_REF.feeStructures(viaClient(ctx)),
      staff: await SR_REF.staff(viaClient(ctx)),
    }),

    async validate(ctx, row, prep: PrepareResult) {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Request type name is required');
      const code = codeOrMint(ctx.cell(row, 'code'), name, 'A request type');
      const isPublic = yesNo(ctx.cell(row, 'isPublic'), false);
      const locationMode = oneOf(LOCATION_MODES, ctx.cell(row, 'locationMode'), 'Location', 'optional');
      /* A PUBLIC TYPE WITH NO DESCRIPTION is a tile in the resident app with
         nothing under it. Not fatal, because a council can write them later on
         the screen, but said on the row so it is a number rather than a
         discovery after go-live. */
      const publicDescription = ctx.cell(row, 'publicDescription') || null;
      return {
        line: row.line, naturalKey: code.toLowerCase(),
        data: {
          code, name, isPublic, locationMode, publicDescription,
          categoryId: resolveLookup(prep.categories, ctx.cell(row, 'categoryCode'), 'Category Code'),
          orgUnitId: resolveLookup(prep.departments, ctx.cell(row, 'departmentCode'), 'Department Code'),
          actionGroupId: resolveLookup(prep.actionGroups, ctx.cell(row, 'actionGroupCode'), 'Action Group Code'),
          synonyms: ctx.cell(row, 'synonyms') || null,
          slaMinutes: minutesFromDays(ctx.cell(row, 'slaDays'), 'Target Duration'),
          responseMinutes: minutesFromHours(ctx.cell(row, 'responseHours'), 'Response Time'),
          responsibleEmail: ctx.cell(row, 'responsibleEmail') || null,
          actioningOfficerEmail: ctx.cell(row, 'actioningOfficerEmail') || null,
          feeAmount: ctx.cell(row, 'feeAmount') ? Number(ctx.cell(row, 'feeAmount')) : null,
          duplicateWindowDays: ctx.cell(row, 'duplicateWindowDays') ? intOr(ctx.cell(row, 'duplicateWindowDays'), 0) : null,
          isPossibleHazard: yesNo(ctx.cell(row, 'isPossibleHazard'), false),
          isPossibleClaim: yesNo(ctx.cell(row, 'isPossibleClaim'), false),
          sortOrder: intOr(ctx.cell(row, 'sortOrder'), 100),
          isActive: yesNo(ctx.cell(row, 'isActive'), true),
          noDescription: isPublic && !publicDescription,
          more: {
            workflow_id: resolveLookup(prep.workflows, ctx.cell(row, 'workflowCode'), 'Workflow Code'),
            vendor_id: resolveLookup(prep.vendors, ctx.cell(row, 'vendorCode'), 'Third Party Vendor Code'),
            division_id: resolveLookup(prep.divisions, ctx.cell(row, 'divisionCode'), 'Division Code'),
            section_id: resolveLookup(prep.sections, ctx.cell(row, 'sectionCode'), 'Section Code'),
            team_id: resolveLookup(prep.teams, ctx.cell(row, 'teamCode'), 'Team Code'),
            fee_structure_id: resolveLookup(prep.feeStructures, ctx.cell(row, 'feeStructureCode'), 'Fee Structure Code'),
            responsible_officer_user_id: resolveLookup(prep.staff, ctx.cell(row, 'responsibleOfficer'), 'Responsible Officer'),
            sla_editable: ctx.cell(row, 'slaEditable') ? yesNo(ctx.cell(row, 'slaEditable'), true) : null,
            expiry_date: ctx.cell(row, 'expiryDate') ? (toIsoDate(ctx.cell(row, 'expiryDate'), (ctx.options as any)?.dateFormat) || badDate('Expiry Date', ctx.cell(row, 'expiryDate'))) : null,
            available_from: ctx.cell(row, 'availableFrom') ? (toIsoDate(ctx.cell(row, 'availableFrom'), (ctx.options as any)?.dateFormat) || badDate('Available From', ctx.cell(row, 'availableFrom'))) : null,
            icon: ctx.cell(row, 'icon') || null,
            overview: richCell(ctx.cell(row, 'overview')),
            information_required: richCell(ctx.cell(row, 'informationRequired')),
            action_by_council: richCell(ctx.cell(row, 'actionByCouncil')),
            immediate_action: richCell(ctx.cell(row, 'immediateAction')),
            customer_instructions: richCell(ctx.cell(row, 'customerInstructions')),
            show_as_referral: ctx.cell(row, 'showAsReferral') ? yesNo(ctx.cell(row, 'showAsReferral'), false) : null,
          },
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT id, lower(code) AS k FROM property.sr_request_type WHERE lower(code) = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const note = d.noDescription
          ? 'Loaded as public with no description, so the resident app will show the name and nothing else'
          : undefined;
        const id = existing.get(r.naturalKey!);
        const cols: any[] = [d.name, d.categoryId, d.publicDescription, d.synonyms, d.slaMinutes, d.responseMinutes,
          d.orgUnitId, d.actionGroupId, d.responsibleEmail, d.actioningOfficerEmail, d.feeAmount,
          d.duplicateWindowDays, d.isPossibleHazard, d.isPossibleClaim, d.isPublic, d.locationMode,
          d.sortOrder, d.isActive];
        if (id) {
          /* COALESCE on the three lookups and the two emails, deliberately. A
             council loading a corrected file of names and durations should not
             silently clear the department somebody assigned on the screen last
             week by leaving the column out. The flags and the durations are
             assigned outright, because those ARE what the file is correcting. */
          await ctx.c.query(
            `UPDATE property.sr_request_type SET
               name=$2, category_id=COALESCE($3, category_id), public_description=COALESCE($4, public_description),
               synonyms=COALESCE($5, synonyms), sla_minutes=COALESCE($6, sla_minutes), response_minutes=COALESCE($7, response_minutes),
               org_unit_id=COALESCE($8, org_unit_id), action_group_id=COALESCE($9, action_group_id),
               responsible_email=COALESCE($10, responsible_email), actioning_officer_email=COALESCE($11, actioning_officer_email),
               fee_amount=COALESCE($12, fee_amount), duplicate_window_days=COALESCE($13, duplicate_window_days),
               is_possible_hazard=$14, is_possible_claim=$15, is_public=$16, location_mode=$17,
               sort_order=$18, is_active=$19, updated_at=now()
             WHERE id=$1`, [id, ...cols]);
          out.push({ line: r.line, action: 'update', id, note });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.sr_request_type
             (code, name, category_id, public_description, synonyms, sla_minutes, response_minutes,
              org_unit_id, action_group_id, responsible_email, actioning_officer_email, fee_amount,
              duplicate_window_days, is_possible_hazard, is_possible_claim, is_public, location_mode,
              sort_order, is_active, kind)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'service')
           ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id, (xmax=0) AS inserted`,
          [d.code, ...cols]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.sr_request_type', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id, note });
      }
      /* Build 39: the rest of the form's fields. A blank cell keeps what is there. */
      for (const o of out) {
        const more = rows.find((x) => x.line === o.line)?.data?.more || {};
        const cols = Object.keys(more).filter((k) => more[k] !== null && more[k] !== undefined);
        if (o.id && cols.length) await ctx.c.query(`UPDATE property.sr_request_type SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [o.id, ...cols.map((c) => more[c])]);
      }
      /* Build 48: each type's Org Structure unit follows its Responsible Officer. */
      await ctx.c.query(`SELECT property.sr_refresh_structure_units()`);
      return out;
    },

    /* The number an operator needs after the load and would otherwise go
       looking for: how many of these a resident can actually see. */
    report: async (ctx: LoaderContext) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE is_public AND is_active)::int AS pub,
                count(*) FILTER (WHERE is_public AND is_active AND (public_description IS NULL OR public_description=''))::int AS bare
           FROM property.sr_request_type WHERE kind='service'`)).rows[0];
      const out: LoaderCheck[] = [{
        key: 'sr_types_public',
        label: 'Request types a resident can lodge',
        state: (r.pub > 0 ? 'ok' : 'warn') as 'ok' | 'warn',
        detail: r.pub > 0
          ? `${r.pub} of ${r.total} request types are public, so a resident sees ${r.pub} in the app.`
          : `None of the ${r.total} request types are public, so the resident app offers nothing to lodge. Types load private unless the Public column says Y; set it on the ones the council will accept online, here or on the Service Requests screen.`,
        count: r.pub,
      }];
      if (r.bare > 0) {
        out.push({
          key: 'sr_types_bare',
          label: 'Public types with no description',
          state: 'warn',
          detail: `${r.bare} public request type${r.bare === 1 ? '' : 's'} have no description, so the resident app shows the name and nothing else.`,
          count: r.bare,
        });
      }
      return { checks: out };
    },
  };
}

/* =========================================================================
 *  7.56  THE QUESTIONS A TYPE ASKS
 * ====================================================================== */
export function srTypeFields(): LoaderDefinition {
  return {
    key: 'sr_type_fields', module: 'requests', label: 'Service Request Questions', order: 7.56,
    dependsOn: ['sr_types'],
    naturalKey: {
      field: 'fieldKey', label: 'Request Type and Field Key',
      describe: 'A question is identified by the request type it belongs to and its own field key together, which is the pair the register already treats as unique. Re-loading the same file updates each question rather than adding it twice.',
    },
    guidance: 'These are the EXTRA QUESTIONS a type asks beyond the description and the location: the bin size, the tree species, the vehicle registration. The Field Key is what the answer is stored under and it must not change afterwards, or the answers already recorded stop lining up with the question. A question marked Public is asked in the resident app as well as at the counter; one that is not is asked only by staff, and marking it required as well is how a council ends up with resident submissions that can never be saved.',
    fields: [
      { code: 'typeCode', label: 'Request Type Code', required: true, kind: 'lookup',
        hint: 'Matched against the Service Request Types loaded at the previous step',
        accepts: (o) => SR_REF.types(o.query) },
      { code: 'fieldKey', label: 'Field Key', required: true, hint: 'Stable. Lower case, no spaces: bin_size, tree_species' },
      { code: 'label', label: 'Question', required: true },
      { code: 'fieldType', label: 'Answer Type', kind: 'lookup', hint: 'text, textarea, number, date, select, phone or checkbox',
        accepts: async () => FIELD_TYPE_INDEX() },
      { code: 'options', label: 'Choices', hint: 'Comma separated, for a select' },
      { code: 'isRequired', label: 'Required', kind: 'boolean' },
      { code: 'showPublic', label: 'Asked in the resident app', kind: 'boolean', hint: 'Blank is yes' },
      { code: 'helpText', label: 'Help Text' },
      { code: 'seq', label: 'Order', kind: 'number' },
    ],
    sample: ['BINREPL', 'bin_size', 'Which bin size do you need?', 'select', '140L, 240L, 360L', 'Y', 'Y', 'The size printed on the lid', '1'],

    prepare: async (ctx) => ({ types: await SR_REF.types(viaClient(ctx)) }),

    async validate(ctx, row, prep: PrepareResult) {
      const typeId = resolveLookup(prep.types, ctx.cell(row, 'typeCode'), 'Request Type Code', { required: true })!;
      const rawKey = ctx.cell(row, 'fieldKey');
      if (!rawKey) throw new BadRequestException('Field Key is required');
      const fieldKey = rawKey.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      if (!fieldKey) throw new BadRequestException(`Field Key "${rawKey}" has no letters or numbers in it.`);
      const label = ctx.cell(row, 'label');
      if (!label) throw new BadRequestException('The question itself is required');
      const fieldType = oneOf(FIELD_TYPES, ctx.cell(row, 'fieldType'), 'Answer Type', 'text');
      const options = ctx.cell(row, 'options') || null;
      /* A select with no choices renders an empty dropdown that can never be
         answered, and if it is also required the form can never be submitted.
         Refused rather than loaded, because this one is unanswerable rather
         than merely untidy. */
      if (fieldType === 'select' && !options) {
        throw new BadRequestException(`"${label}" is a select with no choices, so it would draw an empty dropdown nobody can answer. Fill in the Choices column, or change the Answer Type.`);
      }
      const showPublic = yesNo(ctx.cell(row, 'showPublic'), true);
      const isRequired = yesNo(ctx.cell(row, 'isRequired'), false);
      /* THE ONE THIS PRODUCT HAS ALREADY BEEN BITTEN BY. A required field that
         is not shown publicly is never rendered in the resident app and IS
         enforced on save, so every resident submission of that type fails and
         there is nothing on the screen to fix. It happened on a venue once and
         took a contract audit to find. Refused here. */
      if (isRequired && !showPublic) {
        throw new BadRequestException(
          `"${label}" is required but not asked in the resident app, so every resident submission of this type would be refused on save with nothing on screen to fix. `
          + 'Either ask it publicly, or make it optional and have staff fill it in.');
      }
      return {
        line: row.line,
        naturalKey: `${typeId}|${fieldKey}`,
        data: { typeId, fieldKey, label, fieldType, options, isRequired, showPublic,
          helpText: ctx.cell(row, 'helpText') || null, seq: intOr(ctx.cell(row, 'seq'), 1) },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT id, type_id::text || '|' || field_key AS k FROM property.sr_type_field
          WHERE type_id::text || '|' || field_key = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.sr_type_field SET label=$2, field_type=$3, options=$4, is_required=$5, show_public=$6, help_text=$7, seq=$8, updated_at=now() WHERE id=$1`,
            [id, d.label, d.fieldType, d.options, d.isRequired, d.showPublic, d.helpText, d.seq]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.sr_type_field (type_id, field_key, label, field_type, options, is_required, show_public, help_text, seq)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (type_id, field_key) DO UPDATE SET label=EXCLUDED.label RETURNING id, (xmax=0) AS inserted`,
          [d.typeId, d.fieldKey, d.label, d.fieldType, d.options, d.isRequired, d.showPublic, d.helpText, d.seq]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.sr_type_field', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id });
      }
      return out;
    },
  };
}

/* =========================================================================
 *  7.57  OTHER AUTHORITIES — the register of organisations that are not us
 *
 * ---- WHY A COUNCIL WOULD LOAD THIS RATHER THAN TAKE THE SEEDED ONE --------
 * The product seeds the fifteen NSW organisations with their published fault
 * lines, so most councils will never open this step. Three that will:
 *
 *   • a council whose own register already exists in a spreadsheet behind the
 *     counter, which is where this knowledge lives today;
 *   • a council outside NSW, for whom every seeded row is the wrong state;
 *   • a council that deals with organisations the seed does not know — a
 *     neighbouring council, a county council, a private water utility, each
 *     supermarket chain's own trolley line.
 *
 * ---- THE ONE REFUSAL, AND WHY IT IS WORTH A WHOLE STEP --------------------
 * A row with no phone, no after-hours number, no website, no reporting page and
 * no email is refused. The entire purpose of this register is handing a resident
 * a ROUTE to somebody else: a row that names an organisation and no way to
 * reach it tells them whose problem it is and leaves them exactly where they
 * were, which is the complaint this feature exists to answer.
 * ====================================================================== */
export function srAuthorities(): LoaderDefinition {
  return {
    key: 'sr_authorities', module: 'requests', label: 'Other Authorities', order: 7.57,
    table: 'property.external_authority', keyColumn: 'code',
    naturalKey: {
      field: 'code', label: 'Authority Code',
      describe: 'Your own code for the organisation. The request-type mappings loaded at the next step point at it by code, so it is kept exactly as supplied and re-loading the file updates each authority rather than creating a second one.',
    },
    guidance: 'The organisations that own things inside the council\'s area but are NOT the council: the water utility, the electricity distributor, the State roads authority, the telecommunications carriers. The product already ships the fifteen a NSW council deals with, so load this only to add your own or to replace them for another state. A row needs at least ONE way to reach the organisation — a phone number, a website, a reporting page or an email — because a resident sent to an authority with no contact details has been told whose problem it is and not how to report it. ACTIVE means "this one serves our area": the seeded register covers a whole state, and a council is in exactly one electricity distribution area, so expect to switch some off.',
    fields: [
      { code: 'code', label: 'Authority Code', hint: 'Yours. Kept. Blank makes one from the name.' },
      { code: 'name', label: 'Authority Name', required: true, hint: 'As a resident would recognise it' },
      { code: 'responsibility', label: 'What They Look After',
        hint: 'Shown to residents. "Water mains, sewer mains and water meters" tells somebody they have come to the right place; "water authority" does not.' },
      { code: 'phone', label: 'Phone' },
      { code: 'afterHoursPhone', label: 'After-Hours Phone', aliases: ['emergencyPhone', 'faultsPhone'],
        hint: 'The line answered at two in the morning. The resident app shows this one first, because an app that prints a business-hours number during an emergency has failed at the only moment it was needed.' },
      { code: 'website', label: 'Website' },
      { code: 'reportUrl', label: 'Their Reporting Page', aliases: ['reportingUrl', 'faultUrl'],
        hint: 'Their own "report a problem" page, where they have one' },
      { code: 'email', label: 'Email For Officers', hint: 'NOT shown to residents. The mailbox an officer refers through.' },
      { code: 'notes', label: 'Notes For Officers', hint: 'Internal. Never shown to a resident.' },
      { code: 'isActive', label: 'Serves Our Area', kind: 'boolean', hint: 'Blank is yes' },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number' },
    ],
    sample: ['HUNTERWATER', 'Hunter Water', 'Water mains, sewer mains and water meters across the lower Hunter.',
      '1300 657 657', '1300 657 000', 'https://www.hunterwater.com.au', '', 'faults@hunterwater.com.au',
      'Serves Newcastle, Lake Macquarie, Maitland, Cessnock, Port Stephens and Dungog.', 'Y', '11'],

    async validate(ctx, row) {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Authority name is required');
      const code = codeOrMint(ctx.cell(row, 'code'), name, 'An authority');
      const phone = ctx.cell(row, 'phone') || null;
      const afterHours = ctx.cell(row, 'afterHoursPhone') || null;
      const website = ctx.cell(row, 'website') || null;
      const reportUrl = ctx.cell(row, 'reportUrl') || null;
      const email = ctx.cell(row, 'email') || null;
      /* The refusal the whole step is for. Per row rather than as a `gate`,
         because one unreachable organisation in a file of twenty should be
         reported on its own line and the other nineteen should load. */
      if (!phone && !afterHours && !website && !reportUrl && !email) {
        throw new BadRequestException(
          `There is no way to reach ${name} on this row. Give at least a phone number, a website, a reporting page or an email address — a resident sent to an authority with none of those has been told whose problem it is and not how to report it.`);
      }
      return {
        line: row.line, naturalKey: code.toLowerCase(),
        data: {
          code, name,
          responsibility: ctx.cell(row, 'responsibility') || null,
          phone, afterHours, website, reportUrl, email,
          notes: ctx.cell(row, 'notes') || null,
          isActive: yesNo(ctx.cell(row, 'isActive'), true),
          sortOrder: intOr(ctx.cell(row, 'sortOrder'), 100),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT id, lower(code) AS k FROM property.external_authority WHERE lower(code) = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.external_authority
                SET name=$2, responsibility=$3, phone=$4, after_hours_phone=$5, website=$6, report_url=$7,
                    email=$8, notes=$9, is_active=$10, seq=$11
              WHERE id=$1`,
            [id, d.name, d.responsibility, d.phone, d.afterHours, d.website, d.reportUrl, d.email, d.notes, d.isActive, d.sortOrder]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.external_authority
             (code, name, responsibility, phone, after_hours_phone, website, report_url, email, notes, is_active, seq)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id, (xmax=0) AS inserted`,
          [d.code, d.name, d.responsibility, d.phone, d.afterHours, d.website, d.reportUrl, d.email, d.notes, d.isActive, d.sortOrder]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.external_authority', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({
          line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id,
          note: d.afterHours ? undefined : 'No after-hours number, so a resident reporting something urgent out of hours gets the business-hours line',
        });
      }
      return out;
    },

    /* WHAT A COUNCIL HAS ACTUALLY SAID, counted once over the whole file.
     * The number that matters is not how many loaded but how many are switched
     * ON, because a register where everything is active is a council that has
     * not yet answered "does this one serve us" — and two of the three
     * electricity distributors are always the wrong answer. */
    report: async (ctx) => {
      const r = await ctx.c.query(
        `SELECT count(*)::int AS total, count(*) FILTER (WHERE is_active)::int AS active,
                count(*) FILTER (WHERE after_hours_phone IS NULL)::int AS no_after_hours
           FROM property.external_authority`);
      const t = r.rows[0];
      const noAfter = (await ctx.c.query(
        `SELECT name FROM property.external_authority WHERE after_hours_phone IS NULL AND is_active ORDER BY name LIMIT 5`))
        .rows.map((x: any) => x.name);
      return {
        checks: [
          {
            key: 'authorities_active', label: 'Which of them serve this council',
            state: 'ok',
            count: t.active,
            detail: `${t.total} authorities in the register, ${t.active} marked as serving this council. Nothing here is shown to a resident until one of the council's own request types is pointed at an authority, which is the next step.`,
          },
          {
            /* A WARNING AND NOT A FAILURE, because a council may genuinely deal
               with an organisation that has no after-hours line — and because
               refusing the load over it would stop the register arriving at all.
               It is still said out loud, because an app that prints a
               business-hours number at two in the morning has failed at the only
               moment it was needed. */
            key: 'authorities_after_hours', label: 'After-hours numbers',
            state: noAfter.length ? 'warn' : 'ok',
            count: t.no_after_hours,
            detail: noAfter.length
              ? `${noAfter.length === 1 ? 'One active authority has' : `${noAfter.length} active authorities have`} no after-hours number, so a resident reporting something urgent out of hours gets the business-hours line. Check these against the current bills: a wrong number on a burst main at two in the morning is the worst thing this register can do.`
              : 'Every active authority has an after-hours number.',
            examples: noAfter,
          },
        ],
      };
    },
  };
}

/* =========================================================================
 *  7.58  WHO RESIDENTS ARE SENT TO — the council's own types, mapped
 *
 * This is the step that makes the feature work with NO BOUNDARY DATA AT ALL.
 * The council has already classified "Water main leak" as something it does not
 * take; this file says who does. One row per type-and-authority pair, so a type
 * with three possible authorities is three rows, each with the condition that
 * tells them apart.
 *
 * ---- THE CONDITION IS A SENTENCE, NOT A RULE ------------------------------
 * A streetlight is the council's on a local road and Transport for NSW's on a
 * State road. Deciding that from a typed description would need the road
 * hierarchy, the resident's exact position and a correct answer at every edge,
 * and it would confidently send somebody to the wrong organisation about a live
 * hazard. So the council writes "if the light is on a State road or a motorway"
 * and the resident reads it and picks — which is what the customer service
 * officer does on the phone today, and is honest about what this cannot tell.
 * ====================================================================== */
export function srTypeReferrals(): LoaderDefinition {
  return {
    key: 'sr_type_referrals', module: 'requests', label: 'Who Residents Are Sent To', order: 7.58,
    table: 'property.sr_type_referral', keyColumn: 'id',
    dependsOn: ['sr_types', 'sr_authorities'],
    naturalKey: {
      field: 'typeCode', label: 'Request Type Code + Authority Code',
      describe: 'One row per request type and authority. Re-loading the file updates the condition on each pair rather than adding a second copy.',
    },
    guidance: 'Which of the council\'s OWN request types belong to another organisation. The type must be one the council does not take online, because a type cannot be both: a resident would meet two entries for the same thing, one opening a form and one saying the council does not take it. SHOW IN APP puts the type into the resident list even though it cannot be lodged, so a resident looking for "water main leak" finds it and is told who looks after it — opt that in one type at a time, because the non-public half of a catalogue also holds the council\'s confidential complaint types and publishing the whole list would enumerate them. Leaving it off still helps: the AI intake names the authority whenever a resident describes one.',
    fields: [
      { code: 'typeCode', label: 'Request Type Code', required: true, kind: 'lookup', aliases: ['requestType', 'type'],
        hint: 'Matched against the Service Request Types loaded earlier',
        accepts: (o) => SR_REF.types(o.query) },
      { code: 'authorityCode', label: 'Authority Code', required: true, kind: 'lookup', aliases: ['authority'],
        hint: 'Matched against the Other Authorities loaded at the previous step',
        accepts: (o) => SR_REF.authorities(o.query) },
      { code: 'appliesWhen', label: 'When This One Applies',
        hint: 'Shown to the resident so THEY can tell which it is: "if the light is on a State road or a motorway". Blank means this authority always looks after this type.' },
      { code: 'showInApp', label: 'Show In Resident App', kind: 'boolean',
        hint: 'Blank is no. Puts the type in the resident list as a referral rather than a form.' },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number' },
    ],
    sample: ['POWER_LINE', 'ESSENTIAL', 'if the street is anywhere in regional or rural New South Wales', 'Y', '3'],

    prepare: async (ctx) => ({
      types: await SR_REF.types(viaClient(ctx)),
      authorities: await SR_REF.authorities(viaClient(ctx)),
    }),

    async validate(ctx, row, prep: PrepareResult) {
      const typeCode = ctx.cell(row, 'typeCode');
      const authCode = ctx.cell(row, 'authorityCode');
      const typeId = resolveLookup(prep.types, typeCode, 'Request Type Code');
      const authorityId = resolveLookup(prep.authorities, authCode, 'Authority Code');
      if (!typeId) throw new BadRequestException('Request Type Code is required and must name a loaded request type');
      if (!authorityId) throw new BadRequestException('Authority Code is required and must name an authority in the register');

      /* BOTH REFUSALS ARE ABOUT A CONFIGURATION THAT WOULD LOOK FINE AND DO
         NOTHING, which is the failure mode this product keeps a document about.

         A SWITCHED-OFF authority accepted here would mean a council mapping
         Sydney Water to a type outside greater Sydney, seeing the row load, and
         nothing ever appearing in the app.

         A PUBLIC type is the opposite problem: it would load, and the resident
         would get two entries for the same thing. */
      const t = (await ctx.c.query(
        `SELECT name, is_public FROM property.sr_request_type WHERE id=$1`, [typeId])).rows[0];
      if (t?.is_public === true) {
        throw new BadRequestException(
          `${t.name} is a type residents can lodge through the app, so it cannot also be referred elsewhere. If the council no longer takes it, mark it not public on the Service Request Types file first.`);
      }
      const a = (await ctx.c.query(
        `SELECT name, is_active FROM property.external_authority WHERE id=$1`, [authorityId])).rows[0];
      if (a?.is_active === false) {
        throw new BadRequestException(
          `${a.name} is marked as not serving this council's area, so nothing would ever be shown to a resident. Switch it on in the Other Authorities file if it does serve you.`);
      }

      return {
        line: row.line,
        naturalKey: `${String(typeCode).toLowerCase()}|${String(authCode).toLowerCase()}`,
        data: {
          typeId, authorityId,
          appliesWhen: ctx.cell(row, 'appliesWhen') || null,
          showInApp: yesNo(ctx.cell(row, 'showInApp'), false),
          sortOrder: intOr(ctx.cell(row, 'sortOrder'), 1),
        },
      };
    },

    findExisting: async (ctx, _keys) => {
      const r = await ctx.c.query(
        `SELECT r.id, lower(t.code) || '|' || lower(a.code) AS k
           FROM property.sr_type_referral r
           JOIN property.sr_request_type t ON t.id = r.type_id
           JOIN property.external_authority a ON a.id = r.authority_id`);
      return new Map(r.rows.map((x: any) => [x.k, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.sr_type_referral SET applies_when=$2, seq=$3 WHERE id=$1`,
            [id, d.appliesWhen, d.sortOrder]);
        } else {
          const ins = await ctx.c.query(
            `INSERT INTO property.sr_type_referral (type_id, authority_id, applies_when, seq)
             VALUES ($1,$2,$3,$4)
             ON CONFLICT (type_id, authority_id) DO UPDATE SET applies_when=EXCLUDED.applies_when
             RETURNING id, (xmax=0) AS inserted`,
            [d.typeId, d.authorityId, d.appliesWhen, d.sortOrder]);
          if (ins.rows[0].inserted) ctx.record('property.sr_type_referral', ins.rows[0].id, 'insert');
          existing.set(r.naturalKey!, ins.rows[0].id);
          out.push({ line: r.line, action: ins.rows[0].inserted ? 'insert' : 'update', id: ins.rows[0].id });
          /* The show flag is written AFTER the mapping exists, every time, for
             the same reason the screen saves in that order: the rule is that a
             type cannot be shown to residents with no authority to name, and
             writing the flag first would fail on the very first row of every
             council's file. */
          if (d.showInApp) {
            await ctx.c.query(`UPDATE property.sr_request_type SET show_as_referral=true WHERE id=$1`, [d.typeId]);
          }
          continue;
        }
        if (d.showInApp) {
          await ctx.c.query(`UPDATE property.sr_request_type SET show_as_referral=true WHERE id=$1`, [d.typeId]);
        }
        out.push({ line: r.line, action: 'update', id });
      }
      return out;
    },

    /* THE NUMBER THAT MATTERS, said once. "Fourteen mappings loaded" tells a
     * council nothing; "three of your types now answer a resident who looks for
     * them" is the thing they wanted. And a type mapped but not shown is NOT an
     * error — it is the normal case — so it is reported as a fact rather than a
     * warning, with what the difference means. */
    report: async (ctx) => {
      const r = await ctx.c.query(
        `SELECT count(*)::int AS pairs,
                count(DISTINCT type_id)::int AS types,
                (SELECT count(*)::int FROM property.sr_request_type WHERE show_as_referral AND is_active) AS shown
           FROM property.sr_type_referral`);
      const t = r.rows[0];
      /* The one thing a council could get wrong here and not find out: a type
         opted into the resident list whose every authority is switched off. A
         resident taps it and is told nothing, which is the complaint this whole
         feature answers, arriving by the back door. */
      const silenced = (await ctx.c.query(
        `SELECT t.name FROM property.sr_request_type t
          WHERE t.show_as_referral AND t.is_active
            AND NOT EXISTS (SELECT 1 FROM property.sr_type_referral r
                             JOIN property.external_authority a ON a.id = r.authority_id AND a.is_active
                            WHERE r.type_id = t.id)
          ORDER BY t.name LIMIT 5`)).rows.map((x: any) => x.name);
      return {
        checks: [
          {
            key: 'referrals_mapped', label: 'Types that now answer a resident',
            state: 'ok',
            count: t.shown,
            detail: `${t.pairs} mapping(s) across ${t.types} request type(s). ${t.shown} of them are shown in the resident app, so somebody who scrolls the list finds the type and is told who looks after it. The rest are not in the list, but the AI intake still names their authority when a resident describes one: the mapping is the knowledge and the show flag is only presentation.`,
          },
          {
            key: 'referrals_silenced', label: 'Shown to residents with nobody to name',
            state: silenced.length ? 'fail' : 'ok',
            count: silenced.length,
            detail: silenced.length
              ? `${silenced.length === 1 ? 'One request type is' : `${silenced.length} request types are`} shown in the resident app as something another authority looks after, but every authority behind them is switched off — so a resident who taps one is told nothing. Either switch the right authority on, point the type at a different one, or take it out of the list.`
              : 'Every type shown to residents has at least one authority that serves this council.',
            examples: silenced,
          },
        ],
      };
    },
  };
}

export function serviceRequestConfigLoaders(): LoaderDefinition[] {
  return [srDepartments(), srCategories(), srStatuses(), srActionGroups(), srTypes(), srTypeFields(),
    srAuthorities(), srTypeReferrals()];
}

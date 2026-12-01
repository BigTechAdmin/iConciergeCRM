/* =============================================================================
 * THE WORKS, THE PLANT AND THE STORE, AT CUTOVER.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 *
 * Job costing, plant and stores were built on 18 October and the wizard could
 * not load a row of any of them. A council with four hundred jobs, a hundred
 * and twenty machines and eleven thousand stock items was invited to key them.
 *
 * ---- WHAT IS HERE -----------------------------------------------------------
 *
 *   5.50  job_codes         property.job_code
 *   5.52  job_types         property.job_type
 *   5.55  jobs              property.job                  needs types, codes
 *   5.60  plant_groups      property.plant_group
 *   5.62  plant             property.plant                needs groups
 *   5.65  plant_rates       property.plant_rate           needs plant
 *   5.67  plant_meters      property.plant_meter_reading  needs plant
 *   5.70  stock_locations   property.stock_location
 *   5.72  stock_items       property.stock_item           needs locations
 *   5.75  stock_onhand      property.stock_movement       needs items, locations
 *
 * ---- THE ONE THAT IS DIFFERENT FROM EVERY OTHER LOAD IN THE WIZARD ---------
 *
 * OPENING STOCK ARRIVES AS A MOVEMENT, NOT AS A QUANTITY.
 *
 * Stock on hand in this product is a LEDGER: `stock_item_location.on_hand` and
 * `value_on_hand` are a cache of `stock_movement`, documented as one in
 * migration 0303 and reconciled three ways on the Valuation screen. A loader
 * that wrote the quantity straight onto the cache would produce a store whose
 * figures are right on the day of go-live and unexplainable for ever after: the
 * cache would not rebuild from the movements, the Valuation screen would report
 * a drift equal to the entire opening stock, and nobody would be able to tell
 * that from a real fault.
 *
 * So the opening stock loads as an `opening` movement per item per location,
 * priced at the cost the council supplied, and the cache follows from it the
 * same way it follows from a receipt. The three-way reconciliation is then true
 * on day one, which is the only day it is ever easy to check.
 *
 * ---- AND THE THREE REFUSALS WORTH KNOWING ABOUT -----------------------------
 *
 * A MACHINE WITH NO CHARGE-OUT RATE cannot be recovered onto a job, so every
 * hour it works is a cost the council carries and cannot allocate. The rate is
 * its own file because it is dated: a rate that changed in July is two rows,
 * and one editable field would lose last year's recovery.
 *
 * A JOB THAT POINTS AT ITS OWN PARENT, or at a parent further down a chain that
 * comes back to it, is refused before anything is written. A cycle in the job
 * tree makes every roll-up in the module recurse for ever.
 *
 * AN OPENING QUANTITY WITH NO COST is refused rather than taken as zero. Forty
 * tonnes of road base worth nothing drags the average cost of everything
 * already on the shelf down with it, and `num(undefined)` is 0, which is why
 * this is a presence check and not a range check.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  ApplyOutcome, LoaderContext, LoaderDefinition, MappedRow, PrepareResult,
} from './loader.types';
import { LoadRefusedError } from './loader.types';
import { dateCell, moneyCell, numberCell } from './loaders';
import { boolCell, codeOrMint, fixedIndex, oneOf, optionalRef, resolveRef } from './loaders.shared';

/* =============================================================================
 * THE VOCABULARIES, COPIED FROM THE REGISTERS THEY ARE WRITTEN INTO.
 *
 * Every one matches a CHECK constraint on the table it writes to, exactly. A
 * loader whose vocabulary is a NEAR miss does not reject a row: the value
 * passes `oneOf`, reaches the INSERT, and the constraint fails the whole CHUNK.
 * A thousand good rows are lost to one column whose wording nobody checked, and
 * the operator is shown a constraint name.
 *
 * The register owns the vocabulary; a loader copies it. If one of these and its
 * CHECK constraint ever disagree again, db/onboardingmodulestest.js loads a real
 * file through every one of them and finds it.
 * ===========================================================================*/
const CODE_KINDS = ['activity', 'element'] as const;
const JOB_STATES = ['planning', 'open', 'on_hold', 'complete', 'cancelled'] as const;
/* THE JOB TREE IS THREE DEEP AND THE REGISTER ENFORCES IT: a `job` is a root
   and has no parent, a `work_order` and an `activity` are parts of something
   and must have one. See the long note on the jobs loader's finalize. */
const JOB_LEVELS = ['job', 'work_order', 'activity'] as const;
const CHARGING = ['hours', 'kilometres'] as const;
const PLANT_STATES = ['commissioning', 'active', 'workshop', 'decommissioned', 'disposed'] as const;
const PLANT_METER_SOURCES = ['manual', 'service', 'fuel', 'timesheet', 'import'] as const;
const LOCATION_KINDS = ['store', 'tank', 'mobile'] as const;
const VALUATIONS = ['rolling', 'last', 'fixed'] as const;

export function worksLoaders(): LoaderDefinition[] {
  return [
    jobCodes(), jobTypes(), jobs(),
    plantGroups(), plantRegister(), plantRates(), plantMeters(),
    stockLocations(), stockItems(), stockOnHand(),
  ];
}

/* ---- 5.50  The activity and element codes -------------------------------- */
function jobCodes(): LoaderDefinition {
  return {
    key: 'job_codes', module: 'jobs', label: 'Job Activity and Element Codes', order: 5.5,
    table: 'property.job_code',
    naturalKey: {
      field: 'code', label: 'Code',
      describe: 'Your own activity or element code, kept. Jobs, plant groups and stock categories all point at these, so a code that changes between files splits one cost line into two.',
    },
    guidance: 'The two code sets a council costs work against: the ACTIVITY (what is being done: resealing, mowing, patching) and the ELEMENT (what it costs: labour, plant, materials, contract).\n\n'
      + 'They share one file because most councils keep one list, and the Kind column says which a code is. A code used BOTH ways is two rows, one of each kind, because the two lists are reported on separately and a code that claimed to be both would appear twice in one total.\n\n'
      + 'These are what every job report groups by, so load them before the jobs.',
    fields: [
      { code: 'code', label: 'Code', required: true },
      { code: 'name', label: 'Name', required: true },
      { code: 'kind', label: 'Kind', kind: 'lookup', hint: 'activity or element',
        accepts: async () => fixedIndex(CODE_KINDS, 'the two code sets a job is costed against') },
      { code: 'unit', label: 'Unit', hint: 'What it is measured in: m2, tonne, hour' },
      { code: 'description', label: 'Description' },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number' },
    ],
    sample: ['RESEAL', 'Road resealing', 'activity', 'm2', '', '10'],

    validate: async (ctx: LoaderContext, row: MappedRow) => {
      const code = ctx.cell(row, 'code');
      if (!code) throw new BadRequestException('Code is required');
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Name is required');
      return {
        line: row.line, naturalKey: code.trim().toLowerCase(),
        data: {
          code: code.trim(), name,
          kind: oneOf(ctx.cell(row, 'kind'), CODE_KINDS, 'Kind', 'activity'),
          unit: ctx.cell(row, 'unit') || null,
          description: ctx.cell(row, 'description') || null,
          sortOrder: numberCell(ctx, row, 'sortOrder', 'Sort Order'),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, j.id FROM unnest($1::text[]) AS u(key)
           JOIN property.job_code j ON lower(j.code) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.job_code SET name=$2, kind=$3, unit=COALESCE($4, unit),
                    description=COALESCE($5, description), sort_order=COALESCE($6, sort_order),
                    is_active=true, updated_at=now() WHERE id=$1`,
            [id, d.name, d.kind, d.unit, d.description, d.sortOrder]);
          ctx.record('property.job_code', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.job_code (id, code, name, kind, unit, description, sort_order, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::int,100),true)`,
          [newId, d.code, d.name, d.kind, d.unit, d.description, d.sortOrder]);
        ctx.record('property.job_code', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 5.52  The kinds of job ---------------------------------------------- */
function jobTypes(): LoaderDefinition {
  return {
    key: 'job_types', module: 'jobs', label: 'Job Types', order: 5.52,
    table: 'property.job_type',
    naturalKey: {
      field: 'code', label: 'Job Type Code',
      describe: 'Your own code for the kind of job. It carries the default account, the cost centre and the margin, so every job of that kind starts in the right place.',
    },
    guidance: 'The kinds of job a council runs: capital works, maintenance, private works, an agency claim under a roads contract.\n\n'
      + 'A type carries the DEFAULTS a job of that kind starts with, which is the whole reason to have types: the expense account, the cost centre, the recovery account and the margin. A job created without a type has to have all four keyed on it.\n\n'
      + 'PRIVATE WORKS is the one to get right. A private works job is recovered from somebody outside the council, so it carries a margin and a recovery account, and marking an ordinary maintenance type as private works would put a margin on the council\'s own work.',
    fields: [
      { code: 'code', label: 'Job Type Code', required: true },
      { code: 'name', label: 'Name', required: true },
      { code: 'description', label: 'Description' },
      { code: 'isPrivateWorks', label: 'Private Works', kind: 'boolean',
        hint: 'Y where the work is recovered from somebody outside the council' },
      { code: 'isContractClaim', label: 'Agency or Contract Claim', kind: 'boolean',
        hint: 'Y for work claimed against a roads or agency contract' },
      { code: 'expenseAccount', label: 'Default Expense Account Code' },
      { code: 'recoveryAccount', label: 'Recovery Account Code' },
      { code: 'marginPercent', label: 'Default Margin %', kind: 'number' },
    ],
    sample: ['PW', 'Private works', 'Work done for a resident or a utility', 'Y', 'N', '5200', '4600', '15'],

    prepare: async () => ({ accounts: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow) => {
      const code = ctx.cell(row, 'code');
      if (!code) throw new BadRequestException('Job Type Code is required');
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Name is required');
      const margin = numberCell(ctx, row, 'marginPercent', 'Default Margin %');
      if (margin !== null && (margin < 0 || margin > 100)) {
        throw new BadRequestException('A margin is a percentage between 0 and 100.');
      }
      const privateWorks = boolCell(ctx, row, 'isPrivateWorks');
      const recovery = ctx.cell(row, 'recoveryAccount') || null;
      /* A PRIVATE WORKS TYPE WITH NO RECOVERY ACCOUNT produces jobs whose
         recovery refuses at the moment somebody tries to invoice the work,
         which is after it has been done. */
      if (privateWorks && !recovery) {
        throw new BadRequestException(
          'A private works type needs a recovery account: it is where the money recovered from the resident or utility is taken to. Without one, every recovery on every job of this type refuses at the moment somebody tries to invoice work that has already been done.');
      }
      return {
        line: row.line, naturalKey: code.trim().toLowerCase(),
        data: {
          code: code.trim(), name, margin, privateWorks, recovery,
          description: ctx.cell(row, 'description') || null,
          contractClaim: boolCell(ctx, row, 'isContractClaim'),
          expenseAccount: ctx.cell(row, 'expenseAccount') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, t.id FROM unnest($1::text[]) AS u(key)
           JOIN property.job_type t ON lower(t.code) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, prep, existing) => {
      const out: ApplyOutcome[] = [];
      const acct = (code: string | null) => (code
        ? optionalRef(ctx, prep.accounts, `SELECT id FROM property.gl_account WHERE lower(code)=$1 LIMIT 1`,
          code, 'general ledger account', 'the Chart of Accounts')
        : Promise.resolve(null));
      for (const r of rows) {
        const d = r.data;
        const expenseId = await acct(d.expenseAccount);
        const recoveryId = await acct(d.recovery);
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.job_type
                SET name=$2, description=COALESCE($3, description), is_private_works=$4,
                    is_contract_claim=$5, default_account_id=COALESCE($6, default_account_id),
                    recovery_account_id=COALESCE($7, recovery_account_id),
                    default_margin_percent=COALESCE($8, default_margin_percent),
                    is_active=true, updated_at=now() WHERE id=$1`,
            [id, d.name, d.description, d.privateWorks, d.contractClaim, expenseId, recoveryId, d.margin]);
          ctx.record('property.job_type', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.job_type
             (id, code, name, description, is_private_works, is_contract_claim,
              default_account_id, recovery_account_id, default_margin_percent, is_active)
           /* COALESCE on the margin, because the column is NOT NULL WITH a
              default and an explicit NULL overrides a default rather than
              falling back to it. A council whose extract has no margin column
              would otherwise lose the whole chunk. */
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9::numeric,0),true)`,
          [newId, d.code, d.name, d.description, d.privateWorks, d.contractClaim,
            expenseId, recoveryId, d.margin]);
        ctx.record('property.job_type', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 5.55  The jobs ------------------------------------------------------ */
function jobs(): LoaderDefinition {
  return {
    key: 'jobs', module: 'jobs', label: 'Jobs and Works Orders', order: 5.55,
    table: 'property.job', dependsOn: ['job_types', 'job_codes'],
    naturalKey: {
      field: 'jobNumber', label: 'Job Number',
      describe: 'Your own job number, kept. It is on every timesheet, every purchase order and every plant docket the council has issued, so a minted one is a job nobody can find.',
      sequence: 'JOB_NUMBER',
    },
    guidance: 'The jobs, works orders and projects the council costs against. Load the open ones and as much of the closed history as you want a cost report to reach.\n\n'
      + 'A JOB NUMBER IS YOURS AND IS KEPT. It is written on timesheets, dockets and orders that are already in circulation, so a number minted here is a job the depot cannot find.\n\n'
      + 'THE TREE IS THREE DEEP and the register holds it to that: a JOB is the top and has no parent, a WORK ORDER is a part of a job, and an ACTIVITY is a part of a work order. Everything a council calls a program or a project loads as a job.\n\n'
      + 'So a work order or an activity has to name its Parent Job, and one that does not is refused: a part of nothing cannot be rolled up into anything. A job that names a parent is refused for the same reason in reverse.\n\n'
      + 'The parents may appear ANYWHERE in the file, including after their own children. A child whose parent is further down loads at the top of the tree and is moved under it once the whole file is in. A job pointing at a parent that comes back round to it is refused before anything is written, because a cycle makes every roll-up recurse for ever.',
    fields: [
      { code: 'jobNumber', label: 'Job Number', hint: 'Yours, kept. Issued only if blank.' },
      { code: 'name', label: 'Job Name', required: true },
      { code: 'typeCode', label: 'Job Type Code', hint: 'Must already be loaded' },
      { code: 'level', label: 'Level', kind: 'lookup', hint: 'job for the top, then work_order, then activity',
        accepts: async () => fixedIndex(JOB_LEVELS, 'the levels of the job tree') },
      { code: 'parentJob', label: 'Parent Job Number', hint: 'Required on a work order or an activity; blank on a job' },
      { code: 'status', label: 'Status', kind: 'lookup',
        accepts: async () => fixedIndex(JOB_STATES, 'the states a job can be in') },
      { code: 'activityCode', label: 'Activity Code', hint: 'From the job codes file' },
      { code: 'expenseAccount', label: 'Expense Account Code' },
      { code: 'costCentre', label: 'Cost Centre Code' },
      { code: 'description', label: 'Description' },
      { code: 'startDate', label: 'Start', kind: 'date' },
      { code: 'targetDate', label: 'Target', kind: 'date' },
      { code: 'completedDate', label: 'Completed', kind: 'date' },
      { code: 'notes', label: 'Notes' },
    ],
    sample: ['J-24-0417', 'Bellevue Road reseal, stage 2', 'ROADS', 'job', '', 'open', 'RESEAL', '5200', '', '', '01/08/2026', '30/11/2026', '', ''],

    prepare: async () => ({
      types: new Map<string, string>(), codes: new Map<string, string>(),
      accounts: new Map<string, string>(), centres: new Map<string, string>(),
    }),

    /* THE CYCLE CHECK IS A GATE, because a cycle is a property of the FILE and
       not of any row in it, and because writing half an org-shaped file and
       then refusing is worse than refusing it. The same reasoning the position
       loader uses, and the same consequence if it is skipped: every roll-up in
       the job module recurses for ever. */
    gate: async (ctx: LoaderContext, rows: MappedRow[]) => {
      const parent = new Map<string, string>();
      for (const row of rows) {
        const me = ctx.cell(row, 'jobNumber').trim().toLowerCase();
        const up = ctx.cell(row, 'parentJob').trim().toLowerCase();
        if (me && up) parent.set(me, up);
      }
      for (const start of parent.keys()) {
        const seen = new Set<string>([start]);
        let at: string | undefined = parent.get(start);
        const path = [start];
        while (at) {
          path.push(at);
          if (seen.has(at)) {
            /* `LoadRefusedError`, not a plain BadRequestException. A cycle is
               a decision about the FILE, so running it again produces the same
               decision — and the batch queue retries three times. Without this
               the wizard would show the refusal, then show the load running
               again, then show the refusal, and an operator watching that
               reasonably concludes the system thinks it might work. */
            throw new LoadRefusedError(
              `The Parent Job column in this file makes a circle: ${path.join(' then ')}. `
              + 'A job that is its own ancestor makes every cost roll-up in the module recurse for ever, so the file is refused rather than half loaded. Correct the parent on one of those jobs.');
          }
          seen.add(at);
          at = parent.get(at);
          if (path.length > 64) break;
        }
      }
    },

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Job Name is required');
      const typeId = await optionalRef(ctx, prep.types,
        `SELECT id FROM property.job_type WHERE lower(code)=$1 LIMIT 1`,
        ctx.cell(row, 'typeCode'), 'job type', 'Job Types');
      const activityId = await optionalRef(ctx, prep.codes,
        `SELECT id FROM property.job_code WHERE lower(code)=$1 LIMIT 1`,
        ctx.cell(row, 'activityCode'), 'job code', 'Job Activity and Element Codes');
      const accountId = await optionalRef(ctx, prep.accounts,
        `SELECT id FROM property.gl_account WHERE lower(code)=$1 LIMIT 1`,
        ctx.cell(row, 'expenseAccount'), 'general ledger account', 'the Chart of Accounts');
      const centreId = await optionalRef(ctx, prep.centres,
        `SELECT id FROM property.gl_cost_centre WHERE lower(code)=$1 OR lower(legacy_code)=$1 ORDER BY (lower(code)=$1) DESC LIMIT 1`,
        ctx.cell(row, 'costCentre'), 'cost centre', 'the Chart of Accounts');
      const completed = dateCell(ctx, row, 'completedDate', 'Completed');
      const status = oneOf(ctx.cell(row, 'status'), JOB_STATES, 'Status',
        completed ? 'complete' : 'open');
      const start = dateCell(ctx, row, 'startDate', 'Start');
      if (start && completed && completed < start) {
        throw new BadRequestException(`This job is recorded as completed (${completed}) before it started (${start}).`);
      }
      const parent = ctx.cell(row, 'parentJob').trim() || null;
      const level = oneOf(ctx.cell(row, 'level'), JOB_LEVELS, 'Level', parent ? 'work_order' : 'job');
      /* THE REGISTER REFUSES BOTH OF THESE WITH A CHECK CONSTRAINT, and a
         constraint violation would fail the whole chunk rather than the row. So
         they are caught here, in words, against the row that carries them. */
      if (level !== 'job' && !parent) {
        throw new BadRequestException(
          `A ${level.replace('_', ' ')} is a part of a job, so it has to name its Parent Job. A part of nothing cannot be rolled up into anything, and the cost against it would never appear in a program total. Either give the parent, or make this row a job of its own by setting the level to job.`);
      }
      if (level === 'job' && parent) {
        throw new BadRequestException(
          `This row is a job and names "${parent}" as its parent. A job is the top of the tree in this register; anything that hangs off one is a work order or an activity. Either set the level to work_order, or clear the parent.`);
      }
      const supplied = ctx.cell(row, 'jobNumber').trim();
      return {
        line: row.line, naturalKey: (supplied || `line:${row.line}`).toLowerCase(),
        /* The level the row is MEANT to end at, kept on the ledger so finalize
           can put it there in the same statement that gives it its parent. See
           the note on finalize: the two columns have to move together. */
        facts: parent ? { __level: level } : undefined,
        data: {
          supplied, name, typeId, activityId, accountId, centreId, status, start, completed,
          level, parent,
          description: ctx.cell(row, 'description') || null,
          target: dateCell(ctx, row, 'targetDate', 'Target'),
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, j.id FROM unnest($1::text[]) AS u(key)
           JOIN property.job j ON lower(j.job_number) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            /* `level` is not in this statement, for the same reason it is not
               in the insert: it moves with `parent_id`, in finalize. */
            `UPDATE property.job
                SET name=$2, job_type_id=COALESCE($3, job_type_id), status=$5,
                    activity_code_id=COALESCE($6, activity_code_id),
                    account_id=COALESCE($7, account_id), cost_centre_id=COALESCE($8, cost_centre_id),
                    description=COALESCE($9, description), start_date=COALESCE($10, start_date),
                    target_date=COALESCE($11, target_date), completed_date=COALESCE($12, completed_date),
                    notes=COALESCE($13, notes), updated_at=now() WHERE id=$1`,
            [id, d.name, d.typeId, d.level, d.status, d.activityId, d.accountId, d.centreId,
              d.description, d.start, d.target, d.completed, d.notes]);
          ctx.record('property.job', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const number = d.supplied || await ctx.seq('JOB_NUMBER');
        if (d.supplied) ctx.claimSequence('JOB_NUMBER', d.supplied);
        const newId = randomUUID();
        /* A CHILD IS BORN AT THE TOP OF THE TREE AND MOVED AFTERWARDS.
           `job_level_parent_chk` is immediate: a work order must have a parent
           the moment it is inserted, and the parent may be three hundred lines
           further down the file. So every child goes in as a root `job` and
           finalize sets its parent and its real level in ONE statement, which
           is the only way the row is never, even briefly, a work order with no
           parent. The intended level is on the ledger as `__level`. */
        await ctx.c.query(
          `INSERT INTO property.job
             (id, job_number, name, job_type_id, level, status, activity_code_id, account_id,
              cost_centre_id, description, start_date, target_date, completed_date, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [newId, number, d.name, d.typeId, d.parent ? 'job' : d.level, d.status,
            d.activityId, d.accountId, d.centreId, d.description, d.start, d.target,
            d.completed, d.notes]);
        ctx.record('property.job', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: number.toLowerCase() });
      }
      return out;
    },

    /**
     * THE PARENT AND THE LEVEL MOVE TOGETHER, in one statement, after the whole
     * file is in.
     *
     * Two things force this. The first is ordering: an extract is in whatever
     * order the old system indexed it, and a job may be three hundred lines
     * after its own work orders. The second is the register's own rule —
     * `job_level_parent_chk` says a `job` has no parent and anything else must
     * have one, checked immediately — so a work order cannot be inserted
     * parentless and fixed up later, and a parent cannot be attached to a row
     * still calling itself a job. Setting both columns in the same UPDATE is
     * the only arrangement in which the row is never in a state the register
     * refuses.
     *
     * A child whose parent is nowhere in the register keeps the level it was
     * born with and stays at the top of the tree. That is deliberate and it is
     * reported: a refusal would strand a council whose extract has one dangling
     * reference in four hundred jobs, and a silent half-link would put the cost
     * somewhere nobody is looking.
     */
    finalize: async (ctx) => {
      const r = await ctx.c.query(
        `UPDATE property.job j
            SET parent_id = p.id,
                level = COALESCE(NULLIF(ir.mapped->>'__level',''), 'work_order')
           FROM imports.import_row ir
           JOIN property.job p ON lower(p.job_number) = lower(ir.mapped->>'parentJob')
          WHERE ir.batch_id = $1
            AND lower(j.job_number) = lower(ir.mapped->>'jobNumber')
            AND NULLIF(ir.mapped->>'parentJob','') IS NOT NULL
            AND p.id <> j.id
            AND (j.parent_id IS DISTINCT FROM p.id
                 OR j.level IS DISTINCT FROM COALESCE(NULLIF(ir.mapped->>'__level',''), 'work_order'))`,
        [ctx.batchId]);
      const orphans = (await ctx.c.query(
        `SELECT count(*)::int AS n FROM imports.import_row ir
          WHERE ir.batch_id = $1 AND NULLIF(ir.mapped->>'parentJob','') IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM property.job p
                             WHERE lower(p.job_number) = lower(ir.mapped->>'parentJob'))`,
        [ctx.batchId])).rows[0];
      return { parentLinksJoined: r.rowCount ?? 0, parentsNotFound: Number(orphans.n) };
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE job_type_id IS NULL)::int AS notype,
                count(*) FILTER (WHERE account_id IS NULL)::int AS noaccount,
                count(*) FILTER (WHERE status IN ('open','planning'))::int AS open
           FROM property.job WHERE archived_at IS NULL`)).rows[0];
      const checks: any[] = [{
        key: 'jobs.loaded', label: 'The jobs this load brings across',
        state: 'ok', count: Number(r.n),
        detail: `${r.n} job(s), ${r.open} of them still open. A job's cost is a sum over the general ledger rather than a figure on the job, so the costs arrive with the ledger and the timesheets rather than with this file.`,
      }];
      if (Number(r.noaccount) > 0) {
        checks.push({
          key: 'jobs.noAccount', label: 'Jobs with no expense account',
          state: 'warn', count: Number(r.noaccount),
          detail: `${r.noaccount} job(s) carry no expense account, so nothing costed to them knows where to post and the first timesheet or plant docket against them refuses. Either give the job an account, or give its TYPE a default account and every job of that kind inherits it.`,
        });
      }
      if (Number(r.notype) > 0) {
        checks.push({
          key: 'jobs.noType', label: 'Jobs with no type',
          state: 'warn', count: Number(r.notype),
          detail: `${r.notype} job(s) have no type, so they inherit no account, no cost centre, no recovery account and no margin. A private works job with no type cannot be invoiced at all.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- 5.60  The plant groups ---------------------------------------------- */
function plantGroups(): LoaderDefinition {
  return {
    key: 'plant_groups', module: 'plant', label: 'Plant Groups', order: 5.6,
    table: 'property.plant_group',
    naturalKey: {
      field: 'code', label: 'Plant Group Code',
      describe: 'Your own grouping of machines: graders, trucks, light vehicles, small plant. Every machine points at one, and the group carries where its costs collect.',
    },
    guidance: 'How the council groups its machines. A group carries the RECOVERY and EXPENSE accounts the machines in it use, so a machine inherits both rather than having them keyed on it.\n\n'
      + 'The DEFAULT BASIS is what a machine of that kind is charged out by: a grader by the hour, a truck by the kilometre. Those are the two the register keeps, because they are the two a plant docket can be checked against — a day rate is an hour rate times the hours in a shift, and recording it as a day loses the hours.',
    fields: [
      { code: 'code', label: 'Plant Group Code', required: true },
      { code: 'name', label: 'Name', required: true },
      { code: 'description', label: 'Description' },
      { code: 'defaultBasis', label: 'Charged Out By', kind: 'lookup', hint: 'hours or kilometres',
        accepts: async () => fixedIndex(CHARGING, 'the ways a machine can be charged out') },
      { code: 'recoveryAccount', label: 'Recovery Account Code', hint: 'Where a plant recovery is credited' },
      { code: 'expenseAccount', label: 'Expense Account Code', hint: 'Where the machine’s own costs collect' },
    ],
    sample: ['GRADER', 'Graders', '', 'hours', '4610', '5310'],

    prepare: async () => ({ accounts: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow) => {
      const code = ctx.cell(row, 'code');
      if (!code) throw new BadRequestException('Plant Group Code is required');
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Name is required');
      return {
        line: row.line, naturalKey: code.trim().toLowerCase(),
        data: {
          code: code.trim(), name,
          description: ctx.cell(row, 'description') || null,
          basis: oneOf(ctx.cell(row, 'defaultBasis'), CHARGING, 'Charged Out By', 'hours'),
          recovery: ctx.cell(row, 'recoveryAccount') || null,
          expense: ctx.cell(row, 'expenseAccount') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, g.id FROM unnest($1::text[]) AS u(key)
           JOIN property.plant_group g ON lower(g.code) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, prep, existing) => {
      const out: ApplyOutcome[] = [];
      const acct = (code: string | null) => (code
        ? optionalRef(ctx, prep.accounts, `SELECT id FROM property.gl_account WHERE lower(code)=$1 LIMIT 1`,
          code, 'general ledger account', 'the Chart of Accounts')
        : Promise.resolve(null));
      for (const r of rows) {
        const d = r.data;
        const recoveryId = await acct(d.recovery);
        const expenseId = await acct(d.expense);
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.plant_group
                SET name=$2, description=COALESCE($3, description), default_basis=$4,
                    recovery_account_id=COALESCE($5, recovery_account_id),
                    expense_account_id=COALESCE($6, expense_account_id),
                    is_active=true, updated_at=now() WHERE id=$1`,
            [id, d.name, d.description, d.basis, recoveryId, expenseId]);
          ctx.record('property.plant_group', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.plant_group
             (id, code, name, description, default_basis, recovery_account_id, expense_account_id, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,true)`,
          [newId, d.code, d.name, d.description, d.basis, recoveryId, expenseId]);
        ctx.record('property.plant_group', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 5.62  The machines -------------------------------------------------- */
function plantRegister(): LoaderDefinition {
  return {
    key: 'plant', module: 'plant', label: 'Plant and Fleet Register', order: 5.62,
    table: 'property.plant', dependsOn: ['plant_groups'],
    naturalKey: {
      field: 'plantNumber', label: 'Plant Number',
      describe: 'Your own plant number, kept. It is painted on the machine and written on every docket, so a minted one is a machine the depot cannot identify.',
      sequence: 'PLANT_NUMBER',
    },
    guidance: 'Every machine the council owns or hires: graders, trucks, light vehicles, mowers, small plant.\n\n'
      + 'A PLANT NUMBER IS YOURS AND IS KEPT. It is painted on the machine.\n\n'
      + 'EACH MACHINE GETS A MAINTENANCE JOB OF ITS OWN when it is created, which is where its own costs collect, and this load creates them the same way the screen does. That is what makes a machine\'s running cost a sum over the ledger rather than a figure somebody keeps.\n\n'
      + 'A HIRED MACHINE is marked as hired and carries its supplier and hire rate. The link to a fixed asset is refused on a hired machine by the register itself, which is right: the council does not own it.',
    fields: [
      { code: 'plantNumber', label: 'Plant Number', hint: 'Yours, kept. Issued only if blank.' },
      { code: 'name', label: 'Name', required: true, hint: 'What the depot calls it' },
      { code: 'groupCode', label: 'Plant Group Code', hint: 'Must already be loaded' },
      { code: 'chargingBasis', label: 'Charged Out By', kind: 'lookup', hint: 'hours or kilometres',
        accepts: async () => fixedIndex(CHARGING, 'the ways a machine can be charged out') },
      { code: 'registration', label: 'Registration' },
      { code: 'make', label: 'Make' },
      { code: 'model', label: 'Model' },
      { code: 'yearBuilt', label: 'Year Built', kind: 'number' },
      { code: 'serialNumber', label: 'Serial or VIN', aliases: ['vin'] },
      { code: 'fuelType', label: 'Fuel Type', hint: 'diesel, petrol, electric' },
      { code: 'depot', label: 'Depot' },
      { code: 'assetNumber', label: 'Fixed Asset Number', hint: 'Where the machine is on the asset register' },
      { code: 'isHired', label: 'Hired', kind: 'boolean' },
      { code: 'hireSupplier', label: 'Hire Supplier' },
      { code: 'hireRate', label: 'Hire Rate', kind: 'money' },
      { code: 'status', label: 'Status', kind: 'lookup',
        accepts: async () => fixedIndex(PLANT_STATES, 'the states a machine can be in') },
      { code: 'commissionedDate', label: 'Commissioned', kind: 'date' },
      { code: 'decommissionedDate', label: 'Decommissioned', kind: 'date' },
      { code: 'notes', label: 'Notes' },
    ],
    sample: ['P-114', 'Grader, Cat 12M', 'GRADER', 'hours', 'BQ-41-KL', 'Caterpillar', '12M', '2018',
      'CAT0012MXYZ', 'diesel', 'Elizabeth Hills depot', '', 'N', '', '', 'active', '14/02/2018', '', ''],

    prepare: async () => ({ groups: new Map<string, string>(), assets: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Name is required');
      const groupId = await optionalRef(ctx, prep.groups,
        `SELECT id FROM property.plant_group WHERE lower(code)=$1 LIMIT 1`,
        ctx.cell(row, 'groupCode'), 'plant group', 'Plant Groups');
      const isHired = boolCell(ctx, row, 'isHired');
      const assetRef = ctx.cell(row, 'assetNumber');
      /* THE REGISTER REFUSES THIS WITH A CHECK CONSTRAINT, and a constraint
         violation would fail the whole chunk rather than the row. So it is
         caught here, in words, against the row that carries it. */
      if (isHired && assetRef) {
        throw new BadRequestException(
          'A hired machine cannot be linked to a fixed asset: the council does not own it, so it is not on the asset register and a depreciation charge against it would be wrong. Either clear the asset number, or mark the machine as owned.');
      }
      const assetId = await optionalRef(ctx, prep.assets,
        `SELECT id FROM property.asset WHERE lower(asset_number)=$1 LIMIT 1`,
        assetRef, 'fixed asset', 'the Fixed-Asset Register');
      const decommissioned = dateCell(ctx, row, 'decommissionedDate', 'Decommissioned');
      const status = oneOf(ctx.cell(row, 'status'), PLANT_STATES, 'Status',
        decommissioned ? 'decommissioned' : 'active');
      if (decommissioned && status === 'active') {
        throw new BadRequestException(
          `This machine carries a decommissioning date (${decommissioned}) and a status of active, so it would still be offered on a plant docket. Set the status, or clear the date.`);
      }
      const supplied = ctx.cell(row, 'plantNumber').trim();
      return {
        line: row.line, naturalKey: (supplied || `line:${row.line}`).toLowerCase(),
        data: {
          supplied, name, groupId, assetId, isHired, status, decommissioned,
          basis: oneOf(ctx.cell(row, 'chargingBasis'), CHARGING, 'Charged Out By', 'hours'),
          registration: ctx.cell(row, 'registration') || null,
          make: ctx.cell(row, 'make') || null,
          model: ctx.cell(row, 'model') || null,
          yearBuilt: numberCell(ctx, row, 'yearBuilt', 'Year Built'),
          serialNumber: ctx.cell(row, 'serialNumber') || null,
          fuelType: ctx.cell(row, 'fuelType') || null,
          depot: ctx.cell(row, 'depot') || null,
          hireSupplier: ctx.cell(row, 'hireSupplier') || null,
          hireRate: moneyCell(ctx, row, 'hireRate', 'Hire Rate'),
          commissioned: dateCell(ctx, row, 'commissionedDate', 'Commissioned'),
          notes: ctx.cell(row, 'notes') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, p.id FROM unnest($1::text[]) AS u(key)
           JOIN property.plant p ON lower(p.plant_number) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.plant
                SET name=$2, group_id=COALESCE($3, group_id), charging_basis=$4,
                    registration=COALESCE($5, registration), make=COALESCE($6, make), model=COALESCE($7, model),
                    year_built=COALESCE($8, year_built), serial_number=COALESCE($9, serial_number),
                    fuel_type=COALESCE($10, fuel_type), depot=COALESCE($11, depot),
                    asset_id=COALESCE($12, asset_id), is_hired=$13,
                    hire_supplier=COALESCE($14, hire_supplier), hire_rate=COALESCE($15, hire_rate),
                    status=$16, commissioned_date=COALESCE($17, commissioned_date),
                    decommissioned_date=COALESCE($18, decommissioned_date),
                    notes=COALESCE($19, notes), updated_at=now() WHERE id=$1`,
            [id, d.name, d.groupId, d.basis, d.registration, d.make, d.model, d.yearBuilt,
              d.serialNumber, d.fuelType, d.depot, d.assetId, d.isHired, d.hireSupplier,
              d.hireRate, d.status, d.commissioned, d.decommissioned, d.notes]);
          ctx.record('property.plant', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const number = d.supplied || await ctx.seq('PLANT_NUMBER');
        if (d.supplied) ctx.claimSequence('PLANT_NUMBER', d.supplied);
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.plant
             (id, plant_number, name, group_id, charging_basis, registration, make, model,
              year_built, serial_number, fuel_type, depot, asset_id, is_hired, hire_supplier,
              hire_rate, status, commissioned_date, decommissioned_date, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
          [newId, number, d.name, d.groupId, d.basis, d.registration, d.make, d.model,
            d.yearBuilt, d.serialNumber, d.fuelType, d.depot, d.assetId, d.isHired,
            d.hireSupplier, d.hireRate, d.status, d.commissioned, d.decommissioned, d.notes]);
        ctx.record('property.plant', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: number.toLowerCase() });
      }
      return out;
    },

    /**
     * EVERY MACHINE GETS ITS MAINTENANCE JOB, the same as it does on the screen.
     * Done once over the batch rather than per row, and only where the machine
     * does not already have one, so a re-run makes none.
     *
     * TWO STATEMENTS, NOT ONE. Written as a single statement with the INSERT in
     * a data-modifying CTE, the outer UPDATE's own read of `property.job` runs
     * against the snapshot the statement began with — so it cannot see the jobs
     * the CTE has just created, matches nothing, and leaves every machine
     * without the maintenance job the statement appeared to create. It "worked"
     * on a re-run, because by then the jobs were from the previous attempt,
     * which is the kind of bug that survives a casual test.
     */
    finalize: async (ctx) => {
      const loaded = `
        SELECT p.id, p.plant_number, p.name
          FROM property.plant p
          JOIN imports.import_artifact a ON a.record_id = p.id
         WHERE a.batch_id = $1 AND a.table_name = 'property.plant'
           AND p.maintenance_job_id IS NULL`;
      await ctx.c.query(`
        INSERT INTO property.job (job_number, name, level, status, description, notes)
        SELECT 'PM-' || l.plant_number,
               'Maintenance, ' || l.plant_number || ' ' || l.name,
               'job', 'open',
               'The machine''s own maintenance job. Its costs collect here, and a plant recovery onto a works job credits what is collected.',
               'Created with the plant register at cutover.'
          FROM (${loaded}) l
        ON CONFLICT (job_number) DO NOTHING`, [ctx.batchId]);
      const made = await ctx.c.query(`
        UPDATE property.plant p SET maintenance_job_id = j.id
          FROM (${loaded}) l
          JOIN property.job j ON j.job_number = 'PM-' || l.plant_number
         WHERE p.id = l.id`, [ctx.batchId]);
      return { maintenanceJobsCreated: made.rowCount ?? 0 };
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE status='active'
                  AND NOT EXISTS (SELECT 1 FROM property.plant_rate pr
                                   WHERE pr.plant_id = p.id
                                     AND pr.effective_from <= current_date
                                     AND (pr.effective_to IS NULL OR pr.effective_to >= current_date)))::int AS norate,
                count(*) FILTER (WHERE maintenance_job_id IS NULL)::int AS nojob
           FROM property.plant p`)).rows[0];
      const checks: any[] = [{
        key: 'plant.loaded', label: 'The fleet this load brings across',
        state: 'ok', count: Number(r.n),
        detail: `${r.n} machine(s) on the register, each with a maintenance job of its own where its running costs collect.`,
      }];
      if (Number(r.norate) > 0) {
        checks.push({
          key: 'plant.noRate', label: 'Machines with no charge-out rate',
          state: 'warn', count: Number(r.norate),
          detail: `${r.norate} active machine(s) have no charge-out rate in force today, so every hour they work is a cost the council carries and cannot allocate to a job. That is the gap a council finds out about at the end of the month. Load the Plant Charge-Out Rates file next.`,
        });
      }
      if (Number(r.nojob) > 0) {
        checks.push({
          key: 'plant.noJob', label: 'Machines with no maintenance job',
          state: 'warn', count: Number(r.nojob),
          detail: `${r.nojob} machine(s) have no maintenance job, so their own running costs have nowhere to collect and a recovery onto a works job has nothing to credit.`,
        });
      }
      return { checks };
    },
  };
}

/* ---- 5.65  What each machine is charged out at --------------------------- */
function plantRates(): LoaderDefinition {
  return {
    key: 'plant_rates', module: 'plant', label: 'Plant Charge-Out Rates', order: 5.65,
    table: 'property.plant_rate', dependsOn: ['plant'],
    naturalKey: {
      field: 'plantNumber', label: 'Plant Number + Effective From',
      describe: 'One rate, for one machine, from one date. Those two together are the row, so a corrected file changes that rate rather than adding a second one from the same day.',
    },
    guidance: 'What each machine is charged out at, and FROM WHEN.\n\n'
      + 'THE DATE IS WHY THIS IS ITS OWN FILE. A rate that changed in July is two rows, and a single editable field on the machine would restate last year\'s recoveries at this year\'s rate. Load every rate you still want a past recovery to be explainable at.\n\n'
      + 'The STANDING CHARGE is the per-day amount a machine attracts whether or not it turns a wheel, which is how most councils recover registration and insurance. Leave it blank where the council does not charge one.',
    fields: [
      { code: 'plantNumber', label: 'Plant Number', required: true, hint: 'Must already be loaded' },
      { code: 'effectiveFrom', label: 'Effective From', required: true, kind: 'date' },
      { code: 'effectiveTo', label: 'Effective To', kind: 'date', hint: 'Blank where the rate is still in force' },
      { code: 'ratePerUnit', label: 'Rate', required: true, kind: 'money',
        hint: 'Per hour or per kilometre, whichever the machine is charged out by' },
      { code: 'standingPerDay', label: 'Standing Charge per Day', kind: 'money' },
      { code: 'recoveryAccount', label: 'Recovery Account Code', hint: 'Blank uses the group’s account' },
      { code: 'note', label: 'Note' },
    ],
    sample: ['P-114', '01/07/2026', '', '186.00', '', '', 'Adopted in the 2026/2027 fees and charges'],

    prepare: async () => ({ plant: new Map<string, string>(), accounts: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const plantId = await resolveRef(ctx, prep.plant,
        `SELECT id FROM property.plant WHERE lower(plant_number)=$1 LIMIT 1`,
        ctx.cell(row, 'plantNumber'), 'plant', 'the Plant and Fleet Register');
      const from = dateCell(ctx, row, 'effectiveFrom', 'Effective From');
      if (!from) throw new BadRequestException('Effective From is required. A rate with no start date cannot be the rate in force on any particular day, which is the only question ever asked of it.');
      const to = dateCell(ctx, row, 'effectiveTo', 'Effective To');
      if (to && to < from) throw new BadRequestException(`Effective To (${to}) is before Effective From (${from}).`);
      const rate = moneyCell(ctx, row, 'ratePerUnit', 'Rate');
      /* A PRESENCE CHECK AND A RANGE CHECK ARE TWO DIFFERENT CHECKS, which is
         the lesson the stores receipt loader learnt: a blank cell reads as zero
         through Number(), and zero passes "not negative". A rate of zero
         recovers nothing and reads on every report as a machine that worked for
         free. */
      if (rate === null) {
        throw new BadRequestException('Rate is required. A machine with no rate recovers nothing, and every hour it works reads on the job report as work done for free.');
      }
      if (rate < 0) throw new BadRequestException('A charge-out rate cannot be negative.');
      return {
        line: row.line, naturalKey: `${plantId}|${from}`,
        data: {
          plantId, from, to, rate,
          standing: moneyCell(ctx, row, 'standingPerDay', 'Standing Charge per Day'),
          recoveryAccount: ctx.cell(row, 'recoveryAccount') || null,
          note: ctx.cell(row, 'note') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, pr.id FROM unnest($1::text[]) AS u(key)
           JOIN property.plant_rate pr ON pr.plant_id::text || '|' || pr.effective_from::text = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, prep, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const accountId = d.recoveryAccount
          ? await optionalRef(ctx, prep.accounts,
            `SELECT id FROM property.gl_account WHERE lower(code)=$1 LIMIT 1`,
            d.recoveryAccount, 'general ledger account', 'the Chart of Accounts')
          : null;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.plant_rate
                SET effective_to=$2, rate_per_unit=$3, standing_per_day=COALESCE($4, standing_per_day),
                    recovery_account_id=COALESCE($5, recovery_account_id),
                    note=COALESCE($6, note), updated_at=now() WHERE id=$1`,
            [id, d.to, d.rate, d.standing, accountId, d.note]);
          ctx.record('property.plant_rate', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.plant_rate
             (id, plant_id, effective_from, effective_to, rate_per_unit, standing_per_day,
              recovery_account_id, note)
           /* Same reason as the job type's margin: standing_per_day is NOT
              NULL with a default of nil, and most councils have no standing
              charge at all, so the column is usually absent from the file. */
           VALUES ($1,$2,$3,$4,$5,COALESCE($6::numeric,0),$7,$8)`,
          [newId, d.plantId, d.from, d.to, d.rate, d.standing, accountId, d.note]);
        ctx.record('property.plant_rate', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(`
        SELECT count(*)::int AS n,
               (SELECT count(*)::int FROM (
                  SELECT a.plant_id FROM property.plant_rate a
                    JOIN property.plant_rate b ON b.plant_id = a.plant_id AND b.id <> a.id
                   WHERE a.effective_to IS NULL AND b.effective_to IS NULL
                   GROUP BY a.plant_id) x) AS twoopen
          FROM property.plant_rate`)).rows[0];
      return {
        checks: [{
          key: 'plant.rates', label: 'The charge-out rates this load brings across',
          state: Number(r.twoopen) > 0 ? 'warn' : 'ok', count: Number(r.n),
          detail: Number(r.twoopen) > 0
            ? `${r.n} rate(s) loaded, and ${r.twoopen} machine(s) have more than one rate with no end date. Two open rates means the module has two answers for what the machine costs today, and which one a docket picks up is not something a council should have to find out from a job report. Give the earlier one an Effective To.`
            : `${r.n} rate(s) loaded, each with a date it takes effect from, so a recovery from last year is still explainable at last year's rate.`,
        }],
      };
    },
  };
}

/* ---- 5.67  The opening meter readings ------------------------------------ */
function plantMeters(): LoaderDefinition {
  return {
    key: 'plant_meters', module: 'plant', label: 'Plant Meter Readings', order: 5.67,
    table: 'property.plant_meter_reading', dependsOn: ['plant'],
    naturalKey: {
      field: 'plantNumber', label: 'Plant Number + Reading Date',
      describe: 'One reading, off one machine, on one day.',
    },
    guidance: 'The hour meters and odometers. Load at least the CURRENT reading for every machine: a service regime is due at an interval from the last reading, so a machine with no reading is a machine whose next service is never due.\n\n'
      + 'Load more history where you have it, because the hours between two services is what tells a workshop whether a regime is set right.',
    fields: [
      { code: 'plantNumber', label: 'Plant Number', required: true, hint: 'Must already be loaded' },
      { code: 'readingDate', label: 'Reading Date', required: true, kind: 'date' },
      { code: 'reading', label: 'Reading', required: true, kind: 'number', hint: 'Hours or kilometres, whichever the machine records' },
      { code: 'source', label: 'Source', kind: 'lookup',
        hint: 'manual, service, fuel, timesheet or import',
        accepts: async () => fixedIndex(PLANT_METER_SOURCES, 'the ways a plant meter reading is recorded') },
      { code: 'note', label: 'Note' },
    ],
    sample: ['P-114', '30/06/2026', '11482', 'service', 'Read at the 500-hour service'],

    prepare: async () => ({ plant: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const plantId = await resolveRef(ctx, prep.plant,
        `SELECT id FROM property.plant WHERE lower(plant_number)=$1 LIMIT 1`,
        ctx.cell(row, 'plantNumber'), 'plant', 'the Plant and Fleet Register');
      const date = dateCell(ctx, row, 'readingDate', 'Reading Date');
      if (!date) throw new BadRequestException('Reading Date is required. A service is due at an interval from a reading, so a reading with no date cannot make one due.');
      const reading = numberCell(ctx, row, 'reading', 'Reading');
      if (reading === null) throw new BadRequestException('Reading is required.');
      if (reading < 0) throw new BadRequestException('A meter reading cannot be negative.');
      return {
        line: row.line, naturalKey: `${plantId}|${date}`,
        data: {
          plantId, date, reading,
          source: oneOf(ctx.cell(row, 'source'), PLANT_METER_SOURCES, 'Source', 'import'),
          note: ctx.cell(row, 'note') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, m.id FROM unnest($1::text[]) AS u(key)
           JOIN property.plant_meter_reading m ON m.plant_id::text || '|' || m.reading_date::text = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.plant_meter_reading SET reading=$2, source=$3, note=COALESCE($4, note) WHERE id=$1`,
            [id, d.reading, d.source, d.note]);
          ctx.record('property.plant_meter_reading', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.plant_meter_reading (id, plant_id, reading_date, reading, source, note)
           VALUES ($1,$2,$3,$4,$5,$6)`, [newId, d.plantId, d.date, d.reading, d.source, d.note]);
        ctx.record('property.plant_meter_reading', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*) FILTER (WHERE p.status='active' AND NOT EXISTS (
                  SELECT 1 FROM property.plant_meter_reading m WHERE m.plant_id = p.id))::int AS noreading,
                count(*) FILTER (WHERE p.status='active')::int AS active
           FROM property.plant p`)).rows[0];
      return {
        checks: [{
          key: 'plant.meters', label: 'Machines whose next service can become due',
          state: Number(r.noreading) > 0 ? 'warn' : 'ok', count: Number(r.noreading),
          detail: Number(r.noreading) > 0
            ? `${r.noreading} of ${r.active} active machine(s) have no meter reading, so a service regime measured in hours or kilometres has nothing to count from and the next service on those machines never falls due.`
            : `Every active machine has a meter reading, so a service regime has something to count from.`,
        }],
      };
    },
  };
}

/* ---- 5.70  The stores and the bulk tanks --------------------------------- */
function stockLocations(): LoaderDefinition {
  return {
    key: 'stock_locations', module: 'stores', label: 'Stores and Stock Locations', order: 5.7,
    table: 'property.stock_location',
    naturalKey: {
      field: 'code', label: 'Location Code',
      describe: 'Your own code for the store, tank or yard. Every item’s quantity is held per location, so a code that changes between files splits one shelf into two.',
    },
    guidance: 'Where stock is held. The register keeps three kinds: a STORE (the depot store, a works yard — anywhere somebody walks in and takes something), a TANK (bulk fuel or water, measured rather than counted) and MOBILE (a tanker or a trailer that carries stock around and is also a machine).\n\n'
      + 'A TANKER TRAILER IS A LOCATION AND A MACHINE AT THE SAME TIME, and naming the plant number here is what joins them: fuel issued off the trailer comes off the trailer\'s stock and is costed against whatever machine took it.\n\n'
      + 'Quantities are held PER LOCATION, so the same item at two stores is two balances and a transfer between them moves stock at the sending store\'s cost without writing a journal.',
    fields: [
      { code: 'code', label: 'Location Code', required: true },
      { code: 'name', label: 'Name', required: true },
      { code: 'kind', label: 'Kind', kind: 'lookup', hint: 'store, tank or mobile',
        accepts: async () => fixedIndex(LOCATION_KINDS, 'the kinds of place stock is held') },
      { code: 'address', label: 'Address' },
      { code: 'costCentre', label: 'Cost Centre Code' },
      { code: 'plantNumber', label: 'Plant Number', hint: 'For a mobile location that is also a machine' },
    ],
    sample: ['STORE', 'Elizabeth Hills depot store', 'store', '2 Depot Road', 'DEPOT', ''],

    prepare: async () => ({ centres: new Map<string, string>(), plant: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow) => {
      const code = ctx.cell(row, 'code');
      if (!code) throw new BadRequestException('Location Code is required');
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Name is required');
      return {
        line: row.line, naturalKey: code.trim().toLowerCase(),
        data: {
          code: code.trim(), name,
          kind: oneOf(ctx.cell(row, 'kind'), LOCATION_KINDS, 'Kind', 'store'),
          address: ctx.cell(row, 'address') || null,
          costCentre: ctx.cell(row, 'costCentre') || null,
          plantNumber: ctx.cell(row, 'plantNumber') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, l.id FROM unnest($1::text[]) AS u(key)
           JOIN property.stock_location l ON lower(l.code) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, prep, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const centreId = await optionalRef(ctx, prep.centres,
          `SELECT id FROM property.gl_cost_centre WHERE lower(code)=$1 OR lower(legacy_code)=$1 ORDER BY (lower(code)=$1) DESC LIMIT 1`,
          d.costCentre, 'cost centre', 'the Chart of Accounts');
        const plantId = await optionalRef(ctx, prep.plant,
          `SELECT id FROM property.plant WHERE lower(plant_number)=$1 LIMIT 1`,
          d.plantNumber, 'plant', 'the Plant and Fleet Register');
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.stock_location
                SET name=$2, kind=$3, address=COALESCE($4, address),
                    cost_centre_id=COALESCE($5, cost_centre_id), plant_id=COALESCE($6, plant_id),
                    is_active=true, updated_at=now() WHERE id=$1`,
            [id, d.name, d.kind, d.address, centreId, plantId]);
          ctx.record('property.stock_location', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.stock_location (id, code, name, kind, address, cost_centre_id, plant_id, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,true)`,
          [newId, d.code, d.name, d.kind, d.address, centreId, plantId]);
        ctx.record('property.stock_location', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 5.72  The catalogue -------------------------------------------------- */
function stockItems(): LoaderDefinition {
  return {
    key: 'stock_items', module: 'stores', label: 'Stock Catalogue', order: 5.72,
    table: 'property.stock_item', dependsOn: ['stock_locations'],
    naturalKey: {
      field: 'itemNumber', label: 'Item Number',
      describe: 'Your own item number, kept. It is on every order, every docket and every shelf label, so a minted one is an item the storeman cannot find.',
      sequence: 'STOCK_ITEM_NUMBER',
    },
    guidance: 'The stock catalogue: every item the store holds or orders.\n\n'
      + 'THE UNIT IS REQUIRED and is matched against the units the council has set up, not created. An item issued in the wrong unit is a cost out by whatever the conversion is, and a typo that minted a unit called "each " with a trailing space would be a second unit nobody notices.\n\n'
      + 'The VALUATION METHOD decides how an issue is priced: a ROLLING average, the LAST cost paid, or a FIXED standard cost the council sets. Rolling is the usual answer and is the default.\n\n'
      + 'This file loads the CATALOGUE, not the stock. The quantities on the shelf come in through the Opening Stock file after it, as movements rather than as figures, so the store reconciles to the ledger from day one.',
    fields: [
      { code: 'itemNumber', label: 'Item Number', hint: 'Yours, kept. Issued only if blank.' },
      { code: 'code', label: 'Short Code', hint: 'A second code the council uses, kept beside the number' },
      { code: 'name', label: 'Name', required: true },
      { code: 'unitCode', label: 'Unit Code', required: true, hint: 'Must already be set up: EACH, M3, TONNE, L' },
      { code: 'categoryCode', label: 'Category Code' },
      { code: 'valuationMethod', label: 'Valuation Method', kind: 'lookup',
        hint: 'rolling, last or fixed',
        accepts: async () => fixedIndex(VALUATIONS, 'the ways an issue can be priced') },
      { code: 'fixedCost', label: 'Fixed Cost', kind: 'money', hint: 'Only where the method is fixed' },
      { code: 'minLevel', label: 'Minimum Level', kind: 'number' },
      { code: 'safeLevel', label: 'Safe Level', kind: 'number' },
      { code: 'reorderQuantity', label: 'Reorder Quantity', kind: 'number' },
      { code: 'supplierNumber', label: 'Supplier Creditor Number' },
      { code: 'supplierCode', label: 'Supplier’s Own Code' },
      { code: 'expenseAccount', label: 'Expense Account Code', hint: 'Where an issue is costed' },
      { code: 'description', label: 'Description' },
    ],
    sample: ['S-10044', 'RB20', 'Road base, 20mm', 'TONNE', 'ROADMAT', 'rolling', '', '40', '120', '200', '', '', '5200', ''],

    prepare: async () => ({
      units: new Map<string, string>(), categories: new Map<string, string>(),
      creditors: new Map<string, string>(), accounts: new Map<string, string>(),
    }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Name is required');
      const unitId = await resolveRef(ctx, prep.units,
        `SELECT id FROM property.stock_unit WHERE lower(code)=$1 LIMIT 1`,
        ctx.cell(row, 'unitCode'), 'stock unit', 'the units in Stores and Inventory, Settings');
      const categoryId = await optionalRef(ctx, prep.categories,
        `SELECT id FROM property.stock_category WHERE lower(code)=$1 LIMIT 1`,
        ctx.cell(row, 'categoryCode'), 'stock category', 'the categories in Stores and Inventory, Settings');
      const method = oneOf(ctx.cell(row, 'valuationMethod'), VALUATIONS, 'Valuation Method', 'rolling');
      const fixedCost = moneyCell(ctx, row, 'fixedCost', 'Fixed Cost');
      /* A FIXED-COST ITEM WITH NO FIXED COST prices every issue at nothing, and
         the store's value never moves however much goes out the door. */
      if (method === 'fixed' && fixedCost === null) {
        throw new BadRequestException(
          'An item valued at a fixed cost needs the Fixed Cost column filled in. Without it every issue of this item is priced at nothing, and the store’s value never moves however much goes out the door.');
      }
      const supplied = ctx.cell(row, 'itemNumber').trim();
      return {
        line: row.line, naturalKey: (supplied || `line:${row.line}`).toLowerCase(),
        data: {
          supplied, name, unitId, categoryId, method, fixedCost,
          code: ctx.cell(row, 'code') || null,
          minLevel: numberCell(ctx, row, 'minLevel', 'Minimum Level'),
          safeLevel: numberCell(ctx, row, 'safeLevel', 'Safe Level'),
          reorder: numberCell(ctx, row, 'reorderQuantity', 'Reorder Quantity'),
          supplierNumber: ctx.cell(row, 'supplierNumber') || null,
          supplierCode: ctx.cell(row, 'supplierCode') || null,
          expenseAccount: ctx.cell(row, 'expenseAccount') || null,
          description: ctx.cell(row, 'description') || null,
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, i.id FROM unnest($1::text[]) AS u(key)
           JOIN property.stock_item i ON lower(i.item_number) = u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, prep, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const creditorId = await optionalRef(ctx, prep.creditors,
          `SELECT id FROM property.ap_creditor WHERE lower(creditor_number)=$1 LIMIT 1`,
          d.supplierNumber, 'creditor', 'Creditors (AP)');
        const accountId = await optionalRef(ctx, prep.accounts,
          `SELECT id FROM property.gl_account WHERE lower(code)=$1 LIMIT 1`,
          d.expenseAccount, 'general ledger account', 'the Chart of Accounts');
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.stock_item
                SET code=COALESCE($2, code), name=$3, unit_id=$4, category_id=COALESCE($5, category_id),
                    valuation_method=$6, fixed_cost=COALESCE($7, fixed_cost),
                    min_level=COALESCE($8, min_level), safe_level=COALESCE($9, safe_level),
                    reorder_quantity=COALESCE($10, reorder_quantity),
                    creditor_id=COALESCE($11, creditor_id), supplier_code=COALESCE($12, supplier_code),
                    expense_account_id=COALESCE($13, expense_account_id),
                    description=COALESCE($14, description), is_active=true, updated_at=now()
              WHERE id=$1`,
            [id, d.code, d.name, d.unitId, d.categoryId, d.method, d.fixedCost, d.minLevel,
              d.safeLevel, d.reorder, creditorId, d.supplierCode, accountId, d.description]);
          ctx.record('property.stock_item', id, 'update');
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const number = d.supplied || await ctx.seq('STOCK_ITEM_NUMBER');
        if (d.supplied) ctx.claimSequence('STOCK_ITEM_NUMBER', d.supplied);
        const newId = randomUUID();
        await ctx.c.query(
          `INSERT INTO property.stock_item
             (id, item_number, code, name, unit_id, category_id, valuation_method, fixed_cost,
              min_level, safe_level, reorder_quantity, creditor_id, supplier_code,
              expense_account_id, description, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,true)`,
          [newId, number, d.code, d.name, d.unitId, d.categoryId, d.method, d.fixedCost,
            d.minLevel, d.safeLevel, d.reorder, creditorId, d.supplierCode, accountId, d.description]);
        ctx.record('property.stock_item', newId, 'insert');
        out.push({ line: r.line, action: 'insert', id: newId, naturalKey: number.toLowerCase() });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE expense_account_id IS NULL AND category_id IS NULL)::int AS nowhere
           FROM property.stock_item WHERE is_active`)).rows[0];
      return {
        checks: [{
          key: 'stock.catalogue', label: 'The catalogue this load brings across',
          state: Number(r.nowhere) > 0 ? 'warn' : 'ok', count: Number(r.n),
          detail: Number(r.nowhere) > 0
            ? `${r.n} item(s) in the catalogue, and ${r.nowhere} of them have neither an expense account of their own nor a category to inherit one from, so an issue of those items has nowhere to post and refuses. Give them a category.`
            : `${r.n} item(s) in the catalogue. The quantities on the shelf come in through the Opening Stock file next, as movements rather than as figures.`,
        }],
      };
    },
  };
}

/* ---- 5.75  THE OPENING STOCK, which arrives as a MOVEMENT ---------------- */
function stockOnHand(): LoaderDefinition {
  return {
    key: 'stock_onhand', module: 'stores', label: 'Opening Stock on Hand', order: 5.75,
    table: 'property.stock_movement', dependsOn: ['stock_items', 'stock_locations'],
    naturalKey: {
      field: 'itemNumber', label: 'Item + Location',
      describe: 'One opening balance, for one item, at one location. Re-loading a corrected file replaces that opening movement rather than adding a second one, which would double the stock.',
    },
    guidance: 'What is actually on the shelf on the day you go live, item by item, store by store.\n\n'
      + 'THIS LOADS AS A MOVEMENT, NOT AS A QUANTITY, and that is the whole design of the module. Stock on hand in this product is a LEDGER: the quantity and value on the shelf are a cache of the movements and are rebuildable from them to the cent, and the Valuation screen reconciles the cache, the movement ledger and the inventory account in the general ledger three ways.\n\n'
      + 'A load that wrote the quantity straight onto the shelf would give you a store that is right on the day of go-live and unexplainable for ever after: the cache would not rebuild, and the Valuation screen would report a drift equal to your entire opening stock with no way to tell that from a real fault.\n\n'
      + 'SO EVERY ROW NEEDS A COST. A quantity with no cost is refused rather than taken as zero, because forty tonnes of road base worth nothing drags the average cost of everything already on the shelf down with it.',
    fields: [
      { code: 'itemNumber', label: 'Item Number', required: true, hint: 'Must already be loaded' },
      { code: 'locationCode', label: 'Location Code', required: true, hint: 'Must already be loaded' },
      { code: 'quantity', label: 'Quantity on Hand', required: true, kind: 'number' },
      { code: 'unitCost', label: 'Unit Cost', required: true, kind: 'money',
        hint: 'What it is carried at, per unit. Required: a quantity with no cost is refused rather than taken as zero.' },
      { code: 'bin', label: 'Bin or Shelf' },
      { code: 'countedOn', label: 'Counted On', kind: 'date', hint: 'When the stocktake behind this figure was taken' },
      { code: 'note', label: 'Note' },
    ],
    sample: ['S-10044', 'STORE', '184.5', '42.80', 'A-12', '30/06/2026', 'Opening stocktake'],

    prepare: async () => ({ items: new Map<string, string>(), locations: new Map<string, string>() }),

    validate: async (ctx: LoaderContext, row: MappedRow, prep: PrepareResult) => {
      const itemId = await resolveRef(ctx, prep.items,
        `SELECT id FROM property.stock_item WHERE lower(item_number)=$1 LIMIT 1`,
        ctx.cell(row, 'itemNumber'), 'stock item', 'the Stock Catalogue');
      const locationId = await resolveRef(ctx, prep.locations,
        `SELECT id FROM property.stock_location WHERE lower(code)=$1 LIMIT 1`,
        ctx.cell(row, 'locationCode'), 'stock location', 'Stores and Stock Locations');
      const quantity = numberCell(ctx, row, 'quantity', 'Quantity on Hand');
      if (quantity === null) throw new BadRequestException('Quantity on Hand is required.');
      if (quantity < 0) {
        throw new BadRequestException(
          'An opening quantity cannot be negative. A store cannot hold less than nothing, and a negative opening balance would make the first issue of this item price itself off a negative average.');
      }
      /* THE PRESENCE CHECK. `Number('')` is 0 and 0 passes "not negative",
         which is exactly how the stores receipt loader accepted a delivery
         worth nothing. */
      const unitCost = moneyCell(ctx, row, 'unitCost', 'Unit Cost');
      if (unitCost === null) {
        throw new BadRequestException(
          'Unit Cost is required on every row. A quantity with no cost is not stock worth nothing, it is stock whose cost nobody supplied, and loading it at zero drags the average cost of everything already on the shelf down with it.');
      }
      if (unitCost < 0) throw new BadRequestException('A unit cost cannot be negative.');
      return {
        line: row.line, naturalKey: `${itemId}|${locationId}`,
        data: {
          itemId, locationId, quantity, unitCost,
          bin: ctx.cell(row, 'bin') || null,
          countedOn: dateCell(ctx, row, 'countedOn', 'Counted On'),
          note: ctx.cell(row, 'note') || 'Opening stock at cutover',
        },
      };
    },

    /* The existing OPENING movement for this item and location, not any
       movement: a re-run must replace the opening balance and leave every
       receipt and issue since it alone. */
    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT u.key AS k, m.id FROM unnest($1::text[]) AS u(key)
           JOIN property.stock_movement m
             ON m.stock_item_id::text || '|' || m.location_id::text = u.key
            AND m.kind = 'opening'`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const value = Math.round(d.quantity * d.unitCost * 100) / 100;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.stock_movement
                SET movement_date=COALESCE($2, movement_date), quantity=$3, unit_cost=$4, value=$5, note=$6
              WHERE id=$1`, [id, d.countedOn, d.quantity, d.unitCost, value, d.note]);
          ctx.record('property.stock_movement', id, 'update');
          out.push({ line: r.line, action: 'update', id });
        } else {
          const newId = randomUUID();
          await ctx.c.query(
            `INSERT INTO property.stock_movement
               (id, stock_item_id, location_id, movement_date, kind, quantity, unit_cost, value, source, note)
             VALUES ($1,$2,$3,COALESCE($4, current_date),'opening',$5,$6,$7,'migration',$8)`,
            [newId, d.itemId, d.locationId, d.countedOn, d.quantity, d.unitCost, value, d.note]);
          ctx.record('property.stock_movement', newId, 'insert');
          out.push({ line: r.line, action: 'insert', id: newId, naturalKey: r.naturalKey! });
        }
        /* THE CACHE FOLLOWS THE LEDGER, recomputed from the movements for this
           item and location rather than set to the figure in the file. That is
           the same direction every other write in the stores module goes, and
           it is what makes the three-way reconciliation true on day one. */
        await ctx.c.query(`
          INSERT INTO property.stock_item_location
            (stock_item_id, location_id, bin, on_hand, value_on_hand, average_cost, last_cost,
             last_movement_at, last_counted_at)
          SELECT $1, $2, $3,
                 COALESCE(sum(m.quantity), 0),
                 COALESCE(sum(m.value), 0),
                 CASE WHEN COALESCE(sum(m.quantity), 0) > 0
                      THEN round(COALESCE(sum(m.value), 0) / sum(m.quantity), 4) ELSE 0 END,
                 $4, now(), $5::date
            FROM property.stock_movement m
           WHERE m.stock_item_id = $1 AND m.location_id = $2
          ON CONFLICT (stock_item_id, location_id) DO UPDATE
             SET bin = COALESCE(EXCLUDED.bin, property.stock_item_location.bin),
                 on_hand = EXCLUDED.on_hand,
                 value_on_hand = EXCLUDED.value_on_hand,
                 average_cost = EXCLUDED.average_cost,
                 last_cost = COALESCE(EXCLUDED.last_cost, property.stock_item_location.last_cost),
                 last_movement_at = now(),
                 last_counted_at = COALESCE(EXCLUDED.last_counted_at, property.stock_item_location.last_counted_at)`,
          [d.itemId, d.locationId, d.bin, d.unitCost, d.countedOn]);
      }
      return out;
    },

    /* THE THREE-WAY RECONCILIATION, ASSERTED AT CUTOVER rather than discovered
       at the first month end. The cache, the movement ledger and the inventory
       account in the general ledger are three independent answers to "what is
       the store worth", and the only day it is easy to make them agree is the
       day before anything has moved. */
    report: async (ctx) => {
      const r = (await ctx.c.query(`
        SELECT (SELECT COALESCE(sum(value_on_hand),0) FROM property.stock_item_location) AS cache,
               (SELECT COALESCE(sum(value),0) FROM property.stock_movement) AS ledger,
               (SELECT count(*)::int FROM property.stock_movement WHERE kind='opening') AS openings,
               /* gl_entry keeps a debit column and a credit column, not a
                  signed amount and a side. Inventory is an asset, so the
                  balance is debits less credits. */
               (SELECT COALESCE(sum(e.debit - e.credit),0)
                  FROM property.gl_entry e JOIN property.gl_account a ON a.id = e.account_id
                 WHERE a.code = '1500') AS gl`)).rows[0];
      const cache = Number(r.cache), ledger = Number(r.ledger), gl = Number(r.gl);
      const cacheDrift = Math.round((cache - ledger) * 100) / 100;
      const glDrift = Math.round((ledger - gl) * 100) / 100;
      const checks: any[] = [{
        key: 'stock.opening', label: 'The opening stock this load brings across',
        state: 'ok', count: Number(r.openings),
        detail: `${r.openings} opening balance(s), worth ${ledger.toFixed(2)} in total, loaded as MOVEMENTS so the shelf quantity is a cache of them and rebuildable from them to the cent.`,
      }, {
        key: 'stock.cacheTies', label: 'The shelf quantity ties to the movements',
        state: Math.abs(cacheDrift) > 0.01 ? 'fail' : 'ok',
        detail: Math.abs(cacheDrift) > 0.01
          ? `The quantity and value on the shelf come to ${cache.toFixed(2)} and the movement ledger comes to ${ledger.toFixed(2)}, a difference of ${cacheDrift.toFixed(2)}. The shelf figure is a cache of the movements, so a difference here is a fault in this module rather than anything a council did.`
          : `Both come to ${ledger.toFixed(2)}, so the shelf figure rebuilds from the movements exactly.`,
      }];
      /* The GL side is a WARNING and not a failure, because a council whose
         opening balances arrive through the trial balance has not posted this
         account yet, and the right answer then is to tell them the figure to
         post rather than to refuse their stock. */
      checks.push({
        key: 'stock.glTies', label: 'The store ties to the inventory account',
        state: Math.abs(glDrift) > 0.01 ? 'warn' : 'ok',
        detail: Math.abs(glDrift) > 0.01
          ? `The store is worth ${ledger.toFixed(2)} and account 1500 Stores Inventory carries ${gl.toFixed(2)}, a difference of ${glDrift.toFixed(2)}. If your opening trial balance has not been loaded yet, that is expected and this is the figure that should be on 1500 when it is. If it has, the two disagree and one of them is wrong: a movement ledger out from the general ledger means a journal was posted to that account from outside stores.`
          : `The store and account 1500 Stores Inventory both come to ${ledger.toFixed(2)}.`,
      });
      return { checks };
    },
  };
}

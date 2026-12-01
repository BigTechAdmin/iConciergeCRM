/* =============================================================================
 * COMMUNITY GRANTS, IN BULK (build 42, GRT-04).
 *
 * A council moving to iConciergeCRM part way through a grants year brings three
 * things with it: the standing programs, the rounds (the open one, and the past
 * ones its acquittal history points at), and the applications themselves, some
 * still in progress and most of them history. The staff screens under
 * Community Engagement are the primary way to set a round up; these templates
 * are for the council that already has it all in a spreadsheet.
 *
 *   6.80  cgrant_programs      property.cgrant_program
 *   6.81  cgrant_rounds        property.cgrant_round         needs programs
 *   6.82  cgrant_applications  property.cgrant_application   needs rounds
 *
 * An application names its organisation by name, and by ABN when it has one.
 * An organisation that is not yet in the stakeholder organisations register is
 * added to it, because a grant history that cannot load until somebody keys two
 * hundred community groups by hand is a history that does not get loaded.
 *
 * A loaded application is marked as migrated. It carries its outcome and the
 * amount awarded as recorded history; it does not raise a bill, an invoice or a
 * grant in the register, because the money was paid in the old system and its
 * ledger is loaded through the finance steps. An application loaded as a draft
 * or as submitted to an open round carries on in the normal way.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { ApplyOutcome, LoaderContext, LoaderDefinition, MappedRow } from './loader.types';
import { dateCell, lookupIndex, moneyCell, numberCell } from './loaders';

const ACCESS = ['public', 'invited', 'internal'] as const;
const ROUTES = ['delegate', 'council'] as const;
const ROUND_STATUS = ['draft', 'scheduled', 'open', 'closed', 'assessing', 'decided', 'finalised', 'cancelled'] as const;
const APP_STATUS = ['draft', 'submitted', 'withdrawn', 'ineligible', 'eligible', 'in_assessment', 'assessed', 'recommended', 'not_recommended', 'approved', 'declined', 'awarded', 'completed'] as const;
const ORG_TYPES = ['charity', 'school', 'religious', 'club', 'resident_group', 'community', 'business', 'government', 'other'] as const;

const fixedIndex = (values: readonly string[], source: string) => lookupIndex(values.map((v) => ({ id: v, code: v, label: v })), source);

function oneOf(raw: string, allowed: readonly string[], label: string, fallback?: string): string {
  if (!raw) {
    if (fallback !== undefined) return fallback;
    throw new BadRequestException(`${label} is required. The values it takes are: ${allowed.join(', ')}.`);
  }
  const v = raw.trim().toLowerCase().replace(/\s+/g, '_');
  const hit = allowed.find((a) => a === v);
  if (!hit) throw new BadRequestException(`"${raw}" is not one of the values ${label} takes. The list is: ${allowed.join(', ')}.`);
  return hit;
}
const code = (given: string, name: string) => (String(given || '').trim() || name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
const yes = (v: string) => /^(y|yes|true|1)$/i.test(v);

export function communityGrantLoaders(): LoaderDefinition[] {
  return [programs(), rounds(), applications()];
}

/* ---- 6.80  Programs -------------------------------------------------------- */
function programs(): LoaderDefinition {
  return {
    key: 'cgrant_programs', module: 'community', label: 'Community Grant Programs', order: 6.8, table: 'property.cgrant_program',
    naturalKey: { field: 'code', label: 'Program Code', describe: 'The council\'s own code for the grant program, kept. Rounds point at it.' },
    guidance: 'The standing grant schemes the council runs, such as Community Grants or Small Events Grants. Rounds are loaded in the next step and point at the program code.',
    fields: [
      { code: 'code', label: 'Program Code', hint: 'Yours, kept. Made from the name if blank.' },
      { code: 'name', label: 'Program Name', required: true },
      { code: 'description', label: 'Description' },
      { code: 'expenseAccount', label: 'Expense Account', hint: 'The GL account grants paid are charged to. Defaults to 5600.' },
    ],
    sample: ['CG', 'Community Grants', 'Annual grants for community groups', '5600'],
    validate: async (ctx: LoaderContext, row: MappedRow) => {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Program Name is required');
      const k = code(ctx.cell(row, 'code'), name);
      return { line: row.line, naturalKey: k.toLowerCase(), data: { code: k, name, description: ctx.cell(row, 'description') || null, account: ctx.cell(row, 'expenseAccount') || '5600' } };
    },
    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT u.key AS k, p.id FROM unnest($1::text[]) AS u(key) JOIN property.cgrant_program p ON lower(p.code)=u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },
    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data; const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(`UPDATE property.cgrant_program SET name=$2, description=COALESCE($3,description), expense_account_code=$4 WHERE id=$1`, [id, d.name, d.description, d.account]);
          ctx.record('property.cgrant_program', id, 'update'); out.push({ line: r.line, action: 'update', id }); continue;
        }
        const nid = randomUUID();
        await ctx.c.query(`INSERT INTO property.cgrant_program (id, code, name, description, expense_account_code) VALUES ($1,$2,$3,$4,$5)`, [nid, d.code, d.name, d.description, d.account]);
        ctx.record('property.cgrant_program', nid, 'insert'); out.push({ line: r.line, action: 'insert', id: nid, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 6.81  Rounds ---------------------------------------------------------- */
function rounds(): LoaderDefinition {
  return {
    key: 'cgrant_rounds', module: 'community', label: 'Community Grant Rounds', order: 6.81, table: 'property.cgrant_round', dependsOn: ['cgrant_programs'],
    naturalKey: { field: 'code', label: 'Round Code', describe: 'The council\'s own code for the round, kept. Applications point at it.' },
    guidance: 'One row for each call for applications, past or current.\n\n'
      + 'A CURRENT ROUND opens and closes by its dates once it is loaded as open or scheduled. Its criteria, panel and categories are set on the Grant Rounds screen, because they are a handful of rows a council decides rather than history it brings.\n\n'
      + 'A PAST ROUND is loaded as finalised, so the history it holds stays readable and nothing in it can be reopened.',
    fields: [
      { code: 'code', label: 'Round Code', hint: 'Yours, kept. Made from the name if blank.' },
      { code: 'programCode', label: 'Program Code', required: true },
      { code: 'name', label: 'Round Name', required: true },
      { code: 'description', label: 'Description' },
      { code: 'opensAt', label: 'Opens', kind: 'date', required: true },
      { code: 'closesAt', label: 'Closes', kind: 'date', required: true },
      { code: 'status', label: 'Status', kind: 'lookup', accepts: () => Promise.resolve(fixedIndex(ROUND_STATUS, 'the stages of a grant round')), hint: 'Defaults to finalised for a round that has closed, otherwise scheduled.' },
      { code: 'access', label: 'Open To', kind: 'lookup', accepts: () => Promise.resolve(fixedIndex(ACCESS, 'who may apply')), hint: 'public, invited or internal. Defaults to public.' },
      { code: 'totalBudget', label: 'Total Budget', kind: 'money' },
      { code: 'minRequest', label: 'Smallest Request', kind: 'money' },
      { code: 'maxRequest', label: 'Largest Request', kind: 'money' },
      { code: 'approvalRoute', label: 'Decided By', kind: 'lookup', accepts: () => Promise.resolve(fixedIndex(ROUTES, 'who decides the round')), hint: 'delegate or council. Defaults to delegate.' },
      { code: 'acquittalMonths', label: 'Acquittal Months', kind: 'number', hint: 'Months after the project ends. Defaults to 12.' },
    ],
    sample: ['CG2026', 'CG', 'Community Grants 2026', 'Grants of up to $5,000 for local groups', '01/02/2026', '31/03/2026', 'finalised', 'public', '50000', '500', '5000', 'council', '12'],
    validate: async (ctx: LoaderContext, row: MappedRow) => {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Round Name is required');
      const prog = ctx.cell(row, 'programCode');
      const p = (await ctx.c.query(`SELECT id FROM property.cgrant_program WHERE lower(code)=lower($1)`, [prog])).rows[0];
      if (!p) throw new BadRequestException(`There is no grant program with the code "${prog}". Load the programs first.`);
      const opens = dateCell(ctx, row, 'opensAt', 'Opens'), closes = dateCell(ctx, row, 'closesAt', 'Closes');
      if (!opens || !closes) throw new BadRequestException('Opens and Closes are both required.');
      if (closes < opens) throw new BadRequestException('The round closes before it opens.');
      const min = moneyCell(ctx, row, 'minRequest', 'Smallest Request'), max = moneyCell(ctx, row, 'maxRequest', 'Largest Request');
      if (min != null && max != null && min > max) throw new BadRequestException('The smallest request is more than the largest.');
      const past = new Date(`${closes}T23:59:59`) < new Date();
      const k = code(ctx.cell(row, 'code'), name);
      return { line: row.line, naturalKey: k.toLowerCase(), data: {
        code: k, programId: p.id, name, description: ctx.cell(row, 'description') || null, opens, closes,
        status: oneOf(ctx.cell(row, 'status'), ROUND_STATUS, 'Status', past ? 'finalised' : 'scheduled'),
        access: oneOf(ctx.cell(row, 'access'), ACCESS, 'Open To', 'public'),
        budget: moneyCell(ctx, row, 'totalBudget', 'Total Budget') ?? 0, min, max,
        route: oneOf(ctx.cell(row, 'approvalRoute'), ROUTES, 'Decided By', 'delegate'),
        acq: numberCell(ctx, row, 'acquittalMonths', 'Acquittal Months') ?? 12,
      } };
    },
    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT u.key AS k, x.id FROM unnest($1::text[]) AS u(key) JOIN property.cgrant_round x ON lower(x.code)=u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },
    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data; const id = existing.get(r.naturalKey!);
        const vals = [d.programId, d.name, d.description, `${d.opens}T00:00:00`, `${d.closes}T23:59:00`, d.status, d.access, d.budget, d.min, d.max, d.route, d.acq];
        if (id) {
          await ctx.c.query(`UPDATE property.cgrant_round SET program_id=$2, name=$3, description=COALESCE($4,description), opens_at=$5::timestamp AT TIME ZONE 'Australia/Sydney', closes_at=$6::timestamp AT TIME ZONE 'Australia/Sydney',
                               status=$7, access=$8, total_budget=$9, min_request=$10, max_request=$11, approval_route=$12, acquittal_months=$13 WHERE id=$1`, [id, ...vals]);
          ctx.record('property.cgrant_round', id, 'update'); out.push({ line: r.line, action: 'update', id }); continue;
        }
        const nid = randomUUID();
        await ctx.c.query(`INSERT INTO property.cgrant_round (id, code, program_id, name, description, opens_at, closes_at, status, access, total_budget, min_request, max_request, approval_route, acquittal_months)
                           VALUES ($1,$2,$3,$4,$5,$6::timestamp AT TIME ZONE 'Australia/Sydney',$7::timestamp AT TIME ZONE 'Australia/Sydney',$8,$9,$10,$11,$12,$13,$14)`, [nid, d.code, ...vals]);
        ctx.record('property.cgrant_round', nid, 'insert'); out.push({ line: r.line, action: 'insert', id: nid, naturalKey: r.naturalKey! });
      }
      return out;
    },
  };
}

/* ---- 6.82  Applications (in progress and history) -------------------------- */
function applications(): LoaderDefinition {
  return {
    key: 'cgrant_applications', module: 'community', label: 'Community Grant Applications', order: 6.82, table: 'property.cgrant_application', dependsOn: ['cgrant_rounds'],
    naturalKey: { field: 'reference', label: 'Application Reference', describe: 'The reference the applicant was given, kept. A blank one is minted as CG- and the next number.' },
    guidance: 'Every application, whether still in progress or long decided.\n\n'
      + 'THE ORGANISATION is matched on its ABN when the file gives one, otherwise on its name. One that is not yet in the organisations register is added.\n\n'
      + 'HISTORY IS RECORDED, NOT PAID AGAIN. The amount awarded is kept on the application. No bill, invoice or register grant is raised, because the money moved in the old system.',
    fields: [
      { code: 'reference', label: 'Application Reference' },
      { code: 'roundCode', label: 'Round Code', required: true },
      { code: 'organisation', label: 'Organisation Name', required: true },
      { code: 'abn', label: 'Organisation ABN' },
      { code: 'orgType', label: 'Organisation Kind', kind: 'lookup', accepts: () => Promise.resolve(fixedIndex(ORG_TYPES, 'the kinds of organisation')), hint: 'Used only when the organisation is added. Defaults to community.' },
      { code: 'projectTitle', label: 'Project Title', required: true },
      { code: 'summary', label: 'Summary' },
      { code: 'amountRequested', label: 'Amount Requested', kind: 'money' },
      { code: 'status', label: 'Status', kind: 'lookup', accepts: () => Promise.resolve(fixedIndex(APP_STATUS, 'the stages of an application')), hint: 'Defaults to submitted.' },
      { code: 'submittedOn', label: 'Submitted On', kind: 'date' },
      { code: 'amountAwarded', label: 'Amount Awarded', kind: 'money' },
      { code: 'decisionNote', label: 'Decision Note' },
      { code: 'inLga', label: 'In The Council Area', kind: 'boolean' },
    ],
    sample: ['CG-00012', 'CG2026', 'Riverside Junior Football Club', '51824753556', 'club', 'New goal posts', 'Two sets of junior goal posts', '4500', 'completed', '15/03/2026', '4000', 'Funded in part by council resolution 26/041', 'Y'],
    validate: async (ctx: LoaderContext, row: MappedRow) => {
      const rc = ctx.cell(row, 'roundCode');
      const rnd = (await ctx.c.query(`SELECT id FROM property.cgrant_round WHERE lower(code)=lower($1)`, [rc])).rows[0];
      if (!rnd) throw new BadRequestException(`There is no grant round with the code "${rc}". Load the rounds first.`);
      const org = ctx.cell(row, 'organisation'); const title = ctx.cell(row, 'projectTitle');
      if (!org) throw new BadRequestException('Organisation Name is required');
      if (!title) throw new BadRequestException('Project Title is required');
      const abn = ctx.cell(row, 'abn').replace(/\s/g, '') || null;
      if (abn && !/^\d{11}$/.test(abn)) throw new BadRequestException(`"${ctx.cell(row, 'abn')}" is not an 11 digit ABN.`);
      const status = oneOf(ctx.cell(row, 'status'), APP_STATUS, 'Status', 'submitted');
      const awarded = moneyCell(ctx, row, 'amountAwarded', 'Amount Awarded');
      if (awarded != null && !['approved', 'awarded', 'completed'].includes(status)) throw new BadRequestException('An amount awarded is given, but the status is not approved, awarded or completed.');
      const ref = ctx.cell(row, 'reference').toUpperCase();
      return { line: row.line, naturalKey: ref ? ref.toLowerCase() : null, data: {
        ref, roundId: rnd.id, org, abn, orgType: oneOf(ctx.cell(row, 'orgType'), ORG_TYPES, 'Organisation Kind', 'community'),
        title, summary: ctx.cell(row, 'summary') || null, requested: moneyCell(ctx, row, 'amountRequested', 'Amount Requested') ?? 0,
        status, submitted: dateCell(ctx, row, 'submittedOn', 'Submitted On'), awarded, note: ctx.cell(row, 'decisionNote') || null,
        inLga: ctx.cell(row, 'inLga') ? yes(ctx.cell(row, 'inLga')) : null,
      } };
    },
    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(`SELECT u.key AS k, a.id FROM unnest($1::text[]) AS u(key) JOIN property.cgrant_application a ON lower(a.reference)=u.key`, [keys]);
      return new Map((r.rows as any[]).map((x) => [x.k as string, x.id as string]));
    },
    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        let orgId = (await ctx.c.query(`SELECT id FROM property.community_organisation WHERE ($1::text IS NOT NULL AND abn=$1) OR ($1::text IS NULL AND lower(name)=lower($2)) ORDER BY created_at LIMIT 1`, [d.abn, d.org])).rows[0]?.id;
        if (!orgId) {
          orgId = randomUUID();
          await ctx.c.query(`INSERT INTO property.community_organisation (id, name, org_type, abn, in_lga, source) VALUES ($1,$2,$3,$4,$5,'migration')`, [orgId, d.org, d.orgType, d.abn, d.inLga]);
          ctx.record('property.community_organisation', orgId, 'insert');
        }
        const id = r.naturalKey ? existing.get(r.naturalKey) : undefined;
        const decision = d.awarded != null ? 'approved' : ['declined', 'not_recommended'].includes(d.status) ? 'declined' : null;
        if (id) {
          await ctx.c.query(`UPDATE property.cgrant_application SET round_id=$2, organisation_id=$3, project_title=$4, summary=COALESCE($5,summary), amount_requested=$6, status=$7,
                               submitted_at=COALESCE($8::date, submitted_at), awarded_amount=$9, decision=COALESCE($10,decision), decision_note=COALESCE($11,decision_note) WHERE id=$1`,
            [id, d.roundId, orgId, d.title, d.summary, d.requested, d.status, d.submitted, d.awarded, decision, d.note]);
          ctx.record('property.cgrant_application', id, 'update'); out.push({ line: r.line, action: 'update', id }); continue;
        }
        const ref = d.ref || (await ctx.c.query(`SELECT meta.next_ref('seq_cgrant_application','CG-',5) AS r`)).rows[0].r;
        const nid = randomUUID();
        await ctx.c.query(`INSERT INTO property.cgrant_application (id, reference, round_id, organisation_id, project_title, summary, amount_requested, status, submitted_at, awarded_amount, decision, decision_note, channel)
                           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,$11,$12,'migrated')`,
          [nid, ref, d.roundId, orgId, d.title, d.summary, d.requested, d.status, d.submitted, d.awarded, decision, d.note]);
        await ctx.c.query(`INSERT INTO property.cgrant_event (application_id, kind, note) VALUES ($1,'migrated','Loaded from the previous system')`, [nid]);
        ctx.record('property.cgrant_application', nid, 'insert'); out.push({ line: r.line, action: 'insert', id: nid, naturalKey: ref.toLowerCase() });
      }
      return out;
    },
    /* A reference supplied in the file pushes the generator past it, so the next
     * application started in the app never collides with a migrated one. */
    finalize: async (ctx) => {
      await ctx.c.query(`SELECT setval('meta.seq_cgrant_application', GREATEST((SELECT last_value FROM meta.seq_cgrant_application),
                           COALESCE((SELECT max(substring(reference FROM '^CG-(\\d+)$')::bigint) FROM property.cgrant_application), 0), 1))`);
      return null;
    },
  };
}

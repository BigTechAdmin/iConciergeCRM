/* =============================================================================
 * loaders.ledger50.ts (build 50, Changes v13)
 *
 *   1.01  Cost Centres        property.gl_cost_centre   the first part of the account number
 *   1.02  Projects            property.gl_project       the third part
 *   1.03  Sub Projects        property.gl_sub_project   the fourth part, under its project
 *   1.56  Property and Parcel Links   property.property_parcel   which properties each parcel belongs to
 *   1.75  Parcel Owners       property.property_role    who owns each parcel
 *
 * The account number is Cost Centre-Natural Account-Project-Sub Project, each
 * four digits. The natural accounts are the Chart of Accounts step; these are
 * the other three parts, loaded straight after it so that everything coded to
 * the ledger afterwards (budgets, orders, history) can name all four.
 *
 * The land has three relationships a council's old system holds as three
 * lists, and they are loaded as three files so each can be checked on its own:
 * the parcels (Parcels and Titles), which property each parcel belongs to (a
 * parcel can sit in more than one property, a property can be several parcels),
 * and who owns each parcel.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import type { ApplyOutcome, LoaderDefinition, MappedRow } from './loader.types';
import { lookupIndex, numberCell, resolveLookup } from './loaders';
import { findParcelOf } from './loaders.parcels';

const four = (raw: string, what: string): string => {
  const v = String(raw ?? '').trim();
  if (!/^[0-9]{1,4}$/.test(v) || Number(v) === 0) throw new BadRequestException(`${what} "${raw}" is not a code from 0001 to 9999.`);
  return v.padStart(4, '0');
};
const yes = (raw: string, dflt: boolean) => { const v = String(raw ?? '').trim().toLowerCase(); return v ? ['y', 'yes', 'true', '1', 't'].includes(v) : dflt; };

function costCentres(): LoaderDefinition {
  return {
    key: 'cost_centres', module: 'finance', label: 'Cost Centres', order: 1.01,
    table: 'property.gl_cost_centre', keyColumn: 'code',
    naturalKey: { field: 'code', label: 'Cost Centre Code', describe: 'The first part of the account number, four digits. Re-loading the file updates each cost centre rather than adding it twice.' },
    guidance: 'The first part of every account number (Cost Centre-Natural Account-Project-Sub Project). Codes are four digits. Give the Org Structure unit each one belongs to, by its code, so its manager prepares and watches its budget; load the Org Structure first if you want to link them now, or link them later in Budgets, Responsibility. A code your old system wrote in letters is renumbered here: keep the old code in Legacy Code so reports can still find it.',
    fields: [
      { code: 'code', label: 'Cost Centre Code', required: true, hint: 'Four digits, 0001 to 9999' },
      { code: 'name', label: 'Name', required: true },
      { code: 'parentCode', label: 'Parent Cost Centre', hint: 'The code of the cost centre it rolls up into. Load parents first, or on an earlier row.' },
      { code: 'level', label: 'Level', hint: 'directorate, service_area or cost_centre. Blank is cost_centre.' },
      { code: 'orgUnit', label: 'Org Structure Unit', hint: 'The unit code (People & Payroll, Org Structure)' },
      { code: 'responsibleUser', label: 'Responsible Officer', hint: 'Their username' },
      { code: 'legacyCode', label: 'Legacy Code', hint: 'The code in your old system, if it was different' },
      { code: 'isActive', label: 'In Use', kind: 'boolean', hint: 'Blank is in use' },
    ],
    sample: ['1100', 'Roads and drainage', '1000', 'cost_centre', 'U-INF', 'jsmith', 'TRANS', 'Y'],
    async validate(ctx, row) {
      const code = four(ctx.cell(row, 'code'), 'Cost Centre Code');
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Give the cost centre a name.');
      const level = ctx.cell(row, 'level') || 'cost_centre';
      if (!['directorate', 'service_area', 'cost_centre'].includes(level)) throw new BadRequestException(`Level "${level}" is not directorate, service_area or cost_centre.`);
      let parentId: string | null = null;
      const pc = ctx.cell(row, 'parentCode');
      if (pc) {
        parentId = (await ctx.c.query(`SELECT id FROM property.gl_cost_centre WHERE code=$1 OR legacy_code=$2`, [pc.padStart(4, '0'), pc])).rows[0]?.id || null;
        if (!parentId) throw new BadRequestException(`Parent cost centre ${pc} is not loaded yet. Put it on an earlier row.`);
      }
      let orgUnitId: string | null = null;
      const ou = ctx.cell(row, 'orgUnit');
      if (ou) {
        orgUnitId = (await ctx.c.query(`SELECT id FROM property.org_unit WHERE code=$1 OR lower(name)=lower($1) ORDER BY (code=$1) DESC LIMIT 1`, [ou])).rows[0]?.id || null;
        if (!orgUnitId) throw new BadRequestException(`There is no Org Structure unit "${ou}".`);
      }
      let userId: string | null = null;
      const u = ctx.cell(row, 'responsibleUser');
      if (u) {
        userId = (await ctx.c.query(`SELECT id FROM platform.app_user WHERE lower(username)=lower($1)`, [u])).rows[0]?.id || null;
        if (!userId) throw new BadRequestException(`There is no sign-in "${u}".`);
      }
      return { line: row.line, naturalKey: code, data: { code, name, level, parentId, orgUnitId, userId, legacy: ctx.cell(row, 'legacyCode') || null, active: yes(ctx.cell(row, 'isActive'), true) } };
    },
    findExisting: async (ctx, keys) => new Map((await ctx.c.query(`SELECT id, code FROM property.gl_cost_centre WHERE code = ANY($1::text[])`, [keys])).rows.map((r: any) => [r.code, r.id])),
    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data; const id = existing.get(r.naturalKey!);
        if (id) {
          const before = (await ctx.c.query(`SELECT name, level, parent_id, org_unit_id, responsible_user_id, legacy_code, is_active FROM property.gl_cost_centre WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(`UPDATE property.gl_cost_centre SET name=$2, level=$3, parent_id=COALESCE($4, parent_id), org_unit_id=COALESCE($5, org_unit_id), responsible_user_id=COALESCE($6, responsible_user_id),
                               legacy_code=COALESCE($7, legacy_code), is_active=$8 WHERE id=$1`, [id, d.name, d.level, d.parentId, d.orgUnitId, d.userId, d.legacy, d.active]);
          ctx.record('property.gl_cost_centre', id, 'update', before);
          out.push({ line: r.line, action: 'update', id }); continue;
        }
        const nid = (await ctx.c.query(`INSERT INTO property.gl_cost_centre (code, name, kind, level, parent_id, org_unit_id, responsible_user_id, legacy_code, is_active, sort_order)
                                        VALUES ($1,$2,'function',$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [d.code, d.name, d.level, d.parentId, d.orgUnitId, d.userId, d.legacy, d.active, Number(d.code)])).rows[0].id;
        ctx.record('property.gl_cost_centre', nid, 'insert'); existing.set(d.code, nid);
        out.push({ line: r.line, action: 'insert', id: nid });
      }
      return out;
    },
  };
}

function projects(): LoaderDefinition {
  return {
    key: 'gl_projects', module: 'finance', label: 'Projects', order: 1.02, dependsOn: ['cost_centres'],
    table: 'property.gl_project', keyColumn: 'code',
    naturalKey: { field: 'code', label: 'Project Code', describe: 'The third part of the account number, four digits. 0000 means no project and is not loaded. Re-loading the file updates each project.' },
    guidance: 'A project collects cost and income across cost centres and accounts: a capital work, a grant-funded program, an event. Large infrastructure projects are split into sub projects at the next step (stages, packages or assets). Link a project to its job or its entry in the infrastructure program where it has one.',
    fields: [
      { code: 'code', label: 'Project Code', required: true, hint: 'Four digits, 0001 to 9999' },
      { code: 'name', label: 'Name', required: true },
      { code: 'kind', label: 'Kind', hint: 'operating, capital, grant or program. Blank is operating.' },
      { code: 'costCentre', label: 'Cost Centre', hint: 'The cost centre that owns it, by code' },
      { code: 'jobNumber', label: 'Job Number', hint: 'Its job in job costing, if it has one' },
      { code: 'infrastructureProject', label: 'Infrastructure Program Code', hint: 'Its entry in the infrastructure program, by code' },
      { code: 'responsibleUser', label: 'Project Manager', hint: 'Their username' },
      { code: 'approvedBudget', label: 'Approved Budget', kind: 'money', hint: 'The whole-of-life budget' },
      { code: 'startDate', label: 'Start Date', kind: 'date' },
      { code: 'endDate', label: 'End Date', kind: 'date' },
      { code: 'status', label: 'Status', hint: 'proposed, active, complete or closed. Blank is active.' },
      { code: 'legacyCode', label: 'Legacy Code' },
    ],
    sample: ['0101', 'Main Street upgrade', 'capital', '1100', '', '', 'jsmith', '2400000', '01/07/2026', '30/06/2028', 'active', 'CW-17'],
    async validate(ctx, row) {
      const code = four(ctx.cell(row, 'code'), 'Project Code');
      const name = ctx.cell(row, 'name'); if (!name) throw new BadRequestException('Give the project a name.');
      const kind = ctx.cell(row, 'kind') || 'operating';
      if (!['operating', 'capital', 'grant', 'program'].includes(kind)) throw new BadRequestException(`Kind "${kind}" is not operating, capital, grant or program.`);
      const status = ctx.cell(row, 'status') || 'active';
      if (!['proposed', 'active', 'complete', 'closed'].includes(status)) throw new BadRequestException(`Status "${status}" is not proposed, active, complete or closed.`);
      const ref = async (sql: string, v: string, what: string) => { if (!v) return null; const id = (await ctx.c.query(sql, [v])).rows[0]?.id; if (!id) throw new BadRequestException(`${what} "${v}" is not loaded.`); return id; };
      const date = (f: string) => { const v = ctx.cell(row, f); if (!v) return null; const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v; throw new BadRequestException(`"${v}" is not a date.`); };
      return { line: row.line, naturalKey: code, data: {
        code, name, kind, status,
        cc: await ref(`SELECT id FROM property.gl_cost_centre WHERE code=lpad($1,4,'0') OR legacy_code=$1`, ctx.cell(row, 'costCentre'), 'Cost centre'),
        job: await ref(`SELECT id FROM property.job WHERE job_number=$1`, ctx.cell(row, 'jobNumber'), 'Job'),
        ip: await ref(`SELECT id FROM property.infrastructure_project WHERE code=$1`, ctx.cell(row, 'infrastructureProject'), 'Infrastructure program entry'),
        user: await ref(`SELECT id FROM platform.app_user WHERE lower(username)=lower($1)`, ctx.cell(row, 'responsibleUser'), 'Sign-in'),
        budget: numberCell(ctx, row, 'approvedBudget', 'Approved Budget'), start: date('startDate'), end: date('endDate'), legacy: ctx.cell(row, 'legacyCode') || null,
      } };
    },
    findExisting: async (ctx, keys) => new Map((await ctx.c.query(`SELECT id, code FROM property.gl_project WHERE code = ANY($1::text[])`, [keys])).rows.map((r: any) => [r.code, r.id])),
    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data; const id = existing.get(r.naturalKey!);
        const vals = [d.name, d.kind, d.cc, d.ip, d.job, d.user, d.budget, d.start, d.end, d.status, d.status !== 'closed', d.legacy];
        if (id) {
          const before = (await ctx.c.query(`SELECT name, kind, cost_centre_id, infrastructure_project_id, job_id, responsible_user_id, approved_budget, start_date, end_date, status, is_active, legacy_code FROM property.gl_project WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(`UPDATE property.gl_project SET name=$2, kind=$3, cost_centre_id=$4, infrastructure_project_id=$5, job_id=$6, responsible_user_id=$7, approved_budget=$8, start_date=$9, end_date=$10, status=$11, is_active=$12, legacy_code=$13, updated_at=now() WHERE id=$1`, [id, ...vals]);
          ctx.record('property.gl_project', id, 'update', before);
          out.push({ line: r.line, action: 'update', id }); continue;
        }
        const nid = (await ctx.c.query(`INSERT INTO property.gl_project (code, name, kind, cost_centre_id, infrastructure_project_id, job_id, responsible_user_id, approved_budget, start_date, end_date, status, is_active, legacy_code, created_by)
                                        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`, [d.code, ...vals, ctx.userId])).rows[0].id;
        ctx.record('property.gl_project', nid, 'insert'); existing.set(d.code, nid);
        out.push({ line: r.line, action: 'insert', id: nid });
      }
      return out;
    },
  };
}

function subProjects(): LoaderDefinition {
  return {
    key: 'gl_sub_projects', module: 'finance', label: 'Sub Projects', order: 1.03, dependsOn: ['gl_projects'],
    table: 'property.gl_sub_project',
    naturalKey: { field: 'projectCode', label: 'Project Code + Sub Project Code', describe: 'The fourth part of the account number, four digits, unique within its project. Re-loading the file updates each sub project.' },
    guidance: 'The stages, packages or assets a project is costed in: design, construction and handover; or each bridge in a bridge program. A sub project belongs to one project.',
    fields: [
      { code: 'projectCode', label: 'Project Code', required: true },
      { code: 'code', label: 'Sub Project Code', required: true, hint: 'Four digits, 0001 to 9999' },
      { code: 'name', label: 'Name', required: true },
      { code: 'kind', label: 'Kind', hint: 'stage, package, asset, activity or funding. Blank is stage.' },
      { code: 'approvedBudget', label: 'Approved Budget', kind: 'money' },
      { code: 'isActive', label: 'Open to costs', kind: 'boolean', hint: 'Blank is open' },
    ],
    sample: ['0101', '0001', 'Design and approvals', 'stage', '180000', 'Y'],
    async validate(ctx, row) {
      const pc = four(ctx.cell(row, 'projectCode'), 'Project Code');
      const code = four(ctx.cell(row, 'code'), 'Sub Project Code');
      const name = ctx.cell(row, 'name'); if (!name) throw new BadRequestException('Give the sub project a name.');
      const kind = ctx.cell(row, 'kind') || 'stage';
      if (!['stage', 'package', 'asset', 'activity', 'funding'].includes(kind)) throw new BadRequestException(`Kind "${kind}" is not stage, package, asset, activity or funding.`);
      const projectId = (await ctx.c.query(`SELECT id FROM property.gl_project WHERE code=$1`, [pc])).rows[0]?.id;
      if (!projectId) throw new BadRequestException(`Project ${pc} is not loaded. Load Projects first.`);
      return { line: row.line, naturalKey: `${pc}-${code}`, data: { projectId, code, name, kind, budget: numberCell(ctx, row, 'approvedBudget', 'Approved Budget'), active: yes(ctx.cell(row, 'isActive'), true) } };
    },
    findExisting: async (ctx, keys) => new Map((await ctx.c.query(`SELECT s.id, p.code || '-' || s.code AS k FROM property.gl_sub_project s JOIN property.gl_project p ON p.id=s.project_id WHERE p.code || '-' || s.code = ANY($1::text[])`, [keys])).rows.map((r: any) => [r.k, r.id])),
    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data; const id = existing.get(r.naturalKey!);
        if (id) {
          const before = (await ctx.c.query(`SELECT name, kind, approved_budget, is_active FROM property.gl_sub_project WHERE id=$1`, [id])).rows[0];
          await ctx.c.query(`UPDATE property.gl_sub_project SET name=$2, kind=$3, approved_budget=$4, is_active=$5 WHERE id=$1`, [id, d.name, d.kind, d.budget, d.active]);
          ctx.record('property.gl_sub_project', id, 'update', before);
          out.push({ line: r.line, action: 'update', id }); continue;
        }
        const nid = (await ctx.c.query(`INSERT INTO property.gl_sub_project (project_id, code, name, kind, approved_budget, is_active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [d.projectId, d.code, d.name, d.kind, d.budget, d.active])).rows[0].id;
        ctx.record('property.gl_sub_project', nid, 'insert'); existing.set(r.naturalKey!, nid);
        out.push({ line: r.line, action: 'insert', id: nid });
      }
      return out;
    },
  };
}

const RELATIONSHIPS = ['primary', 'associated'];
function propertyParcelLinks(): LoaderDefinition {
  return {
    key: 'property_parcel_links', module: 'property', label: 'Property and Parcel Links', order: 1.56, dependsOn: ['property', 'parcels'],
    naturalKey: { field: 'propertyNumber', label: 'Property Number + Parcel Number', describe: 'One parcel in one property. Re-loading the file changes the relationship rather than linking the parcel twice.' },
    guidance: 'Which properties each parcel belongs to, where your old system keeps that as its own list. A property made of three lots has three rows; a lot shared by two properties (a battle-axe handle, say) has a row for each. The first parcel of a property is its primary parcel unless you say otherwise. Parcels and Titles already links each parcel to the property on its row; this file adds the others.',
    fields: [
      { code: 'propertyNumber', label: 'Property Number', required: true },
      { code: 'parcelNumber', label: 'Parcel Number', required: true, hint: 'The parcel number, or its title as it reads (for example Lot 12 DP 758394)', aliases: ['parcel', 'title'] },
      { code: 'relationship', label: 'Relationship', kind: 'lookup', hint: 'primary or associated. Blank is primary for the first parcel of a property, associated after it.',
        accepts: async () => lookupIndex(RELATIONSHIPS.map((r) => ({ id: r, code: r, label: r })), 'primary or associated') },
    ],
    sample: ['P100001', 'Lot 12 DP 758394', 'primary'],
    prepare: async () => ({ rel: lookupIndex(RELATIONSHIPS.map((r) => ({ id: r, code: r, label: r })), 'primary or associated') }),
    async validate(ctx, row, prep) {
      const pnum = ctx.cell(row, 'propertyNumber');
      const propertyId = (await ctx.c.query(`SELECT id FROM property.property WHERE property_number=$1`, [pnum])).rows[0]?.id;
      if (!propertyId) throw new BadRequestException(`Property ${pnum} is not in the register. Load Properties first.`);
      const raw = ctx.cell(row, 'parcelNumber');
      let parcel = (await ctx.c.query(`SELECT id, parcel_number FROM property.parcel WHERE parcel_number=$1 OR lpi_lot_id=$1 OR formatted_title=$1 LIMIT 2`, [raw])).rows;
      if (!parcel.length) { const p = await findParcelOf(ctx, propertyId, raw).catch(() => null); if (p) parcel = [{ id: p.id, parcel_number: p.number }]; }
      if (!parcel.length) throw new BadRequestException(`There is no parcel "${raw}". Load Parcels and Titles first.`);
      if (parcel.length > 1) throw new BadRequestException(`"${raw}" matches more than one parcel: give its parcel number.`);
      const rel = resolveLookup(prep.rel, ctx.cell(row, 'relationship'), 'Relationship') as string | null;
      return { line: row.line, naturalKey: `${propertyId}|${parcel[0].id}`, data: { propertyId, parcelId: parcel[0].id, rel } };
    },
    findExisting: async (ctx, keys) => {
      const out = new Map<string, string>();
      for (const k of keys) {
        const [p, q] = k.split('|');
        const r = await ctx.c.query(`SELECT relationship FROM property.property_parcel WHERE property_id=$1 AND parcel_id=$2`, [p, q]);
        if (r.rowCount) out.set(k, k);
      }
      return out;
    },
    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        if (existing.has(r.naturalKey!)) {
          if (d.rel) await ctx.c.query(`UPDATE property.property_parcel SET relationship=$3 WHERE property_id=$1 AND parcel_id=$2`, [d.propertyId, d.parcelId, d.rel]);
          out.push({ line: r.line, action: d.rel ? 'update' : 'skip', id: null, note: d.rel ? undefined : 'Already linked' });
          continue;
        }
        await ctx.c.query(`INSERT INTO property.property_parcel (property_id, parcel_id, relationship)
                           VALUES ($1,$2,COALESCE($3, CASE WHEN EXISTS (SELECT 1 FROM property.property_parcel WHERE property_id=$1) THEN 'associated' ELSE 'primary' END))`, [d.propertyId, d.parcelId, d.rel]);
        existing.set(r.naturalKey!, r.naturalKey!);
        out.push({ line: r.line, action: 'insert', id: null });
      }
      return out;
    },
    revert: { blocked: 'A property and parcel link has no record of its own to undo. Unlink the parcel on the property, under Properties, Parcels.' },
  };
}

/** Who owns each parcel: the Property Ownership file, keyed by the parcel. */
export function parcelOwners(ownership: LoaderDefinition): LoaderDefinition {
  const carried = ownership.fields.filter((f) => !['propertyNumber', 'parcel'].includes(f.code));
  const toOwnership = async (ctx: any, row: MappedRow): Promise<MappedRow> => {
    const raw = ctx.cell(row, 'parcelNumber');
    if (!raw) throw new BadRequestException('Give the parcel number, or its title as it reads.');
    const hits = (await ctx.c.query(
      `SELECT pa.parcel_number, pr.property_number,
              (SELECT count(*) FROM property.property_parcel x WHERE x.parcel_id = pa.id)::int AS n
         FROM property.parcel pa
         JOIN property.property_parcel pp ON pp.parcel_id = pa.id
         JOIN property.property pr ON pr.id = pp.property_id
        WHERE pa.parcel_number=$1 OR pa.lpi_lot_id=$1 OR pa.formatted_title=$1
        ORDER BY (pp.relationship = 'primary') DESC LIMIT 1`, [raw])).rows[0];
    const given = ctx.cell(row, 'propertyNumber');
    if (!hits && !given) throw new BadRequestException(`There is no parcel "${raw}" linked to a property. Load Parcels and Titles, and Property and Parcel Links, first.`);
    return { ...row, cells: { ...row.cells, propertyNumber: given || hits.property_number, parcel: hits?.parcel_number || raw } };
  };
  return {
    ...ownership,
    key: 'parcel_owners', label: 'Parcel Owners', order: 1.75, dependsOn: ['parcels', 'customer'],
    table: ownership.table,
    naturalKey: { field: 'parcelNumber', label: 'Parcel + Customer + Role', describe: 'One person\'s ownership of one parcel. Re-loading the file updates it rather than adding the owner twice.' },
    guidance: 'Who owns each parcel, where your old system holds ownership against the title rather than the property. Give the parcel (its number, or its title as it reads) and the customer. The ownership is recorded against the property the parcel belongs to, for that parcel, so the rate notice, the owner\'s portal and the certificates all see it. For a parcel shared by two properties give the Property Number as well.',
    fields: [
      { code: 'parcelNumber', label: 'Parcel Number', required: true, aliases: ['parcel', 'title'], hint: 'The parcel number, or its title as it reads' },
      { code: 'propertyNumber', label: 'Property Number', hint: 'Only for a parcel that belongs to more than one property' },
      ...carried,
    ],
    sample: undefined,
    async validate(ctx, row, prep) { return ownership.validate(ctx, await toOwnership(ctx, row), prep); },
  };
}

export function ledgerAndLandLoaders(): LoaderDefinition[] {
  return [costCentres(), projects(), subProjects(), propertyParcelLinks()];
}

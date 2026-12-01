import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { SrService } from '../servicerequests/sr.service';
import { environment } from '../config/environment';

/* =============================================================================
 * CONFIGURATION PROMOTION BETWEEN ENVIRONMENTS (build 33, CRM compliance pack
 * item 18)
 *
 * An administrator exports a package of the council's configuration from one
 * environment (test, say) and imports it into another (production). Before
 * anything changes the screen shows what would be added, changed and left
 * alone. The import is all or nothing: one transaction. It is recorded with
 * who exported it and from where, and who imported it, with every row as it
 * was before, so it can be reversed.
 *
 * Items are matched by code, never by internal id. Where a table has no code,
 * its natural key is used instead (a calendar and a knowledge category by name,
 * a service level policy by request type and priority, a routing rule by
 * request type, match and value), and every reference inside an item is
 * carried as the other item's code. Statuses, the organisation structure, fee
 * structures and zone layers are not carried: they must already exist, and an
 * item that points at one that does not is reported and stops the import.
 *
 * The preview is the import itself, run in a transaction that is then rolled
 * back, so what it says is exactly what applying would do.
 * ===========================================================================*/
type Ref = { table: string; code: string; where?: string };
type Field = { name: string; col: string; ref?: Ref; json?: boolean };
type Section = { key: string; label: string; table: string; fields: Field[]; keyFields: string[]; singleton?: boolean; activeCol?: string; order?: string; noId?: boolean };

const UNIT: Ref = { table: 'property.sr_org_unit', code: 'code' };
const TYPE: Ref = { table: 'property.sr_request_type', code: 'code' };
const TEAM: Ref = { table: 'property.sr_action_group', code: 'code' };
const f = (name: string, col = name, ref?: Ref, json = false): Field => ({ name, col, ref, json });

export const SECTIONS: Section[] = [
  { key: 'teams', label: 'Teams', table: 'property.sr_action_group', keyFields: ['code'], activeCol: 'is_active',
    fields: [f('code'), f('name'), f('email'), f('is_active'), f('sort_order'), f('assignment_method'), f('weight_by_priority'), f('rejection_return'), f('org_unit', 'org_unit_id', UNIT)] },
  { key: 'categories', label: 'Request categories', table: 'property.sr_category', keyFields: ['code'], activeCol: 'is_active',
    fields: [f('code'), f('name'), f('is_active'), f('sort_order')] },
  { key: 'workflows', label: 'Workflows', table: 'property.sr_workflow', keyFields: ['family_code'], fields: [] },
  { key: 'request_types', label: 'Request types', table: 'property.sr_request_type', keyFields: ['code'], activeCol: 'is_active',
    fields: [f('code'), f('name'), f('public_description'), f('synonyms'), f('fee_amount'), f('response_minutes'), f('sla_minutes'), f('expiry_date'),
      f('responsible_email'), f('actioning_officer_email'), f('is_possible_claim'), f('is_possible_hazard'), f('is_active'), f('sort_order'), f('overview'),
      f('information_required'), f('action_by_council'), f('immediate_action'), f('customer_instructions'), f('icon'), f('sla_editable'), f('is_public'),
      f('available_from'), f('location_mode'), f('duplicate_window_days'), f('kind'), f('show_as_referral'),
      f('category', 'category_id', { table: 'property.sr_category', code: 'code' }), f('team', 'action_group_id', TEAM), f('org_unit', 'org_unit_id', UNIT),
      f('division', 'division_id', UNIT), f('section', 'section_id', UNIT), f('fee_structure', 'fee_structure_id', { table: 'property.fee_structure', code: 'code' }),
      f('vendor', 'vendor_id', { table: 'property.sr_vendor', code: 'code' }), f('workflow', 'workflow_id', { table: 'property.sr_workflow', code: 'family_code', where: `state='published'` })] },
  { key: 'fields', label: 'Form fields', table: 'property.sr_type_field', keyFields: ['type', 'field_key'], order: 'seq',
    fields: [f('type', 'type_id', TYPE), f('field_key'), f('seq'), f('label'), f('field_type'), f('options'), f('is_required'), f('help_text'), f('show_public')] },
  { key: 'calendars', label: 'Business hours calendars', table: 'property.sla_calendar', keyFields: ['name'],
    fields: [f('name'), f('is_default'), f('notes')] },
  { key: 'calendar_hours', label: 'Calendar opening hours', table: 'property.sla_calendar_hours', keyFields: ['calendar', 'isodow'], noId: true,
    fields: [f('calendar', 'calendar_id', { table: 'property.sla_calendar', code: 'name' }), f('isodow'), f('opens'), f('closes')] },
  { key: 'closures', label: 'Calendar closure days', table: 'property.sla_closure', keyFields: ['calendar', 'closure_date'],
    fields: [f('calendar', 'calendar_id', { table: 'property.sla_calendar', code: 'name' }), f('closure_date'), f('name')] },
  { key: 'sla_policies', label: 'Service level policies', table: 'property.sr_sla_policy', keyFields: ['type', 'priority'], activeCol: 'is_active',
    fields: [f('type', 'type_id', TYPE), f('priority'), f('calendar', 'calendar_id', { table: 'property.sla_calendar', code: 'name' }), f('response_amount'), f('response_unit'),
      f('resolution_amount'), f('resolution_unit'), f('is_active'), f('notes')] },
  { key: 'escalation_rules', label: 'Escalation rules', table: 'property.sr_sla_escalation_rule', keyFields: ['name'], activeCol: 'is_active',
    fields: [f('name'), f('type', 'type_id', TYPE), f('team', 'action_group_id', TEAM), f('org_unit', 'org_unit_id', UNIT), f('warn_percent'), f('warn_officer'),
      f('leader_emails'), f('manager_emails'), f('escalate_after_hours'), f('raise_priority'), f('is_active')] },
  { key: 'routing', label: 'Location routing', table: 'property.sr_routing_rule', keyFields: ['type', 'match_kind', 'layer', 'match_value'], activeCol: 'is_active',
    fields: [f('type', 'type_id', TYPE), f('match_kind'), f('layer', 'layer_id', { table: 'property.sr_zone_layer', code: 'code' }), f('match_value'),
      f('team', 'action_group_id', TEAM), f('officer', 'officer_user_id', { table: 'platform.app_user', code: 'username' }), f('rule_order'), f('is_active')] },
  { key: 'message_templates', label: 'Notification templates', table: 'platform.message_template', keyFields: ['event_key'], activeCol: 'is_active',
    fields: [f('event_key'), f('name'), f('subject'), f('blocks', 'blocks', undefined, true), f('short_text'), f('is_active'), f('notes')] },
  { key: 'letter_templates', label: 'Letter templates', table: 'property.letter_template', keyFields: ['code'], activeCol: 'is_active',
    fields: [f('code'), f('name'), f('entity'), f('purpose'), f('subject'), f('body_html'), f('is_locked'), f('is_active')] },
  { key: 'survey_settings', label: 'Customer survey settings', table: 'property.sr_survey_settings', keyFields: ['id'], singleton: true,
    fields: [f('id'), f('is_enabled'), f('sample_percent'), f('delay_minutes'), f('expires_days'), f('low_score'), f('followup_days'), f('intro')] },
  { key: 'survey_questions', label: 'Customer survey questions', table: 'property.sr_survey_question', keyFields: ['code'], activeCol: 'is_active',
    fields: [f('code'), f('label'), f('kind'), f('is_required'), f('is_active'), f('sort_order')] },
  { key: 'kb_categories', label: 'Knowledge categories', table: 'property.kb_category', keyFields: ['name'], activeCol: 'is_active', order: '(parent_id IS NOT NULL), name',
    fields: [f('name'), f('description'), f('sort_order'), f('is_active'), f('parent', 'parent_id', { table: 'property.kb_category', code: 'name' })] },
  { key: 'roles', label: 'Roles', table: 'platform.app_role', keyFields: ['code'],
    fields: [f('code'), f('name'), f('description'), f('permissions'), f('mfa_required')] },
  { key: 'rejection_reasons', label: 'Assignment rejection reasons', table: 'property.sr_rejection_reason', keyFields: ['code'], activeCol: 'is_active',
    fields: [f('code'), f('label'), f('is_active'), f('sort_order')] },
  { key: 'breach_reasons', label: 'Breach reasons', table: 'property.sr_breach_reason', keyFields: ['code'], activeCol: 'is_active',
    fields: [f('code'), f('label'), f('is_active'), f('sort_order')] },
];
export const FORMAT = 'iconciergecrm-configuration';

/** One value in a form that compares the same however the driver returned it. */
function norm(v: any): any {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && v.length < 16) return Number(v);
  if (Array.isArray(v)) return v.map(norm);
  if (typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm(v[k])]));
  return v;
}
/* The package is a file the council keeps, written in the same camelCase as the
   rest of the API. Only the item keys are converted (and, inside a workflow, the
   keys of its stages, actions, branches and moves): values, including a
   template's blocks and a move's conditions, travel exactly as stored. */
const camel = (k: string) => k.replace(/_([a-z0-9])/g, (_m, c) => c.toUpperCase());
const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const keysWith = (o: any, f: (k: string) => string) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).map(([k, v]) => [f(k), v])) : o);
function wfKeys(w: any, f: (k: string) => string) {
  const top = keysWith(w, f);
  const steps = top[f('steps')], trans = top[f('transitions')];
  if (Array.isArray(steps)) top[f('steps')] = steps.map((st: any) => { const x = keysWith(st, f);
    if (Array.isArray(x[f('actions')])) x[f('actions')] = x[f('actions')].map((a: any) => keysWith(a, f));
    if (Array.isArray(x[f('branches')])) x[f('branches')] = x[f('branches')].map((b: any) => keysWith(b, f));
    return x; });
  if (Array.isArray(trans)) top[f('transitions')] = trans.map((t: any) => keysWith(t, f));
  return top;
}
function packageKeys(sections: Record<string, any[]>, f: (k: string) => string) {
  return Object.fromEntries(Object.entries(sections).map(([k, items]) => {
    const key = f(k);
    const isWf = key === 'workflows';
    return [key, Array.isArray(items) ? items.map((it) => (isWf ? wfKeys(it, f) : keysWith(it, f))) : items];
  }));
}
const same = (a: any, b: any) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));
const keyText = (s: Section, k: Record<string, any>) => s.keyFields.map((n) => `${k[n] ?? '(none)'}`).join(' / ');

type Change = { section: string; label: string; key: string; action: 'added' | 'changed' | 'unchanged'; fields?: string[] };

@Injectable()
export class ConfigTransferService {
  constructor(private readonly tenant: TenantService, private readonly sr: SrService) {}

  // ---- Export -----------------------------------------------------------------------
  async exportPackage(council: string, user: any, sectionKeys?: string[]) {
    const wanted = SECTIONS.filter((s) => !sectionKeys?.length || sectionKeys.includes(s.key));
    const sections: Record<string, any[]> = {};
    await this.tenant.withUser(council, user?.id || null, async (c) => {
      for (const s of wanted) sections[s.key] = s.key === 'workflows' ? await this.exportWorkflows(c) : await this.exportSection(c, s);
    });
    const env = environment();
    const pkg = {
      format: FORMAT, version: 1, exportedAt: new Date().toISOString(),
      exportedBy: user?.displayName || user?.display_name || user?.username || null,
      sourceEnvironment: env.label, sections: packageKeys(sections, camel),
    };
    await this.tenant.withUser(council, user?.id || null, (c) => c.query(
      `INSERT INTO audit.audit_log (entity_schema, entity_table, record_id, action, changed_by, new_data) VALUES ('platform','config_transfer','export','insert',$1,$2::jsonb)`,
      [user?.id || null, JSON.stringify({ exportedAt: pkg.exportedAt, sourceEnvironment: env.label, sections: Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, v.length])) })]));
    return pkg;
  }

  private selectSql(s: Section) {
    const cols = s.fields.map((fl) => fl.ref
      ? `(SELECT r.${fl.ref.code} FROM ${fl.ref.table} r WHERE r.id = t.${fl.col}) AS "${fl.name}"`
      : `t.${fl.col} AS "${fl.name}"`);
    return `SELECT ${cols.join(', ')} FROM ${s.table} t`;
  }
  private async exportSection(c: any, s: Section) {
    const rows = (await c.query(`${this.selectSql(s)} ORDER BY ${s.order ? s.order.replace(/(^|, )(?!\()/g, '$1t.') : s.keyFields.map((k) => `"${k}"`).join(', ')}`)).rows;
    return rows.map((r: any) => { const out: any = {}; for (const fl of s.fields) out[fl.name] = r[fl.name] instanceof Date ? norm(r[fl.name]) : r[fl.name]; return out; });
  }

  /** A published workflow, with every id replaced by a code. */
  private async workflowShape(c: any, id: string) {
    const w = (await c.query(`SELECT family_code, name, is_default, enforce_transitions FROM property.sr_workflow WHERE id=$1`, [id])).rows[0];
    const steps = (await c.query(
      `SELECT ws.id, ws.seq, ws.name, ws.sla_hours, ws.is_terminal, ws.join_rule, ws.officer_email, ws.instructions, s.code AS status, ag.code AS team
         FROM property.sr_workflow_step ws JOIN property.sr_status s ON s.id=ws.status_id LEFT JOIN property.sr_action_group ag ON ag.id=ws.action_group_id
        WHERE ws.workflow_id=$1 ORDER BY ws.seq`, [id])).rows;
    const out: any = { family_code: w.family_code, name: w.name, is_default: w.is_default, enforce_transitions: w.enforce_transitions, steps: [], transitions: [] };
    for (const st of steps) {
      const actions = (await c.query(`SELECT label, is_required, depends_on FROM property.sr_workflow_step_action WHERE step_id=$1 ORDER BY seq, label`, [st.id])).rows;
      const branches = (await c.query(
        `SELECT b.name, ag.code AS team, u.username AS officer, b.sla_hours, b.checklist FROM property.sr_workflow_step_branch b
           LEFT JOIN property.sr_action_group ag ON ag.id=b.action_group_id LEFT JOIN platform.app_user u ON u.id=b.officer_user_id WHERE b.step_id=$1 ORDER BY b.seq`, [st.id])).rows;
      out.steps.push({ seq: st.seq, name: st.name, status: st.status, team: st.team, sla_hours: st.sla_hours == null ? null : Number(st.sla_hours), is_terminal: st.is_terminal,
        join_rule: st.join_rule, officer_email: st.officer_email, instructions: st.instructions,
        actions: actions.map((a: any) => ({ label: a.label, is_required: a.is_required, depends_on: a.depends_on || [] })),
        branches: branches.map((b: any) => ({ name: b.name, team: b.team, officer: b.officer, sla_hours: b.sla_hours == null ? null : Number(b.sla_hours), checklist: b.checklist || [] })) });
    }
    out.transitions = (await c.query(
      `SELECT from_seq, to_seq, conditions, match_mode, is_default, rule_order, name FROM property.sr_workflow_transition WHERE workflow_id=$1 ORDER BY from_seq, rule_order, to_seq`, [id])).rows
      .map((t: any) => ({ ...t, conditions: t.conditions || [] }));
    return out;
  }
  private async exportWorkflows(c: any) {
    const ws = (await c.query(`SELECT id FROM property.sr_workflow WHERE state='published' AND family_code IS NOT NULL ORDER BY family_code`)).rows;
    const out: any[] = [];
    for (const w of ws) out.push(await this.workflowShape(c, w.id));
    return out;
  }

  // ---- Import -----------------------------------------------------------------------
  /** The package in the internal (column) names, checked. */
  private check(pkgIn: any) {
    if (!pkgIn || pkgIn.format !== FORMAT) throw new BadRequestException('That is not a configuration package exported from iConciergeCRM.');
    if (!pkgIn.sections || typeof pkgIn.sections !== 'object') throw new BadRequestException('The package has no sections.');
    const pkg = { ...pkgIn, sections: packageKeys(pkgIn.sections, snake) };
    if (pkg.version !== 1) throw new BadRequestException(`This package is version ${pkg.version}, which this build does not read.`);
    if (!pkg.sections || typeof pkg.sections !== 'object') throw new BadRequestException('The package has no sections.');
    for (const k of Object.keys(pkg.sections)) {
      if (!SECTIONS.some((s) => s.key === k)) throw new BadRequestException(`The package has a section "${k}" this build does not know.`);
      if (!Array.isArray(pkg.sections[k])) throw new BadRequestException(`The section "${k}" is not a list.`);
    }
    return pkg;
  }
  private hash(pkg: any) { return createHash('sha256').update(JSON.stringify(pkg)).digest('hex'); }

  /** What the import would do, without doing it. */
  async preview(council: string, user: any, pkgIn: any) {
    const pkg = this.check(pkgIn);
    const result: any = { changes: [] as Change[], problems: [] as string[] };
    try {
      await this.tenant.withUser(council, user?.id || null, async (c) => {
        const r = await this.apply(c, user?.id || null, pkg);
        result.changes = r.changes; result.problems = r.problems;
        throw new RollBack();
      });
    } catch (e) { if (!(e instanceof RollBack)) throw e; }
    return this.summarise(pkg, result.changes, result.problems);
  }

  private summarise(pkg: any, changes: Change[], problems: string[]) {
    const bySection = SECTIONS.filter((s) => pkg.sections[s.key]).map((s) => {
      const mine = changes.filter((x) => x.section === s.key);
      return { key: s.key, label: s.label, added: mine.filter((x) => x.action === 'added').length, changed: mine.filter((x) => x.action === 'changed').length,
        unchanged: mine.filter((x) => x.action === 'unchanged').length, leftAlone: 0, items: mine.filter((x) => x.action !== 'unchanged') };
    });
    return { source: { environment: pkg.sourceEnvironment || null, exportedBy: pkg.exportedBy || null, exportedAt: pkg.exportedAt || null }, hash: this.hash(pkg), sections: bySection, problems };
  }

  async importPackage(council: string, user: any, pkgIn: any) {
    const pkg = this.check(pkgIn);
    const me = user?.displayName || user?.display_name || user?.username || null;
    const out = await this.tenant.withUser(council, user?.id || null, async (c) => {
      const r = await this.apply(c, user?.id || null, pkg);
      if (r.problems.length) throw new BadRequestException(`Nothing was imported: ${r.problems.slice(0, 5).join(' ')}${r.problems.length > 5 ? ` (and ${r.problems.length - 5} more)` : ''}`);
      const summary = this.summarise(pkg, r.changes, []);
      const row = (await c.query(
        `INSERT INTO platform.config_transfer (package_hash, source_environment, exported_by_name, exported_at, sections, summary, before_images, imported_by, imported_by_name)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9) RETURNING id, imported_at AS "importedAt"`,
        [summary.hash, pkg.sourceEnvironment || null, pkg.exportedBy || null, pkg.exportedAt || null, Object.keys(pkg.sections),
         JSON.stringify(summary.sections.map((x) => ({ key: x.key, label: x.label, added: x.added, changed: x.changed, unchanged: x.unchanged }))), JSON.stringify(r.before), user?.id || null, me])).rows[0];
      return { id: row.id, importedAt: row.importedAt, ...summary };
    });
    return out;
  }

  /** Apply every section in order, recording what each row was before. */
  private async apply(c: any, user: string | null, pkg: any) {
    const changes: Change[] = [], problems: string[] = [], before: any[] = [];
    for (const s of SECTIONS) {
      const items: any[] = pkg.sections[s.key];
      if (!items) continue;
      if (s.key === 'workflows') { await this.applyWorkflows(c, user, items, changes, problems, before); continue; }
      for (const item of items) {
        const label = keyText(s, item);
        // The key, with references turned into this environment's ids.
        const where: string[] = []; const args: any[] = [];
        const keyCols: Record<string, any> = {};
        let keyMissing = false;
        for (const kn of s.keyFields) {
          const fl = s.fields.find((x) => x.name === kn)!;
          if (fl.ref) {
            const id = item[kn] == null ? null : await this.resolve(c, fl.ref, item[kn]);
            if (item[kn] != null && !id) { keyMissing = true; break; }
            args.push(id); where.push(`t.${fl.col} IS NOT DISTINCT FROM $${args.length}`); keyCols[fl.col] = id;
          } else { args.push(item[kn] ?? null); where.push(`t.${fl.col} IS NOT DISTINCT FROM $${args.length}`); keyCols[fl.col] = item[kn] ?? null; }
        }
        // The values, likewise.
        const vals: Record<string, any> = {};
        let bad = false;
        for (const fl of s.fields) {
          const v = item[fl.name];
          if (fl.ref) {
            if (v == null) { vals[fl.col] = null; continue; }
            const id = await this.resolve(c, fl.ref, v);
            if (!id) { problems.push(`${s.label} "${label}" refers to ${fl.name.replace(/_/g, ' ')} "${v}", which is not in this environment or the package.`); bad = true; continue; }
            vals[fl.col] = id;
          } else vals[fl.col] = fl.json && v != null ? JSON.stringify(v) : v ?? null;
        }
        if (bad) continue;
        const cur = keyMissing ? null : (await c.query(`SELECT t.* FROM ${s.table} t WHERE ${where.join(' AND ')} LIMIT 1`, args)).rows[0] || null;
        if (cur) {
          const diff = s.fields.filter((fl) => !s.keyFields.includes(fl.name) && !same(fl.json && vals[fl.col] != null ? JSON.parse(vals[fl.col]) : vals[fl.col], cur[fl.col]));
          if (!diff.length) { changes.push({ section: s.key, label: s.label, key: label, action: 'unchanged' }); continue; }
          before.push({ section: s.key, table: s.table, id: cur.id ?? null, keyCols, row: cur });
          const sets = diff.map((fl, i) => `${fl.col}=$${i + 1}${fl.json ? '::jsonb' : ''}`);
          const w = this.whereFor(s, cur.id, keyCols, diff.length);
          await c.query(`UPDATE ${s.table} SET ${sets.join(', ')} WHERE ${w.sql}`, [...diff.map((fl) => vals[fl.col]), ...w.args]);
          changes.push({ section: s.key, label: s.label, key: label, action: 'changed', fields: diff.map((fl) => fl.name) });
        } else {
          if (s.singleton) { problems.push(`${s.label} are missing in this environment.`); continue; }
          const cols = s.fields.map((fl) => fl.col);
          const ins = (await c.query(`INSERT INTO ${s.table} (${cols.join(', ')}) VALUES (${cols.map((col, i) => `$${i + 1}${s.fields[i].json ? '::jsonb' : ''}`).join(', ')})${s.noId ? '' : ' RETURNING id'}`,
            cols.map((col) => vals[col]))).rows[0];
          before.push({ section: s.key, table: s.table, id: s.noId ? null : ins.id, keyCols, row: null });
          changes.push({ section: s.key, label: s.label, key: label, action: 'added' });
        }
      }
    }
    return { changes, problems, before };
  }

  /** The row an image refers to: by id, or by its key where the table has no id. */
  private whereFor(s: Section, id: any, keyCols: Record<string, any>, offset: number) {
    if (!s.noId) return { sql: `id=$${offset + 1}`, args: [id] };
    const cols = Object.keys(keyCols);
    return { sql: cols.map((col, i) => `${col} IS NOT DISTINCT FROM $${offset + i + 1}`).join(' AND '), args: cols.map((col) => keyCols[col]) };
  }

  private async resolve(c: any, ref: Ref, code: any): Promise<string | null> {
    const r = (await c.query(`SELECT id FROM ${ref.table} WHERE ${ref.code}=$1${ref.where ? ` AND ${ref.where}` : ''} LIMIT 1`, [code])).rows[0];
    return r?.id || null;
  }

  private async applyWorkflows(c: any, user: string | null, items: any[], changes: Change[], problems: string[], before: any[]) {
    for (const w of items) {
      const label = String(w.family_code || w.name);
      const dto: any = { name: w.name, code: w.family_code, isDefault: w.is_default === true, enforceTransitions: w.enforce_transitions !== false, newVersion: true, steps: [], transitions: (w.transitions || []).map((t: any) => ({
        fromSeq: t.from_seq, toSeq: t.to_seq, conditions: t.conditions || [], matchMode: t.match_mode, isDefault: t.is_default, ruleOrder: t.rule_order, name: t.name })) };
      let bad = false;
      for (const st of w.steps || []) {
        const statusId = await this.resolve(c, { table: 'property.sr_status', code: 'code' }, st.status);
        if (!statusId) { problems.push(`Workflow "${label}" uses the status "${st.status}", which is not in this environment.`); bad = true; continue; }
        const team = st.team ? await this.resolve(c, TEAM, st.team) : null;
        if (st.team && !team) { problems.push(`Workflow "${label}" uses the team "${st.team}", which is not in this environment or the package.`); bad = true; }
        const branches: any[] = [];
        for (const b of st.branches || []) {
          const bt = b.team ? await this.resolve(c, TEAM, b.team) : null;
          const bo = b.officer ? await this.resolve(c, { table: 'platform.app_user', code: 'username' }, b.officer) : null;
          branches.push({ name: b.name, actionGroupId: bt, officerUserId: bo, slaHours: b.sla_hours, checklist: (b.checklist || []).map((x: any) => x?.label ?? x) });
        }
        dto.steps.push({ statusId, name: st.name, slaHours: st.sla_hours, isTerminal: st.is_terminal, actionGroupId: team, joinRule: st.join_rule, officerEmail: st.officer_email,
          instructions: st.instructions, branches, actions: (st.actions || []).map((a: any) => ({ label: a.label, isRequired: a.is_required, dependsOn: (a.depends_on || []).map((d: any) => ({ stepSeq: d.stepSeq ?? d.step_seq, actionSeq: d.actionSeq ?? d.action_seq })) })) });
      }
      if (bad) continue;
      const cur = (await c.query(`SELECT id FROM property.sr_workflow WHERE family_code=$1 AND state='published'`, [w.family_code])).rows[0];
      if (cur) {
        const now = await this.workflowShape(c, cur.id);
        if (same({ ...now, family_code: null }, { ...w, family_code: null })) { changes.push({ section: 'workflows', label: 'Workflows', key: label, action: 'unchanged' }); continue; }
        const draft = (await c.query(`SELECT id FROM property.sr_workflow WHERE family_code=$1 AND state='draft'`, [w.family_code])).rows[0];
        if (draft) { problems.push(`Workflow "${label}" has a draft waiting in this environment. Publish or discard it first.`); continue; }
        const saved = await this.sr.saveWorkflowIn(c, user, { ...dto, id: cur.id });
        await this.sr.publishWorkflowIn(c, user, saved.id);
        before.push({ section: 'workflows', table: 'property.sr_workflow', id: saved.id, previousId: cur.id, row: { family_code: w.family_code } });
        changes.push({ section: 'workflows', label: 'Workflows', key: label, action: 'changed', fields: [`version ${saved.version}`] });
      } else {
        const saved = await this.sr.saveWorkflowIn(c, user, dto);
        before.push({ section: 'workflows', table: 'property.sr_workflow', id: saved.id, previousId: null, row: null });
        changes.push({ section: 'workflows', label: 'Workflows', key: label, action: 'added' });
      }
    }
  }

  // ---- History and reversal ------------------------------------------------------------
  async history(council: string) {
    return this.tenant.query<any>(council,
      `SELECT t.id, t.package_hash AS hash, t.source_environment AS "sourceEnvironment", t.exported_by_name AS "exportedBy", t.exported_at AS "exportedAt",
              t.imported_by_name AS "importedBy", t.imported_at AS "importedAt", t.sections, t.summary, t.status, t.reversed_at AS "reversedAt", u.display_name AS "reversedBy", t.reverse_note AS "reverseNote"
         FROM platform.config_transfer t LEFT JOIN platform.app_user u ON u.id=t.reversed_by ORDER BY t.imported_at DESC LIMIT 100`);
  }

  async reverse(council: string, user: any, id: string) {
    const notes: string[] = [];
    await this.tenant.withUser(council, user?.id || null, async (c) => {
      const t = (await c.query(`SELECT * FROM platform.config_transfer WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!t) throw new NotFoundException('There is no such import.');
      if (t.status === 'reversed') throw new BadRequestException('That import has already been reversed.');
      const later = (await c.query(`SELECT 1 FROM platform.config_transfer WHERE status='applied' AND id<>$1 AND imported_at >= (SELECT imported_at FROM platform.config_transfer WHERE id=$1) LIMIT 1`, [id])).rowCount;
      if (later) throw new BadRequestException('A later import has been applied since. Reverse that one first, so each reversal puts back exactly what it found.');
      const images: any[] = Array.isArray(t.before_images) ? t.before_images : [];
      for (const b of [...images].reverse()) {
        const s = SECTIONS.find((x) => x.key === b.section);
        if (b.section === 'workflows') {
          const used = (await c.query(`SELECT 1 FROM property.service_request WHERE workflow_id=$1 LIMIT 1`, [b.id])).rowCount;
          if (b.previousId) {
            // Only one version of a family is published at a time, so the imported one is archived first.
            const wasDefault = (await c.query(`SELECT is_default FROM property.sr_workflow WHERE id=$1`, [b.id])).rows[0]?.is_default === true;
            await c.query(`UPDATE property.sr_workflow SET state='archived', is_default=false WHERE id=$1`, [b.id]);
            await c.query(`UPDATE property.sr_workflow SET state='published', is_default=$2, updated_by=$3, updated_at=now() WHERE id=$1`, [b.previousId, wasDefault, user?.id || null]);
            await c.query(`UPDATE property.sr_request_type SET workflow_id=$1 WHERE workflow_id=$2`, [b.previousId, b.id]);
            if (used) notes.push(`Requests lodged on the imported version of workflow ${b.row?.family_code || ''} stay on it; new requests use the earlier version again.`);
          } else if (used) {
            await c.query(`UPDATE property.sr_workflow SET state='archived', is_default=false WHERE id=$1`, [b.id]);
            notes.push(`Workflow ${b.id} was archived rather than removed, because requests ran on it.`);
          } else {
            await c.query(`UPDATE property.sr_request_type SET workflow_id=NULL WHERE workflow_id=$1`, [b.id]);
            await c.query(`DELETE FROM property.sr_workflow WHERE id=$1`, [b.id]);
          }
          continue;
        }
        if (!s) continue;
        if (b.row === null) {
          // Added by the import: removed, or switched off when something now depends on it.
          await c.query('SAVEPOINT cfg_rev');
          const w = this.whereFor(s, b.id, b.keyCols || {}, 0);
          try { await c.query(`DELETE FROM ${b.table} WHERE ${w.sql}`, w.args); await c.query('RELEASE SAVEPOINT cfg_rev'); }
          catch {
            await c.query('ROLLBACK TO SAVEPOINT cfg_rev');
            if (s.activeCol) { await c.query(`UPDATE ${b.table} SET ${s.activeCol}=false WHERE ${w.sql}`, w.args); notes.push(`A ${s.label.toLowerCase().replace(/s$/, '')} added by the import is now in use, so it was switched off rather than removed.`); }
            else notes.push(`A ${s.label.toLowerCase().replace(/s$/, '')} added by the import is now in use and was left in place.`);
          }
        } else {
          const cols = s.fields.map((fl) => fl.col);
          const w = this.whereFor(s, b.id, b.keyCols || {}, cols.length);
          await c.query(`UPDATE ${b.table} SET ${cols.map((col, i) => `${col}=$${i + 1}${s.fields[i].json ? '::jsonb' : ''}`).join(', ')} WHERE ${w.sql}`,
            [...cols.map((col, i) => (s.fields[i].json && b.row[col] != null ? JSON.stringify(b.row[col]) : b.row[col])), ...w.args]);
        }
      }
      await c.query(`UPDATE platform.config_transfer SET status='reversed', reversed_by=$2, reversed_at=now(), reverse_note=$3 WHERE id=$1`, [id, user?.id || null, notes.join(' ') || null]);
    });
    return { ok: true, notes };
  }
}
class RollBack extends Error {}

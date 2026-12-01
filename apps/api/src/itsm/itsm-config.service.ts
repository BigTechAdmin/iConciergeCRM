import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { SrAssignmentService } from '../servicerequests/sr-assignment.service';
import { RECORD_TYPES, UUID, text, uuidOrNull } from './itsm.shared';
import { secrets } from '../identity/secret-store';
import { assertConfiguredUrl } from '../common/http-client';
import { ITSM_SCCM_SECRET } from './itsm-secret';

/* =============================================================================
 * IT SERVICE MANAGEMENT: settings (build 41)
 *
 * Everything an ITSM administrator sets up without a developer: categories,
 * statuses and the moves between them, the priority matrix, service level
 * targets, routing rules, triggers, IT teams, the catalogue, software and
 * supplier service levels.
 *
 * IT teams are rows of the council's one team register with the domain 'itsm'.
 * Their members, leader, assignment method and organisation structure link are
 * kept by the same team settings the council's request teams use
 * (SrAssignmentService.teamSettings and saveTeamSettings); this file only
 * creates and lists the IT ones.
 * ===========================================================================*/

type Field = { col: string; kind: 'text' | 'int' | 'num' | 'bool' | 'uuid' | 'json' | 'enum' | 'date'; values?: string[]; required?: boolean; max?: number };
type Table = { table: string; order: string; fields: Record<string, Field>; label: string };

const TABLES: Record<string, Table> = {
  categories: { table: 'itsm_category', order: 'sort_order, name', label: 'category', fields: {
    code: { col: 'code', kind: 'text', required: true, max: 40 }, name: { col: 'name', kind: 'text', required: true, max: 120 },
    recordType: { col: 'record_type', kind: 'enum', values: ['', ...RECORD_TYPES] }, groupId: { col: 'group_id', kind: 'uuid' },
    sortOrder: { col: 'sort_order', kind: 'int' }, isActive: { col: 'is_active', kind: 'bool' } } },
  statuses: { table: 'itsm_status', order: 'record_type, sort_order', label: 'status', fields: {
    recordType: { col: 'record_type', kind: 'enum', values: RECORD_TYPES, required: true }, code: { col: 'code', kind: 'text', required: true, max: 40 },
    label: { col: 'label', kind: 'text', required: true, max: 80 }, isFinal: { col: 'is_final', kind: 'bool' }, isResolved: { col: 'is_resolved', kind: 'bool' },
    pausesClock: { col: 'pauses_clock', kind: 'bool' }, sortOrder: { col: 'sort_order', kind: 'int' } } },
  transitions: { table: 'itsm_transition', order: 'record_type, from_code, to_code', label: 'allowed move', fields: {
    recordType: { col: 'record_type', kind: 'enum', values: RECORD_TYPES, required: true }, fromCode: { col: 'from_code', kind: 'text', required: true, max: 40 },
    toCode: { col: 'to_code', kind: 'text', required: true, max: 40 } } },
  slaPolicies: { table: 'itsm_sla_policy', order: 'record_type, priority', label: 'service level target', fields: {
    recordType: { col: 'record_type', kind: 'enum', values: RECORD_TYPES, required: true }, priority: { col: 'priority', kind: 'int', required: true },
    responseAmount: { col: 'response_amount', kind: 'num' }, responseUnit: { col: 'response_unit', kind: 'enum', values: ['business_hours', 'calendar_hours', 'business_days', 'calendar_days'] },
    resolutionAmount: { col: 'resolution_amount', kind: 'num' }, resolutionUnit: { col: 'resolution_unit', kind: 'enum', values: ['business_hours', 'calendar_hours', 'business_days', 'calendar_days'] },
    warnPct: { col: 'warn_pct', kind: 'int' }, isActive: { col: 'is_active', kind: 'bool' } } },
  routingRules: { table: 'itsm_routing_rule', order: 'sort_order, id', label: 'routing rule', fields: {
    sortOrder: { col: 'sort_order', kind: 'int' }, recordType: { col: 'record_type', kind: 'enum', values: ['', ...RECORD_TYPES] },
    categoryId: { col: 'category_id', kind: 'uuid' }, ciClassId: { col: 'ci_class_id', kind: 'uuid' }, ciId: { col: 'ci_id', kind: 'uuid' },
    locationContains: { col: 'location_contains', kind: 'text', max: 120 }, toGroupId: { col: 'to_group_id', kind: 'uuid', required: true },
    setPriority: { col: 'set_priority', kind: 'int' }, isActive: { col: 'is_active', kind: 'bool' } } },
  triggers: { table: 'itsm_trigger', order: 'sort_order, id', label: 'trigger', fields: {
    name: { col: 'name', kind: 'text', required: true, max: 120 }, recordType: { col: 'record_type', kind: 'enum', values: ['', ...RECORD_TYPES] },
    field: { col: 'field', kind: 'enum', values: ['status_code', 'priority', 'group_id', 'assignee_user_id', 'category_id'], required: true },
    op: { col: 'op', kind: 'enum', values: ['changes', 'equals', 'not_equals'], required: true }, value: { col: 'value', kind: 'text', max: 120 },
    action: { col: 'action', kind: 'enum', values: ['assign_group', 'set_priority', 'notify_lead', 'notify_watchers', 'add_task'], required: true },
    actionValue: { col: 'action_value', kind: 'text', max: 200 }, isActive: { col: 'is_active', kind: 'bool' }, sortOrder: { col: 'sort_order', kind: 'int' } } },
  ciClasses: { table: 'itsm_ci_class', order: 'name', label: 'configuration item class', fields: {
    code: { col: 'code', kind: 'text', required: true, max: 40 }, name: { col: 'name', kind: 'text', required: true, max: 120 },
    kind: { col: 'kind', kind: 'enum', values: ['hardware', 'software', 'licence', 'service', 'network', 'cloud'], required: true },
    attributes: { col: 'attributes', kind: 'json' }, isActive: { col: 'is_active', kind: 'bool' } } },
  services: { table: 'itsm_catalogue_service', order: 'sort_order, name', label: 'catalogue service', fields: {
    code: { col: 'code', kind: 'text', required: true, max: 40 }, name: { col: 'name', kind: 'text', required: true, max: 120 },
    description: { col: 'description', kind: 'text', max: 2000 }, ciId: { col: 'ci_id', kind: 'uuid' }, sortOrder: { col: 'sort_order', kind: 'int' }, isActive: { col: 'is_active', kind: 'bool' } } },
  items: { table: 'itsm_catalogue_item', order: 'sort_order, name', label: 'catalogue item', fields: {
    serviceId: { col: 'service_id', kind: 'uuid', required: true }, code: { col: 'code', kind: 'text', required: true, max: 40 },
    name: { col: 'name', kind: 'text', required: true, max: 120 }, description: { col: 'description', kind: 'text', max: 4000 },
    itemType: { col: 'item_type', kind: 'enum', values: ['standard', 'software'] }, formKey: { col: 'form_key', kind: 'text', max: 80 },
    categoryId: { col: 'category_id', kind: 'uuid' }, groupId: { col: 'group_id', kind: 'uuid' }, approvalRules: { col: 'approval_rules', kind: 'json' },
    fulfilment: { col: 'fulfilment', kind: 'json' }, costNote: { col: 'cost_note', kind: 'text', max: 300 }, sortOrder: { col: 'sort_order', kind: 'int' }, isActive: { col: 'is_active', kind: 'bool' } } },
  software: { table: 'itsm_software', order: 'name', label: 'software title', fields: {
    code: { col: 'code', kind: 'text', required: true, max: 40 }, name: { col: 'name', kind: 'text', required: true, max: 120 },
    publisher: { col: 'publisher', kind: 'text', max: 120 }, licenceCiId: { col: 'licence_ci_id', kind: 'uuid' }, ownerUserId: { col: 'owner_user_id', kind: 'uuid' },
    sccmCollectionId: { col: 'sccm_collection_id', kind: 'text', max: 40 }, sccmAppName: { col: 'sccm_app_name', kind: 'text', max: 200 },
    intuneAppId: { col: 'intune_app_id', kind: 'text', max: 80 }, intuneGroupId: { col: 'intune_group_id', kind: 'text', max: 80 }, isActive: { col: 'is_active', kind: 'bool' } } },
  supplierSlas: { table: 'itsm_supplier_sla', order: 'id', label: 'supplier service level', fields: {
    supplierId: { col: 'supplier_id', kind: 'uuid', required: true }, contractId: { col: 'contract_id', kind: 'uuid' },
    responseHours: { col: 'response_hours', kind: 'num' }, resolutionHours: { col: 'resolution_hours', kind: 'num' },
    contactEmail: { col: 'contact_email', kind: 'text', max: 200 }, notes: { col: 'notes', kind: 'text', max: 2000 } } },
};

const APPROVAL_RULES = ['named', 'role', 'line_manager', 'ci_owner', 'licence_owner'];

@Injectable()
export class ItsmConfigService {
  constructor(private readonly tenant: TenantService, private readonly assignment: SrAssignmentService) {}

  static kinds() { return Object.keys(TABLES); }

  private def(kind: string): Table {
    const t = TABLES[kind];
    if (!t) throw new NotFoundException('There is no such IT setting.');
    return t;
  }

  async list(council: string, kind: string) {
    const t = this.def(kind);
    const cols = Object.entries(t.fields).map(([k, f]) => `${f.col} AS "${k}"`).join(', ');
    return this.tenant.query(council, `SELECT id, ${cols} FROM property.${t.table} ORDER BY ${t.order}`);
  }

  private value(k: string, f: Field, v: any) {
    if (v === undefined) return undefined;
    switch (f.kind) {
      case 'text': { const s = text(v, f.max || 4000); if (f.required && !s) throw new BadRequestException(`The ${k.replace(/[A-Z]/g, (m) => ' ' + m.toLowerCase())} is needed.`); return s; }
      case 'int': { if (v === '' || v === null) return null; const n = Math.round(Number(v)); if (!Number.isFinite(n)) throw new BadRequestException(`${k} must be a whole number.`); return n; }
      case 'num': { if (v === '' || v === null) return null; const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new BadRequestException(`${k} must be a number.`); return n; }
      case 'bool': return v === true || v === 'true';
      case 'uuid': return uuidOrNull(v, k.replace(/Id$/, '').replace(/[A-Z]/g, (m) => ' ' + m.toLowerCase()).replace(/^./, (m) => 'The ' + m));
      case 'date': return v || null;
      case 'json': { const j = typeof v === 'string' ? JSON.parse(v || 'null') : v; return JSON.stringify(j ?? []); }
      case 'enum': { const s = v === null ? '' : String(v); if (!f.values!.includes(s)) throw new BadRequestException(`Choose a ${k.replace(/[A-Z]/g, (m) => ' ' + m.toLowerCase())} from the list.`); return s || null; }
    }
  }

  private check(kind: string, row: Record<string, any>) {
    if (kind === 'items' && row.approval_rules) {
      for (const r of JSON.parse(row.approval_rules)) {
        if (!APPROVAL_RULES.includes(r?.rule)) throw new BadRequestException('Each approval rule is a named person, a role, the line manager, the asset owner or the licence owner.');
        if (r.rule === 'named' && !UUID.test(String(r.userId))) throw new BadRequestException('A named approver needs the person chosen.');
        if (r.rule === 'role' && !/^[a-z]+\.[a-z_*]+$/.test(String(r.permission || ''))) throw new BadRequestException('A role approver needs the permission that approvers hold.');
      }
    }
    if (kind === 'items' && row.fulfilment) {
      for (const s of JSON.parse(row.fulfilment)) if (!text(s?.title)) throw new BadRequestException('Each fulfilment task needs a title.');
    }
    if (kind === 'slaPolicies' && row.priority != null && ![1, 2, 3, 4].includes(row.priority)) throw new BadRequestException('Priority is 1 to 4.');
    if (kind === 'routingRules' && row.set_priority != null && ![1, 2, 3, 4].includes(row.set_priority)) throw new BadRequestException('Priority is 1 to 4.');
    if (kind === 'ciClasses' && row.attributes) {
      for (const a of JSON.parse(row.attributes)) {
        if (!/^[a-z][a-z0-9_]{0,39}$/.test(String(a?.key || ''))) throw new BadRequestException('Each attribute needs a short key of lower case letters, numbers and underscores.');
        if (!['text', 'number', 'date', 'choice', 'yesno'].includes(a?.type)) throw new BadRequestException('An attribute is text, a number, a date, a choice or yes/no.');
      }
    }
  }

  async save(council: string, user: string | null, kind: string, dto: any) {
    const t = this.def(kind);
    const row: Record<string, any> = {};
    for (const [k, f] of Object.entries(t.fields)) {
      const v = this.value(k, f, dto?.[k]);
      if (v !== undefined) row[f.col] = v;
      else if (!dto?.id && f.required) throw new BadRequestException(`The ${k.replace(/[A-Z]/g, (m) => ' ' + m.toLowerCase())} is needed.`);
    }
    this.check(kind, row);
    return this.tenant.withUser(council, user, async (c) => {
      const cols = Object.keys(row);
      if (kind === 'transitions' || kind === 'statuses') {
        const type = row.record_type;
        if (kind === 'transitions') {
          for (const code of [row.from_code, row.to_code]) if (!(await c.query(`SELECT 1 FROM property.itsm_status WHERE record_type=$1 AND code=$2`, [type, code])).rowCount) {
            throw new BadRequestException(`"${code}" is not a status of that record type.`);
          }
        }
      }
      try {
        if (dto?.id) {
          if (!UUID.test(String(dto.id)) && kind !== 'statuses' && kind !== 'transitions') throw new NotFoundException(`That ${t.label} was not found.`);
          if (!cols.length) return { id: dto.id };
          const sets = cols.map((col, i) => `${col}=$${i + 2}${TABLES[kind].fields[Object.keys(t.fields).find((k) => t.fields[k].col === col)!].kind === 'json' ? '::jsonb' : ''}`);
          const r = await c.query(`UPDATE property.${t.table} SET ${sets.join(', ')} WHERE id::text=$1 RETURNING id`, [String(dto.id), ...cols.map((k) => row[k])]);
          if (!r.rowCount) throw new NotFoundException(`That ${t.label} was not found.`);
          return { id: r.rows[0].id };
        }
        const vals = cols.map((col, i) => `$${i + 1}${t.fields[Object.keys(t.fields).find((k) => t.fields[k].col === col)!].kind === 'json' ? '::jsonb' : ''}`);
        const r = await c.query(`INSERT INTO property.${t.table} (${cols.join(', ')}) VALUES (${vals.join(', ')}) RETURNING id`, cols.map((k) => row[k]));
        return { id: r.rows[0].id };
      } catch (e: any) {
        if (e?.code === '23505') throw new BadRequestException(`That ${t.label} already exists.`);
        if (e?.code === '23503') throw new BadRequestException(`Something chosen for the ${t.label} no longer exists.`);
        if (e?.code === '23514') throw new BadRequestException(`That value is not allowed for a ${t.label}.`);
        throw e;
      }
    });
  }

  /** Remove a setting. Where records use it, it is switched off instead, so history keeps its meaning. */
  async remove(council: string, user: string | null, kind: string, id: string) {
    const t = this.def(kind);
    return this.tenant.withUser(council, user, async (c) => {
      const hasActive = 'isActive' in t.fields;
      const used: Record<string, string> = {
        categories: `SELECT 1 FROM property.itsm_record WHERE category_id::text=$1 LIMIT 1`,
        statuses: `SELECT 1 FROM property.itsm_record r JOIN property.itsm_status s ON s.record_type=r.record_type AND s.code=r.status_code WHERE s.id::text=$1 LIMIT 1`,
        ciClasses: `SELECT 1 FROM property.itsm_ci WHERE class_id::text=$1 LIMIT 1`,
        services: `SELECT 1 FROM property.itsm_catalogue_item WHERE service_id::text=$1 LIMIT 1`,
        items: `SELECT 1 FROM property.itsm_record WHERE catalogue_item_id::text=$1 LIMIT 1`,
        software: `SELECT 1 FROM property.itsm_provision WHERE software_id::text=$1 LIMIT 1`,
      };
      if (used[kind] && (await c.query(used[kind], [String(id)])).rowCount) {
        if (!hasActive) throw new BadRequestException(`Records use this ${t.label}, so it cannot be removed.`);
        await c.query(`UPDATE property.${t.table} SET is_active=false WHERE id::text=$1`, [String(id)]);
        return { removed: false, switchedOff: true };
      }
      if (kind === 'statuses') {
        const s = (await c.query(`SELECT record_type, code FROM property.itsm_status WHERE id::text=$1`, [String(id)])).rows[0];
        if (s) await c.query(`DELETE FROM property.itsm_transition WHERE record_type=$1 AND (from_code=$2 OR to_code=$2)`, [s.record_type, s.code]);
      }
      const r = await c.query(`DELETE FROM property.${t.table} WHERE id::text=$1`, [String(id)]);
      if (!r.rowCount) throw new NotFoundException(`That ${t.label} was not found.`);
      return { removed: true };
    });
  }

  // ---------------------------------------------------------------------------
  //  General settings (priority matrix, calendar, auto close, CAB rule, installs)
  // ---------------------------------------------------------------------------
  async settings(council: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT s.calendar_id AS "calendarId", s.priority_matrix AS "priorityMatrix", s.auto_close_days AS "autoCloseDays", s.cab_rule AS "cabRule",
              s.provisioning_mode AS "provisioningMode", s.sccm_base_url AS "sccmBaseUrl", s.sccm_auth AS "sccmAuth", s.sccm_username AS "sccmUsername",
              (s.sccm_secret IS NOT NULL AND s.sccm_secret <> '') AS "sccmSecretSet"
         FROM property.itsm_settings s WHERE id=1`))[0] || {};
    const calendars = await this.tenant.query(council, `SELECT id, name FROM property.sla_calendar ORDER BY name`).catch(() => []);
    const breachMode = (await this.tenant.query<any>(council, `SELECT breach_reason_mode AS m FROM property.sr_sla_settings LIMIT 1`).catch(() => []))[0]?.m || 'optional';
    return { ...s, calendars, breachReasonMode: breachMode,
      provisioningModeLabel: s.provisioningMode === 'sccm' ? 'Microsoft Configuration Manager (SCCM) AdminService' : s.provisioningMode === 'intune' ? 'Microsoft Intune through Microsoft Graph' : 'Manual: IT installs the software and ticks the task' };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const sets: string[] = []; const args: any[] = [];
    const set = (col: string, v: any, cast = '') => { args.push(v); sets.push(`${col}=$${args.length}${cast}`); };
    if (dto.calendarId !== undefined) set('calendar_id', uuidOrNull(dto.calendarId, 'The calendar'));
    if (dto.priorityMatrix !== undefined) {
      const m = dto.priorityMatrix || {};
      for (const i of [1, 2, 3]) for (const u of [1, 2, 3]) if (![1, 2, 3, 4].includes(Number(m[`${i}-${u}`]))) throw new BadRequestException('Every cell of the priority matrix is a priority from 1 to 4.');
      set('priority_matrix', JSON.stringify(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, Number(v)]))), '::jsonb');
    }
    if (dto.autoCloseDays !== undefined) { const n = Number(dto.autoCloseDays); if (!(n >= 0 && n <= 90)) throw new BadRequestException('Auto close is 0 (off) to 90 days.'); set('auto_close_days', Math.round(n)); }
    if (dto.cabRule !== undefined) { if (!['all', 'any'].includes(dto.cabRule)) throw new BadRequestException('The CAB approves when all members agree, or any one.'); set('cab_rule', dto.cabRule); }
    if (dto.provisioningMode !== undefined) { if (!['manual', 'sccm', 'intune'].includes(dto.provisioningMode)) throw new BadRequestException('Software is installed by hand, through SCCM or through Intune.'); set('provisioning_mode', dto.provisioningMode); }
    if (dto.sccmBaseUrl !== undefined) {
      const u = text(dto.sccmBaseUrl, 300);
      if (u) await assertConfiguredUrl(u, 'Configuration Manager SMS Provider', { when: 'saving', requireHttps: true });
      set('sccm_base_url', u ? u.replace(/\/+$/, '') : null);
    }
    if (dto.sccmAuth !== undefined) { if (!['basic', 'bearer'].includes(dto.sccmAuth)) throw new BadRequestException('Sign in to SCCM with a user name and password, or a token.'); set('sccm_auth', dto.sccmAuth); }
    if (dto.sccmUsername !== undefined) set('sccm_username', text(dto.sccmUsername, 200));
    if (dto.sccmSecret !== undefined && dto.sccmSecret !== '' && dto.sccmSecret !== null) set('sccm_secret', await secrets.seal(this.tenant, council, ITSM_SCCM_SECRET(council), String(dto.sccmSecret).slice(0, 2000)));
    if (dto.clearSccmSecret === true) set('sccm_secret', null);
    if (sets.length) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.itsm_settings SET ${sets.join(', ')}, updated_at=now(), updated_by=$${args.length + 1} WHERE id=1`, [...args, user]));
    return this.settings(council);
  }

  // ---------------------------------------------------------------------------
  //  IT teams: rows of the one team register, domain 'itsm'
  // ---------------------------------------------------------------------------
  teams(council: string) {
    return this.tenant.query(council,
      `SELECT g.id, g.code, g.name, g.email, g.assignment_method AS "assignmentMethod", g.leader_user_id AS "leaderUserId", u.display_name AS leader,
              (SELECT count(*)::int FROM property.sr_action_group_member m WHERE m.group_id=g.id AND m.is_active) AS members,
              (SELECT count(*)::int FROM property.itsm_record r WHERE r.group_id=g.id AND r.closed_at IS NULL) AS "openRecords"
         FROM property.sr_action_group g LEFT JOIN platform.app_user u ON u.id=g.leader_user_id
        WHERE g.domain='itsm' AND g.is_active ORDER BY g.sort_order, g.name`);
  }

  async saveTeam(council: string, user: string | null, dto: any) {
    const name = text(dto?.name, 120);
    if (!name) throw new BadRequestException('An IT team needs a name.');
    const id = await this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await this.itTeam(c, dto.id);
        await c.query(`UPDATE property.sr_action_group SET name=$2, email=$3, updated_at=now() WHERE id=$1`, [dto.id, name, text(dto.email, 200)]);
        return dto.id;
      }
      const code = 'IT_' + name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 36);
      if ((await c.query(`SELECT 1 FROM property.sr_action_group WHERE lower(code)=lower($1)`, [code])).rowCount) throw new BadRequestException(`A team with the code ${code} already exists.`);
      return (await c.query(`INSERT INTO property.sr_action_group (code, name, email, is_active, domain, assignment_method) VALUES ($1,$2,$3,true,'itsm',$4) RETURNING id`,
        [code, name, text(dto.email, 200), ['queue', 'round_robin', 'least_open'].includes(dto.assignmentMethod) ? dto.assignmentMethod : 'least_open'])).rows[0].id;
    });
    return this.team(council, id);
  }

  private async itTeam(c: any, id: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('That IT team was not found.');
    const g = (await c.query(`SELECT id FROM property.sr_action_group WHERE id=$1 AND domain='itsm'`, [id])).rows[0];
    if (!g) throw new NotFoundException('That IT team was not found.');
  }

  /** Members, leader and method: the one team settings screen's data, for an IT team. */
  async team(council: string, id: string) {
    await this.tenant.withUser(council, null, (c) => this.itTeam(c, id));
    const t = await this.assignment.teamSettings(council, id);
    const open = await this.tenant.query<any>(council,
      `SELECT assignee_user_id AS u, count(*)::int AS n FROM property.itsm_record WHERE group_id=$1 AND closed_at IS NULL AND assignee_user_id IS NOT NULL GROUP BY 1`, [id]);
    return { ...t, members: (t.members || []).map((m: any) => ({ ...m, openRecords: open.find((o: any) => o.u === m.userId)?.n || 0 })) };
  }

  async saveTeamMembers(council: string, user: string | null, id: string, dto: any) {
    await this.tenant.withUser(council, null, (c) => this.itTeam(c, id));
    await this.assignment.saveTeamSettings(council, user, id, dto);
    return this.team(council, id);
  }

  async removeTeam(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      await this.itTeam(c, id);
      const open = (await c.query(`SELECT count(*)::int AS n FROM property.itsm_record WHERE group_id=$1 AND closed_at IS NULL`, [id])).rows[0].n;
      if (open) throw new BadRequestException(`${open} open IT record(s) are with this team. Move them first.`);
      await c.query(`UPDATE property.sr_action_group SET is_active=false, updated_at=now() WHERE id=$1`, [id]);
      return { removed: true };
    });
  }

  /** The lists the screens need for their drop-downs, in one call. */
  async lookups(council: string) {
    const Q = (sql: string) => this.tenant.query<any>(council, sql).catch(() => []);
    const [categories, teams, statuses, classes, breachReasons, suppliers, contracts, users, services, software, forms] = await Promise.all([
      Q(`SELECT id, code, name, record_type AS "recordType", group_id AS "groupId" FROM property.itsm_category WHERE is_active ORDER BY sort_order, name`),
      Q(`SELECT id, name FROM property.sr_action_group WHERE domain='itsm' AND is_active ORDER BY sort_order, name`),
      Q(`SELECT record_type AS "recordType", code, label, is_final AS "isFinal", is_resolved AS "isResolved", pauses_clock AS "pausesClock" FROM property.itsm_status ORDER BY record_type, sort_order`),
      Q(`SELECT id, code, name, kind, attributes FROM property.itsm_ci_class WHERE is_active ORDER BY name`),
      Q(`SELECT code, label FROM property.sr_breach_reason WHERE is_active ORDER BY sort_order, label`),
      Q(`SELECT id, name FROM property.ap_creditor ORDER BY name LIMIT 2000`),
      Q(`SELECT id, COALESCE(contract_number, '') || ' ' || COALESCE(title, '') AS name, contractor_creditor_id AS "supplierId" FROM property.procurement_contract ORDER BY 2 LIMIT 2000`),
      Q(`SELECT id, display_name AS name FROM platform.app_user WHERE COALESCE(is_active, true) ORDER BY display_name LIMIT 3000`),
      Q(`SELECT id, name FROM property.itsm_catalogue_service WHERE is_active ORDER BY sort_order, name`),
      Q(`SELECT id, name FROM property.itsm_software WHERE is_active ORDER BY name`),
      Q(`SELECT key, name FROM meta.screen WHERE COALESCE(is_active, true) ORDER BY name LIMIT 500`),
    ]);
    return { categories, teams, statuses, classes, breachReasons, suppliers, contracts, users, services, software, forms,
      recordTypes: RECORD_TYPES, approvalRules: APPROVAL_RULES };
  }
}

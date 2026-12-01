import { sanitizeRichHtml, htmlToPlainText } from '../common/html-sanitize';
import { Injectable, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { SECRET, secrets } from '../identity/secret-store';
import { FeesService } from '../fees/fees.service';
import { CacheService, CACHE_NS, CACHE_TTL } from '../common/cache.service';
import { AttachmentStorageService, BlobDelivery } from '../storage/attachment-storage.service';
import { RecordMetadataService } from '../records/record-metadata.service';
import { sealBlob } from '../storage/blob-crypto';
import { randomUUID } from 'node:crypto';
import { NotificationsService } from '../notifications/notifications.service';
import { AiService } from '../ai/ai.service';
import { readPhoto, testPhotoPng, type PhotoReading } from './photo-read';
import { TriageService } from './triage.service';
import { makeThumbnail } from '../common/image-thumbnail';
import { GENERIC_TERMS, identityPhrases, settingTerms, sharedSubjectTerms, stemKey, verbStems } from './sr-vocab';
import { assertConfiguredUrl } from '../common/http-client';
import { ordinaryAttachmentType } from '../common/upload-types';

/* =============================================================================
 * SrService — Service Requests / CRM.
 *
 * A council's customer request management, linked to the rest of LGERP: every
 * request hangs off a customer and (usually) a property, is classified by a
 * request type that carries its own SLA + routing + workflow, and is driven from
 * Received → Under Investigation → Being Actioned → Finalised with a full audit
 * trail (status history, comments, communications) and a satisfaction rating.
 * ===========================================================================*/

const NEARLY_DUE_HOURS = 48;

/* The row ceiling the two lists on the satisfaction screen apply - the ratings
   register and the resident app feedback list. Named so the value the screen is
   told about is provably the value the query used. */
const RATINGS_CAP = 500;

/* The row ceiling on a breakdown drill-down. The screen needs no count endpoint
   for it: the breakdown it was clicked from already counted the slice in the
   database, so the screen compares the rows it was handed against that total. */
const BREAKDOWN_DRILL_CAP = 300;
const UUID_RE46 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

import { hasPermission } from '../auth/auth.decorators';
import { SrWorkflowEngine, OPERATORS, CONDITION_FIELDS, describeCondition } from './sr-workflow-engine.service';
import { SrRelatedService } from './sr-related.service';
import { SrAssignmentService } from './sr-assignment.service';
/** Build 39: formatted text from the request type editor, sanitised, or null when empty. */
function richOrNull(v: any): string | null { const h = v == null ? '' : sanitizeRichHtml(String(v)); return htmlToPlainText(h).trim() ? h : null; }

@Injectable()
export class SrService {
  constructor(
    private readonly tenant: TenantService,
    private readonly fees: FeesService,
    private readonly cache: CacheService,
    private readonly storage: AttachmentStorageService,
    private readonly notifications: NotificationsService,
    private readonly records: RecordMetadataService,
    private readonly ai: AiService,
    private readonly triageSvc: TriageService,
    private readonly engine: SrWorkflowEngine,
    private readonly assign: SrAssignmentService,
    private readonly related: SrRelatedService,
  ) {}

  // ---- reference data -------------------------------------------------------
  listStatuses(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, stage, is_open AS "isOpen", is_final AS "isFinal", color, sort_order AS "sortOrder"
         FROM property.sr_status WHERE is_active ORDER BY sort_order`);
  }
  listCategories(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, sort_order AS "sortOrder" FROM property.sr_category WHERE is_active ORDER BY sort_order, name`);
  }
  /**
   * THE ORG STRUCTURE (build 48, Changes for Claude version 12).
   *
   * Service Requests use the Org Structure set up in People & Payroll, and
   * nothing else: the operational structure's units, positions and levels. The
   * module's own Division, Department, Section and Team (sr_org_unit) are no
   * longer read. Each unit comes with the units above it, one per level
   * (property.v_org_unit_slots), and the names of the levels are the ones
   * People & Payroll uses (org_level), so a council that calls its second
   * level a Division sees Division here too.
   */
  async listOrgUnits(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT s.id, s.name, s.kind, property.org_level_name(u.structure_id, s.kind) AS "levelName", l.level_no AS "levelNo", u.parent_id AS "parentId",
              p.name AS "parentName", u.sort_order AS "sortOrder", s.path,
              s.directorate_id AS "directorateId", s.department_id AS "departmentId", s.section_id AS "sectionId", s.team_id AS "teamId",
              CASE WHEN s.kind IN ('executive','directorate') THEN 'directorate' WHEN s.kind = 'branch' THEN 'department'
                   WHEN s.kind = 'section' THEN 'section' ELSE 'team' END AS "slot"
         FROM property.v_org_unit_slots s JOIN property.org_unit u ON u.id = s.id
         LEFT JOIN property.org_unit p ON p.id = u.parent_id
         LEFT JOIN property.org_level l ON l.kind = s.kind
        WHERE s.is_active AND u.structure_id = property.workflow_structure('service_requests') ORDER BY l.level_no NULLS LAST, u.sort_order, s.name`);
    return rows;
  }
  /** What each slot is called in this council's Org Structure (People & Payroll, Org Structure levels). */
  async structureLevels(council: string) {
    /* Build 58: the level names of the structure Service Requests follows. */
    const lv = await this.tenant.query<any>(council, `SELECT l.kind, property.org_level_name(property.workflow_structure('service_requests'), l.kind) AS name FROM property.org_level l`)
      .catch(() => this.tenant.query<any>(council, `SELECT kind, name FROM property.org_level`)).catch(() => [] as any[]);
    const name = (k: string, d: string) => lv.find((l: any) => l.kind === k)?.name || d;
    const st = (await this.tenant.query<any>(council, `SELECT s.id, s.name FROM property.org_structure s WHERE s.id = property.workflow_structure('service_requests')`))[0] || null;
    return {
      structureId: st?.id || null, structure: st?.name || null,
      levels: [
        { slot: 'directorate', name: name('directorate', 'Directorate') },
        { slot: 'department', name: name('branch', 'Department') },
        { slot: 'section', name: name('section', 'Section') },
        { slot: 'team', name: name('team', 'Team') },
      ],
    };
  }

  async structureSetting(council: string) {
    const cur = (await this.tenant.query<any>(council, `SELECT restrict_visibility AS "restrictVisibility", notify_officer AS "notifyOfficer", updated_at AS "updatedAt" FROM property.sr_structure_setting WHERE id = 1`))[0] || { restrictVisibility: false, notifyOfficer: true };
    const lv = await this.structureLevels(council);
    /* The structure is not a choice any more: it is the Org Structure in People
       & Payroll. effectiveStructureId and usingDefault stay for older screens. */
    return { ...cur, structureId: lv.structureId, structure: lv.structure, levels: lv.levels, effectiveStructureId: lv.structureId, usingDefault: false };
  }
  /** The structure the module follows: always the Org Structure (the operational structure). */
  async effectiveStructure(council: string): Promise<string | null> {
    const r = (await this.tenant.query<any>(council, `SELECT property.workflow_structure('service_requests') AS id`))[0];
    return r?.id || null;
  }
  /**
   * WHO SEES WHICH REQUEST, by the Org Structure. With "follow the structure"
   * on, an officer sees the requests allocated to them and the ones they
   * created; a people leader also sees those allocated to the people whose
   * positions report up to theirs; and the manager of a unit sees every
   * request that belongs to that unit or a unit under it, allocated or not.
   * An administrator of Service Requests sees every request. Null means no
   * restriction.
   */
  async visibleTo(council: string, viewer?: { userId?: string | null; perms?: string[] } | null): Promise<(string[] & { units?: string[] }) | null> {
    if (!viewer?.userId || !UUID_RE46.test(viewer.userId)) return null;
    if (hasPermission(viewer.perms || [], 'requests.admin')) return null;
    const set = (await this.tenant.query<any>(council, `SELECT restrict_visibility AS r FROM property.sr_structure_setting WHERE id=1`))[0];
    if (!set?.r) return null;
    const out: string[] & { units?: string[] } = [viewer.userId, ...await this.teamUsers(council, viewer.userId)];
    out.units = await this.managedUnits(council, viewer.userId);
    return out;
  }
  /** The people the officer leads: whoever's position reports up to theirs in the Org Structure. */
  async teamUsers(council: string, userId: string): Promise<string[]> {
    if (!UUID_RE46.test(String(userId))) return [];
    const st = await this.effectiveStructure(council);
    const rows = await this.tenant.query<any>(council, `SELECT u AS id FROM property.structure_team_users($1::uuid, $2::uuid) u WHERE u IS NOT NULL AND u <> $1::uuid`, [userId, st]);
    return rows.map((r: any) => String(r.id)).filter((x: string) => UUID_RE46.test(x));
  }
  /** The units an officer manages in the Org Structure, and every unit under them. */
  async managedUnits(council: string, userId: string): Promise<string[]> {
    if (!UUID_RE46.test(String(userId))) return [];
    const rows = await this.tenant.query<any>(council,
      `SELECT DISTINCT d.id FROM property.org_unit u
         JOIN property.employee e ON e.position_id = u.manager_position_id AND e.app_user_id = $1 AND e.status <> 'terminated'
         CROSS JOIN LATERAL property.org_unit_descendants(u.id) d
        WHERE u.is_active AND u.structure_id = property.workflow_structure('service_requests')`, [userId]).catch(() => [] as any[]);
    return rows.map((r: any) => String(r.id)).filter((x: string) => UUID_RE46.test(x));
  }
  /**
   * Where an officer sits in the Org Structure: the unit of their position (or
   * where they are placed), with the Directorate, Department, Section and Team
   * above it.
   */
  async officerPlacement(c: any, userId: string): Promise<{ email: string | null; name: string | null; unitId: string | null; unit: string | null; directorate: string | null; department: string | null; section: string | null; team: string | null; path: string | null } | null> {
    if (!UUID_RE46.test(String(userId))) return null;
    const r = (await c.query(
      `SELECT u.email, u.display_name AS name, s.id AS "unitId", s.name AS unit, s.directorate, s.department, s.section, s.team, s.path
         FROM platform.app_user u LEFT JOIN property.v_org_unit_slots s ON s.id = property.sr_user_unit(u.id)
        WHERE u.id=$1`, [userId])).rows[0];
    if (!r?.unitId) return null;
    return { email: r.email || null, name: r.name || null, unitId: r.unitId, unit: r.unit, directorate: r.directorate || null, department: r.department || null, section: r.section || null, team: r.team || null, path: r.path || null };
  }
  /** Staff with a position (or a placement) in the Org Structure, for the Responsible Officer lookup. */
  async structureOfficers(council: string, q?: string) {
    const like = q ? `%${String(q).trim()}%` : null;
    return this.tenant.query<any>(council,
      `SELECT x.id, x.name, x.email, x.position, s.id AS "unitId", s.name AS unit, s.directorate, s.department, s.section, s.team, s.path
         FROM (SELECT DISTINCT ON (u.id) u.id, u.display_name AS name, u.email, pos.title AS position, property.sr_user_unit(u.id) AS unit_id
                 FROM property.employee e JOIN platform.app_user u ON u.id=e.app_user_id AND u.is_active
                 LEFT JOIN property.position pos ON pos.id=e.position_id
                WHERE e.status <> 'terminated'
                  AND ($1::text IS NULL OR u.display_name ILIKE $1 OR u.email ILIKE $1 OR pos.title ILIKE $1)
                ORDER BY u.id) x
         JOIN property.v_org_unit_slots s ON s.id = x.unit_id
        ORDER BY x.name LIMIT 2000`, [like]);
  }
  /** The visibility as a predicate. Every id is checked as a UUID first, so it can be written in. */
  visSql(vis: string[] | null, me?: string | null): string {
    if (!vis) return '';
    const ids = vis.filter((x) => UUID_RE46.test(x)).map((x) => `'${x}'`).join(',') || `'00000000-0000-0000-0000-000000000000'`;
    const units = ((vis as any).units || []).filter((x: string) => UUID_RE46.test(x)).map((x: string) => `'${x}'`).join(',');
    return ` AND (sr.officer_user_id IN (${ids})${me && UUID_RE46.test(me) ? ` OR sr.created_by='${me}'` : ''}${units ? ` OR sr.structure_unit_id IN (${units})` : ''})`;
  }
  /** The two switches. The structure itself is the Org Structure and is not chosen here (build 48). */
  async saveStructureSetting(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`INSERT INTO property.sr_structure_setting (id, updated_at, updated_by) VALUES (1, now(), $1) ON CONFLICT (id) DO UPDATE SET updated_at = now(), updated_by = EXCLUDED.updated_by`, [user]);
      if (typeof dto?.restrictVisibility === 'boolean' || typeof dto?.notifyOfficer === 'boolean') {
        await c.query(`UPDATE property.sr_structure_setting SET restrict_visibility=COALESCE($1, restrict_visibility), notify_officer=COALESCE($2, notify_officer) WHERE id=1`,
          [typeof dto.restrictVisibility === 'boolean' ? dto.restrictVisibility : null, typeof dto.notifyOfficer === 'boolean' ? dto.notifyOfficer : null]);
      }
      const st = (await c.query(`SELECT property.workflow_structure('service_requests') AS id`)).rows[0]?.id || null;
      return { structureId: st, units: 0 };
    });
  }
  /** Action groups (teams), each tied to an Org Structure unit (build 48: not a Service Requests unit). */
  listActionGroups(council: string) {
    return this.tenant.query(council,
      `SELECT ag.id, ag.code, ag.name, ag.email, ag.structure_unit_id AS "structureUnitId", s.name AS "structureUnit", s.path AS "structurePath",
              ag.structure_unit_id AS "orgUnitId", s.name AS "orgUnit",
              (SELECT count(*)::int FROM property.sr_request_type t WHERE t.action_group_id=ag.id) AS "typeCount"
         FROM property.sr_action_group ag LEFT JOIN property.v_org_unit_slots s ON s.id=ag.structure_unit_id
        WHERE ag.is_active AND ag.domain = 'requests' ORDER BY ag.sort_order, ag.name`);  // IT teams (build 41) are on IT Service Management
  }
  /** Create or edit an action group (name, group email, Org Structure unit). */
  async saveActionGroup(council: string, user: string | null, dto: any) {
    if (!dto.name?.trim()) throw new BadRequestException('An action group needs a name');
    const unitIn = dto.structureUnitId !== undefined ? dto.structureUnitId : dto.orgUnitId;
    const res = await this.tenant.withUser(council, user, async (c) => {
      const unit = unitIn ? String(unitIn) : null;
      if (unit && !(await c.query(`SELECT 1 FROM property.org_unit WHERE id::text=$1 AND structure_id = property.workflow_structure('service_requests')`, [unit])).rowCount) {
        throw new BadRequestException('Choose a unit of the Org Structure (People & Payroll, Org Structure).');
      }
      if (dto.id) {
        await c.query(`UPDATE property.sr_action_group SET name=$2, email=$3, structure_unit_id=$4, sort_order=$5 WHERE id=$1`,
          [dto.id, dto.name.trim(), dto.email || null, unit, Number(dto.sortOrder) || 100]);
        return { id: dto.id as string };
      }
      const code = String(dto.code || dto.name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
      const dup = (await c.query(`SELECT 1 FROM property.sr_action_group WHERE code=$1`, [code])).rowCount;
      if (dup) throw new BadRequestException(`An action group with code "${code}" already exists.`);
      const r = await c.query(`INSERT INTO property.sr_action_group (code, name, email, structure_unit_id, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [code, dto.name.trim(), dto.email || null, unit, Number(dto.sortOrder) || 100]);
      return { id: r.rows[0].id as string, code };
    });
    /* Its members follow the unit, and a type that has no Responsible Officer takes the team's unit. */
    if (unitIn) await this.assign.syncFromStructure(council, res.id).catch(() => undefined);
    await this.tenant.query(council, `SELECT property.sr_refresh_structure_units()`).catch(() => undefined);
    return res;
  }
  /** Delete an action group — blocked while service-request types route to it. */
  deleteActionGroup(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const used = (await c.query(`SELECT count(*)::int n FROM property.sr_request_type WHERE action_group_id=$1`, [id])).rows[0].n;
      if (used > 0) throw new BadRequestException(`${used} request type(s) route to this action group — reassign them first.`);
      await c.query(`DELETE FROM property.sr_action_group WHERE id=$1`, [id]);
      return { deleted: true };
    });
  }
  listVendors(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, email, phone FROM property.sr_vendor WHERE is_active ORDER BY sort_order, name`);
  }
  listWorkflows(council: string) {
    return this.tenant.query(council,
      `SELECT w.id, w.code, w.name, w.is_default AS "isDefault", w.version, w.state, w.family_code AS "familyCode",
              (SELECT d.id FROM property.sr_workflow d WHERE d.family_code=w.family_code AND d.state='draft') AS "draftId"
         FROM property.sr_workflow w WHERE w.is_active AND w.state='published' ORDER BY w.name`);
  }
  async workflowSteps(council: string, workflowId: string) {
    return this.tenant.query(council,
      `SELECT ws.seq, ws.name, ws.sla_hours AS "slaHours", ws.is_terminal AS "isTerminal",
              s.id AS "statusId", s.code AS "statusCode", s.name AS "statusName", s.stage, s.color
         FROM property.sr_workflow_step ws JOIN property.sr_status s ON s.id=ws.status_id
        WHERE ws.workflow_id=$1 ORDER BY ws.seq`, [workflowId]);
  }
  listOfficers(council: string) {
    return this.tenant.query(council,
      `SELECT id, display_name AS "name", email FROM platform.app_user WHERE is_active AND NOT is_service_account ORDER BY display_name`);
  }

  // ---- request types (catalogue) --------------------------------------------
  // A type is "selectable" (offerable for a new request) when it is active and
  // within its availability window (available_from … expiry_date). The admin
  // catalogue shows everything with a status; the create picker / AI use only
  // selectable types.
  private static readonly SELECTABLE = `t.is_active AND (t.available_from IS NULL OR t.available_from <= current_date) AND (t.expiry_date IS NULL OR t.expiry_date >= current_date)`;

  listTypes(council: string, q?: string, opts: { selectable?: boolean; publicOnly?: boolean; kind?: string } = {}) {
    const params: any[] = []; const conds: string[] = [];
    if (opts.selectable) conds.push(SrService.SELECTABLE);
    if (opts.publicOnly) conds.push('t.is_public');
    if (opts.kind) { params.push(opts.kind); conds.push(`t.kind = $${params.length}`); }
    if (q) { params.push(`%${q}%`); conds.push(`(t.name ILIKE $${params.length} OR t.synonyms ILIKE $${params.length} OR c.name ILIKE $${params.length})`); }
    const where = conds.length ? conds.join(' AND ') : 'TRUE';
    return this.tenant.query(council,
      `SELECT t.id, t.code, t.name, t.public_description AS "publicDescription", t.synonyms,
              t.fee_amount AS "feeAmount", t.response_minutes AS "responseMinutes", t.sla_minutes AS "slaMinutes",
              t.expiry_date AS "expiryDate", t.available_from AS "availableFrom", t.is_active AS "isActive", t.is_public AS "isPublic",
              t.responsible_email AS "responsibleEmail", t.actioning_officer_email AS "actioningOfficerEmail",
              t.is_possible_claim AS "isPossibleClaim", t.is_possible_hazard AS "isPossibleHazard",
              t.overview, t.information_required AS "informationRequired", t.action_by_council AS "actionByCouncil",
              t.immediate_action AS "immediateAction", t.customer_instructions AS "customerInstructions",
              t.icon, t.sla_editable AS "slaEditable", t.location_mode AS "locationMode", t.kind,
              t.duplicate_window_days AS "duplicateWindowDays",
              /* Whether this type is shown to residents AS A REFERRAL — in the
                 list, but opening to "who looks after this" instead of a form.
                 Read here rather than on a route of its own because the admin
                 grid has to show it beside isPublic: the two are mutually
                 exclusive and an officer needs to see both to understand why
                 one of them is refusing. Note it is NOT in the saveType column
                 list, deliberately — it is set through its own route, which
                 checks the type has an authority to name first, and a full-row
                 upsert that happened not to carry the flag would silently
                 switch a resident's answer off. */
              t.show_as_referral AS "showAsReferral",
              t.fee_structure_id AS "feeStructureId", fs.code AS "feeStructureCode", fs.name AS "feeStructure",
              (${SrService.SELECTABLE}) AS "selectable",
              CASE WHEN NOT t.is_active THEN 'inactive'
                   WHEN t.expiry_date IS NOT NULL AND t.expiry_date < current_date THEN 'expired'
                   WHEN t.available_from IS NOT NULL AND t.available_from > current_date THEN 'scheduled'
                   ELSE 'active' END AS "status",
              c.id AS "categoryId", c.name AS "category", ag.id AS "actionGroupId", ag.name AS "actionGroup",
              v.id AS "vendorId", v.name AS "vendor",
              /* Build 48: the Org Structure unit, from the Responsible Officer's position. */
              t.structure_unit_id AS "structureUnitId", su.name AS "structureUnit", su.path AS "structurePath",
              su.directorate_id AS "directorateId", su.directorate, su.department_id AS "departmentId", su.department,
              su.section_id AS "sectionId", su.section, su.team_id AS "teamId", su.team,
              t.responsible_officer_user_id AS "responsibleOfficerId", ro.display_name AS "responsibleOfficer",
              w.id AS "workflowId", w.name AS "workflow"
         FROM property.sr_request_type t
         LEFT JOIN platform.app_user ro ON ro.id=t.responsible_officer_user_id
         LEFT JOIN property.sr_category c ON c.id=t.category_id
         LEFT JOIN property.sr_action_group ag ON ag.id=t.action_group_id
         LEFT JOIN property.v_org_unit_slots su ON su.id=t.structure_unit_id
         LEFT JOIN property.sr_vendor v ON v.id=t.vendor_id
         LEFT JOIN property.sr_workflow w ON w.id=t.workflow_id
         LEFT JOIN property.fee_structure fs ON fs.id=t.fee_structure_id
        WHERE ${where} ORDER BY t.sort_order, t.name`, params);
  }

  async saveType(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto.name) throw new BadRequestException('A request type needs a name');
      const cat = dto.categoryId || (dto.categoryCode ? (await c.query(`SELECT id FROM property.sr_category WHERE code=$1`, [dto.categoryCode])).rows[0]?.id : null);
      const wf = dto.workflowId || (await c.query(`SELECT id FROM property.sr_workflow WHERE is_default LIMIT 1`)).rows[0]?.id || null;
      const fields = [dto.name, dto.publicDescription || null, dto.synonyms || null, dto.feeAmount ?? null,
        dto.responseMinutes ?? null, dto.slaMinutes ?? null, dto.expiryDate || null, dto.responsibleEmail || null,
        dto.actioningOfficerEmail || null, cat, dto.actionGroupId || null, null /* build 48: the old Service Requests unit is not written */, dto.vendorId || null,
        wf, dto.isPossibleClaim === true, dto.isPossibleHazard === true,
        /* Build 39: the Guidance and Customer fields are formatted text, cleaned on the way in. */
        richOrNull(dto.overview), richOrNull(dto.informationRequired), richOrNull(dto.actionByCouncil), richOrNull(dto.immediateAction),
        richOrNull(dto.customerInstructions), dto.icon || null, null, null,
        dto.slaEditable === false ? false : true,
        dto.isPublic === true, dto.availableFrom || null, dto.isActive === false ? false : true,
        ['required', 'optional', 'none'].includes(dto.locationMode) ? dto.locationMode : 'optional',
        dto.duplicateWindowDays != null && dto.duplicateWindowDays !== '' ? Math.max(1, Math.min(Math.round(Number(dto.duplicateWindowDays)), 365)) : null];
      let savedId: string, savedCode: string | undefined;
      if (dto.id) {
        await c.query(
          `UPDATE property.sr_request_type SET name=$2, public_description=$3, synonyms=$4, fee_amount=$5, response_minutes=$6,
             sla_minutes=$7, expiry_date=$8, responsible_email=$9, actioning_officer_email=$10, category_id=$11,
             action_group_id=$12, org_unit_id=COALESCE($13, org_unit_id), vendor_id=$14, workflow_id=$15, is_possible_claim=$16, is_possible_hazard=$17,
             overview=$18, information_required=$19, action_by_council=$20, immediate_action=$21, customer_instructions=$22,
             icon=$23, division_id=COALESCE($24, division_id), section_id=COALESCE($25, section_id), sla_editable=$26, is_public=$27, available_from=$28, is_active=$29, location_mode=$30,
             duplicate_window_days=$31 WHERE id=$1`,
          [dto.id, ...fields]);
        savedId = dto.id;
      } else {
        const code = dto.code || ('TYPE_' + String(dto.name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40) + '_' + Math.floor(1000 + (dto.name.length * 37) % 9000));
        const r = await c.query(
          `INSERT INTO property.sr_request_type (code, name, public_description, synonyms, fee_amount, response_minutes, sla_minutes,
             expiry_date, responsible_email, actioning_officer_email, category_id, action_group_id, org_unit_id, vendor_id, workflow_id, is_possible_claim, is_possible_hazard,
             overview, information_required, action_by_council, immediate_action, customer_instructions, icon, division_id, section_id, sla_editable,
             is_public, available_from, is_active, location_mode, duplicate_window_days)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31) RETURNING id`,
          [code, ...fields]);
        savedId = r.rows[0].id; savedCode = code;
      }
      // A request type can price through a composable fee STRUCTURE instead of a
      // single flat fee_amount. Set it separately so we don't disturb the fixed
      // parameter list above. `undefined` leaves it untouched; explicit null clears.
      if (dto.feeStructureId !== undefined) {
        await c.query(`UPDATE property.sr_request_type SET fee_structure_id=$2 WHERE id=$1`,
          [savedId, dto.feeStructureId || null]);
      }
      /* Build 48 (Changes v12): the Responsible Officer is a person in the Org
         Structure (People & Payroll). The type's unit is the unit their position
         sits in, and its Directorate, Department, Section and Team are that unit
         and the ones above it. Nobody types them: they follow the officer, and
         move when the officer does. The officer's email is the responsible email. */
      if (dto.responsibleOfficerId !== undefined) {
        const off = dto.responsibleOfficerId && UUID_RE46.test(String(dto.responsibleOfficerId)) ? String(dto.responsibleOfficerId) : null;
        if (dto.responsibleOfficerId && !off) throw new BadRequestException('Choose the Responsible Officer from the staff in the Org Structure.');
        if (off) {
          const placed = await this.officerPlacement(c, off);
          if (!placed) {
            const who = (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [off])).rows[0]?.display_name || 'That officer';
            throw new BadRequestException(`${who} has no position in the Org Structure, so the request type cannot take its Directorate, Department, Section and Team from them. Give them a position in People & Payroll, Org Structure first.`);
          }
          await c.query(`UPDATE property.sr_request_type SET responsible_officer_user_id=$2, responsible_email=COALESCE($3, responsible_email) WHERE id=$1`, [savedId, off, placed.email]);
        } else {
          await c.query(`UPDATE property.sr_request_type SET responsible_officer_user_id=NULL WHERE id=$1`, [savedId]);
        }
      }
      /* The unit, and the open requests of this type, follow the officer (or the team's unit). */
      await c.query(`SELECT property.sr_refresh_structure_units()`);
      // kind: 'service' (default) or 'councillor'. Set separately so the fixed
      // parameter lists above stay untouched; on create the column default applies
      // when no kind is given, and an update leaves it alone unless provided.
      if (dto.kind !== undefined) {
        await c.query(`UPDATE property.sr_request_type SET kind=$2 WHERE id=$1`,
          [savedId, dto.kind === 'councillor' ? 'councillor' : 'service']);
      }
      // Rebuild the intake fields (structured questions) if provided.
      const used = new Set<string>(); let seq = 0;
      if (Array.isArray(dto.fields)) {
        await c.query(`DELETE FROM property.sr_type_field WHERE type_id=$1`, [savedId]);
        for (const fd of dto.fields) {
          if (!fd?.label?.trim()) continue;
          seq += 1;
          let key = String(fd.fieldKey || fd.label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || `field_${seq}`;
          while (used.has(key)) key = `${key}_${seq}`;
          used.add(key);
          const ftype = ['text', 'textarea', 'number', 'date', 'select', 'phone', 'checkbox'].includes(fd.fieldType) ? fd.fieldType : 'text';
          await c.query(
            `INSERT INTO property.sr_type_field (type_id, seq, field_key, label, field_type, options, is_required, help_text, show_public)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [savedId, seq, key, fd.label.trim(), ftype, fd.options || null, fd.isRequired === true, fd.helpText || null, fd.showPublic === false ? false : true]);
        }
      }
      // When a fee structure is linked, make sure each of its drivers is collected
      // as an intake question so lodging the request gathers what the engine needs
      // to price it. We only ADD missing driver fields (keyed by the driver key),
      // never overwriting questions the admin authored.
      if (dto.feeStructureId) {
        const existing = new Set((await c.query(
          `SELECT field_key FROM property.sr_type_field WHERE type_id=$1`, [savedId])).rows.map((r: any) => r.field_key));
        let maxSeq = (await c.query(`SELECT COALESCE(max(seq),0) AS m FROM property.sr_type_field WHERE type_id=$1`, [savedId])).rows[0].m;
        const drivers = (await c.query(
          `SELECT key, label, input_type, sort_order FROM property.fee_structure_driver
             WHERE structure_id=$1 ORDER BY sort_order, label`, [dto.feeStructureId])).rows;
        for (const d of drivers) {
          if (existing.has(d.key)) continue;
          maxSeq += 1;
          const ftype = d.input_type === 'dates' ? 'date' : d.input_type === 'boolean' ? 'checkbox' : 'number';
          await c.query(
            `INSERT INTO property.sr_type_field (type_id, seq, field_key, label, field_type, options, is_required, help_text, show_public)
             VALUES ($1,$2,$3,$4,$5,NULL,$6,$7,true)`,
            [savedId, maxSeq, d.key, d.label, ftype, ftype === 'number', 'Used to calculate the fee for this request.']);
        }
      }
      return dto.id ? { id: savedId } : { id: savedId, code: savedCode };
    });
  }

  /* ===========================================================================
   * BULK EDITING THE REQUEST-TYPE CATALOGUE
   *
   * A council setting its catalogue up changes dozens of types in a sitting, and
   * until now every one of them was a round trip through the type drawer. This
   * is the narrow route behind the bulk bar on Manage Request Types.
   *
   * ---- Why it is NOT a loop over saveType ------------------------------------
   * `saveType` is a full-row upsert: it writes name, synonyms, fee, SLA, routing,
   * guidance, availability and about twenty other columns in one statement, and
   * it rebuilds the intake fields when the caller sends any. Running it once per
   * id to flip one boolean would be a read-modify-write per row, so it would
   * overwrite whatever a colleague had changed in the drawer since the browser
   * loaded the grid, and it would silently blank any column the grid had not
   * happened to load. This route names ONE column and writes only that column.
   *
   * ---- Why the whole call is refused rather than partly applied --------------
   * The EDRMS queue makes the opposite bargain, deliberately: requeueing twenty
   * documents where one has since been captured should still move the other
   * nineteen, because each document is its own piece of operational work and the
   * nineteen are real progress.
   *
   * A CATALOGUE IS NOT LIKE THAT. An officer who ticks twelve types and says
   * "make these public" is making one decision about one set. Applying ten of it
   * leaves the catalogue in a state nobody chose, with the resident app and the
   * AI classifier already following the half that went through, and undoing it
   * means working out which ten. Refusing costs nothing by comparison: nothing
   * has moved, the refusal names each id and why, and the officer unticks the
   * two and runs it again. So anything this route cannot do refuses the lot, in
   * one transaction, and says what stopped it.
   *
   * ---- Safe to call twice ---------------------------------------------------
   * The value is stated absolutely rather than toggled, so a second identical
   * call writes nothing and reports every type as unchanged. That is also why
   * the result counts CHANGED rather than rows touched: a type that was already
   * public and stays public is not a change, and an officer who is told "12
   * updated" when two of them were already right learns not to trust the number.
   * ======================================================================== */

  /** The one column a bulk action may set. Anything else stays a per-type edit. */
  private static readonly BULK_FIELDS = {
    isPublic: 'is_public',
    isActive: 'is_active',
    actionGroupId: 'action_group_id',
    slaMinutes: 'sla_minutes',
    /* Build 48: the Responsible Officer, which places the type in the Org Structure. */
    responsibleOfficerId: 'responsible_officer_user_id',
  } as const;

  async bulkUpdateTypes(council: string, user: string | null, dto: Record<string, unknown>) {
    const field = String(dto?.field ?? '') as keyof typeof SrService.BULK_FIELDS;
    const column = SrService.BULK_FIELDS[field];
    if (!column) {
      throw new BadRequestException(
        'A bulk change has to name one of the fields this screen can set in bulk: whether the type is public, whether it is active, '
        + 'its action group, its service duration, or its Responsible Officer.');
    }
    const preview = dto?.preview === true;
    const ids = this.bulkIds(dto?.ids);
    const value = this.bulkValue(field, dto?.value);

    return this.tenant.withUser(council, user, async (c) => {
      // FOR UPDATE only when we are actually going to write. A preview is a
      // read, and taking row locks to draw a confirmation screen would hold them
      // for as long as the officer spends reading it.
      const rows = (await c.query(
        `SELECT id, code, name, kind, is_public, is_active, action_group_id, sla_minutes, responsible_officer_user_id
           FROM property.sr_request_type WHERE id = ANY($1::uuid[])${preview ? '' : ' FOR UPDATE'}`, [ids])).rows;
      const byId = new Map<string, any>(rows.map((r: any) => [String(r.id), r]));

      // The target's name in words, resolved once. An action group that does not
      // exist (or one a council has retired) refuses the whole call: routing new
      // requests at a group nobody reads is worse than not routing them at all.
      let groupName: string | null = null;
      if (field === 'actionGroupId' && value) {
        /*
         * FOR UPDATE, and it is the difference between a refusal and a hope.
         *
         * The refusal below exists because routing new requests at a team that is
         * no longer reading them is worse than not routing them at all. Read
         * without a lock, it could only speak for the instant it ran: another
         * officer deactivating the group in the next millisecond (which is a
         * plausible pair of actions, because tidying the groups and re-routing
         * the types off them is the same afternoon's work) committed after this
         * transaction had already decided the group was fine, and up to 200
         * request types were left pointing at it. Every request lodged against
         * any of them afterwards was stamped with a group nobody reads, and
         * nothing on any screen said so.
         *
         * The row lock holds the group still until this transaction commits, so
         * the check and the writes it guards are decided together. It is one row
         * and it is held only as long as the update itself. A preview takes no
         * lock at all, for the reason given above the SELECT.
         */
        const g = (await c.query(
          `SELECT name, is_active FROM property.sr_action_group WHERE id=$1${preview ? '' : ' FOR UPDATE'}`, [value])).rows[0];
        if (!g) throw new BadRequestException('That action group no longer exists. Reload the screen and choose one from the list.');
        if (g.is_active === false) {
          throw new BadRequestException(
            `"${g.name}" is not an active action group, so new requests routed to it would sit with a team that is no longer reading them.`);
        }
        groupName = g.name;
      }

      /* Build 48: a Responsible Officer has to hold a position in the Org Structure,
         because that is where the types take their Directorate, Department,
         Section and Team from. groupName carries the officer's name and place. */
      if (field === 'responsibleOfficerId' && value) {
        const o = (await c.query(
          `SELECT u.display_name, s.path FROM platform.app_user u LEFT JOIN property.v_org_unit_slots s ON s.id = property.sr_user_unit(u.id) WHERE u.id=$1 AND u.is_active`, [value])).rows[0];
        if (!o) throw new BadRequestException('That officer is not an active sign-in. Choose one from the list.');
        if (!o.path) throw new BadRequestException(`${o.display_name} has no position in the Org Structure, so the request types cannot take their place from them. Give them a position in People & Payroll, Org Structure first.`);
        groupName = `${o.display_name} (${o.path})`;
      }
      // How much work is already open against each type, so the confirmation can
      // say what happens to it instead of leaving an officer to guess. Open =
      // lodged, not finalised and not deleted; a draft is not yet anybody's work.
      const openCounts = new Map<string, number>();
      for (const r of (await c.query(
        `SELECT type_id, count(*)::int AS n FROM property.service_request
          WHERE type_id = ANY($1::uuid[]) AND is_draft = false AND deleted_at IS NULL AND finalised_date IS NULL
          GROUP BY type_id`, [ids])).rows) openCounts.set(String(r.type_id), Number(r.n));

      const refused: Array<{ id: string; name: string | null; detail: string }> = [];
      const outcomes: Array<Record<string, unknown>> = [];
      const changing: string[] = [];

      for (const id of ids) {
        const row = byId.get(id);
        if (!row) {
          refused.push({ id, name: null, detail: 'There is no request type with that id. Somebody may have deleted it since this screen was loaded.' });
          continue;
        }
        /* A COUNCILLOR TYPE IS NEVER PUBLIC, and this is a refusal rather than a
         * warning. The two catalogues never cross: a councillor request is
         * referred by a councillor, `assertLodgeableType` requires kind
         * 'service', and the resident app's classifier reads service types only.
         * Publishing one would therefore not make it lodgeable. It would only
         * put it in the "public types" lists that feed reporting and the catalogue
         * exports, where it would read as something a resident can report. */
        if (field === 'isPublic' && value === true && row.kind === 'councillor') {
          refused.push({
            id, name: row.name,
            detail: `"${row.name}" is a councillor request type, and councillor types are never offered to residents. A resident's `
              + 'version of this request belongs in the service catalogue as its own type.',
          });
          continue;
        }
        const current = row[column];
        const same = field === 'actionGroupId' || field === 'responsibleOfficerId'
          ? String(current ?? '') === String(value ?? '')
          : current === value;
        if (!same) changing.push(id);
        outcomes.push({
          id, code: row.code, name: row.name, changed: !same,
          openRequests: openCounts.get(id) ?? 0,
          detail: this.bulkOutcomeSentence(field, value, row, !same, openCounts.get(id) ?? 0, groupName),
        });
      }

      if (refused.length) {
        throw new BadRequestException({
          code: 'SR_BULK_REFUSED',
          message: `Nothing was changed. ${refused.length} of the ${ids.length} request types you chose cannot be changed this way: `
            + refused.map((r) => r.detail).join(' '),
          refused,
        });
      }

      /* PUBLISHING HAS TO BE SAID OUT LOUD, because "public" is not a display
       * flag. It decides whether a resident can lodge the type at all AND
       * whether the AI intake will ever classify a resident's words as it: the
       * classifier's candidate set is the types that are public, active and of
       * kind 'service'. Several types in a council catalogue are not public on
       * purpose (asbestos, illegal building work, industrial pollution,
       * biosecurity, a dog attack) because they are regulatory matters a council
       * opens with a statement rather than a web form, and a dog attack may still
       * be happening while the resident is typing. Bulk-publishing that set by
       * accident would put statutory matters on a public web form and rewire the
       * classifier in the same click, with nothing on screen saying so.
       *
       * So the caller has to have SEEN the list. The refusal names every type
       * that would become lodgeable, which is what the screen puts in front of
       * the officer and what a scripted caller gets back instead of a count. A
       * call that changes nothing needs no acknowledgement, which is what keeps
       * a repeat call safe. */
      const needsAck = field === 'isPublic' && value === true && changing.length > 0;
      if (needsAck && !preview && dto?.acknowledgePublic !== true) {
        const names = changing.map((id) => byId.get(id)?.name).filter(Boolean);
        throw new BadRequestException({
          code: 'SR_BULK_PUBLISH_UNACKNOWLEDGED',
          message: 'Nothing was changed. Making a request type public lets any resident lodge it in the app and lets the AI intake '
            + 'classify a resident\'s words as it, and some types are deliberately not public because they are regulatory matters a '
            + `council takes by phone or over the counter. Confirm that every one of these should be lodgeable online: ${names.join(', ')}.`,
          types: changing.map((id) => ({ id, name: byId.get(id)?.name ?? null })),
        });
      }

      if (!preview && changing.length) {
        await c.query(
          `UPDATE property.sr_request_type SET ${column} = $2 WHERE id = ANY($1::uuid[])`,
          [changing, value]);
        if (field === 'responsibleOfficerId') {
          if (value) await c.query(`UPDATE property.sr_request_type SET responsible_email = COALESCE((SELECT email FROM platform.app_user WHERE id=$2), responsible_email) WHERE id = ANY($1::uuid[])`, [changing, value]);
          await c.query(`SELECT property.sr_refresh_structure_units()`);
        }
      }

      const unchanged = outcomes.length - changing.length;
      return {
        field, value, applied: !preview,
        changed: changing.length,
        unchanged,
        openRequests: changing.reduce((t, id) => t + (openCounts.get(id) ?? 0), 0),
        requiresAcknowledgement: needsAck,
        outcomes,
        detail: preview
          ? (changing.length
            ? `Nothing has been changed yet. ${this.bulkCountWords(changing.length, ids.length)} would change`
              + (unchanged ? `, and ${unchanged} already ${unchanged === 1 ? 'reads' : 'read'} that way and would be left alone.` : '.')
            : `Nothing would change. All ${ids.length} request type${ids.length === 1 ? '' : 's'} you chose already read that way.`)
          : (changing.length
            ? `${this.bulkCountWords(changing.length, ids.length)} changed`
              + (unchanged ? `, and ${unchanged} already read that way and ${unchanged === 1 ? 'was' : 'were'} left alone.` : '.')
            : `Nothing changed. All ${ids.length} request type${ids.length === 1 ? '' : 's'} you chose already read that way.`),
      };
    });
  }

  private bulkCountWords(changed: number, total: number) {
    return `${changed} of the ${total} request type${total === 1 ? '' : 's'} you chose`;
  }

  /** The ids, checked before anything touches the database. */
  private bulkIds(raw: unknown): string[] {
    const list = Array.isArray(raw) ? raw.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
    if (!list.length) throw new BadRequestException('Choose at least one request type first.');
    // 200 is comfortably more than any council's catalogue and still small
    // enough that a mistake is a mistake somebody can read back.
    if (list.length > 200) throw new BadRequestException('Up to 200 request types at a time. Work a long catalogue through in pages so a mistake is a small one.');
    const bad = list.find((x) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x));
    if (bad) throw new BadRequestException(`"${bad}" is not a request type id.`);
    return Array.from(new Set(list));
  }

  /** The new value, normalised to what the column holds, or a refusal saying why. */
  private bulkValue(field: keyof typeof SrService.BULK_FIELDS, raw: unknown): boolean | string | number | null {
    if (field === 'isPublic' || field === 'isActive') {
      if (raw !== true && raw !== false) throw new BadRequestException('Say whether these request types should be turned on or off.');
      return raw;
    }
    if (field === 'actionGroupId' || field === 'responsibleOfficerId') {
      const v = raw == null || raw === '' ? null : String(raw).trim();
      if (field === 'responsibleOfficerId' && v && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) {
        throw new BadRequestException('That is not an officer. Choose one from the list.');
      }
      if (v && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) {
        throw new BadRequestException('That is not an action group. Choose one from the list.');
      }
      return v;
    }
    // Service duration. Held in minutes, chosen in whole days on every screen
    // that shows it, and a year is the outer bound a service standard can
    // sensibly claim.
    if (raw == null || raw === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 365 * 1440) {
      throw new BadRequestException('A service duration is a whole number of days, between one day and a year.');
    }
    return n;
  }

  /**
   * What this change means for THIS type, in a sentence an officer reads.
   *
   * Written per type rather than once for the batch because the interesting part
   * is per type: how much open work it carries, and whether it is active, which
   * decides whether making it public puts it in front of a resident today or
   * leaves it waiting.
   */
  private bulkOutcomeSentence(
    field: keyof typeof SrService.BULK_FIELDS,
    value: boolean | string | number | null,
    row: any, changed: boolean, open: number, groupName: string | null,
  ): string {
    const name = row.name;
    const work = open === 1 ? 'The 1 request already open against it' : `The ${open} requests already open against it`;
    if (field === 'isPublic') {
      if (!changed) return `"${name}" is already ${value ? 'public' : 'not public'}, so nothing changes for it.`;
      if (value) {
        return `"${name}" is now offered in the resident app, and the AI intake can classify a resident's words as it.`
          + (row.is_active === false ? ' It stays hidden from residents until it is made active as well.' : '');
      }
      return `"${name}" is no longer offered in the resident app, and a resident who describes it is told to contact the council `
        + `instead of having it classified as something else.${open ? ` ${work} carries on as normal.` : ''}`;
    }
    if (field === 'isActive') {
      if (!changed) return `"${name}" is already ${value ? 'active' : 'inactive'}, so nothing changes for it.`;
      if (value) return `"${name}" can be chosen for new requests again.`;
      return `"${name}" can no longer be chosen for a new request by staff, by a resident or by the AI intake.`
        + (open ? ` ${work} keeps its type, its officer, its workflow and its due date, and staff carry on working ${open === 1 ? 'it' : 'them'} to the end.` : '')
        + ' Its records sentence is unaffected: retention is mapped against the type\'s code, which an inactive type keeps.';
    }
    if (field === 'actionGroupId') {
      if (!changed) return `"${name}" already routes to ${groupName ? `"${groupName}"` : 'no action group'}, so nothing changes for it.`;
      return `"${name}" now routes new requests to ${groupName ? `"${groupName}"` : 'no action group'}.`
        + (open ? ` ${work} stays with the team already working ${open === 1 ? 'it' : 'them'}, because a request's action group is stamped on it when it is created.` : '');
    }
    if (field === 'responsibleOfficerId') {
      if (!changed) return `"${name}" already has ${groupName || 'no Responsible Officer'}, so nothing changes for it.`;
      return value
        ? `"${name}" now belongs to ${groupName}, and takes its Directorate, Department, Section and Team from there.`
          + (open ? ` ${work} moves with it, and any of ${open === 1 ? 'it' : 'them'} with no officer go to the new Responsible Officer when next lodged or allocated.` : '')
        : `"${name}" has no Responsible Officer now, so it takes the unit of its action group, if that has one.`;
    }
    const days = value == null ? null : Math.round(Number(value) / 1440);
    if (!changed) return `"${name}" already allows ${days == null ? 'no service duration' : `${days} day${days === 1 ? '' : 's'}`}, so nothing changes for it.`;
    return `"${name}" now allows ${days == null ? 'no service duration, so a new request of this type is given no due date' : `${days} day${days === 1 ? '' : 's'}`}.`
      + (open ? ` ${work} keeps the due date it was already given, so nothing on the overdue list moves.` : '');
  }

  async deleteType(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const used = (await c.query(`SELECT 1 FROM property.service_request WHERE type_id=$1 LIMIT 1`, [id])).rowCount;
      if (used) throw new BadRequestException('This request type is in use and cannot be deleted — deactivate it instead.');
      await c.query(`DELETE FROM property.sr_request_type WHERE id=$1`, [id]);
      return { ok: true };
    });
  }
  /**
   * Duplicate a request type (all its settings) so a similar one is quick to set
   * up.
   *
   * THE NEW CODE HAS TO BE NEW, and it was not. It was built entirely out of the
   * SOURCE row (the source's name, and a four-digit number derived from the
   * LENGTH of the source's code), so duplicating one type twice produced the
   * same string both times, and `sr_request_type.code` is UNIQUE. The second
   * "Duplicate" reached the officer as a 500 and a raw alert() with a PostgreSQL
   * constraint name in it, on a screen where clicking twice is the ordinary way
   * to set up two similar types. The arithmetic looked like a hash and was not:
   * nothing in it varied between two clones of the same row.
   *
   * So the code now carries something that differs per clone. `randomUUID` is
   * from node:crypto, which is the standard library, and its first eight hex
   * characters give 4.3 billion values, but "vanishingly unlikely" is not
   * "impossible", and neither is a council that has genuinely used the name
   * before, so the unique violation is also CAUGHT and retried once with a fresh
   * suffix rather than being left to surface as a 500. Retrying once is enough:
   * a second collision would be a coincidence on the order of one in 10^19, and
   * looping on a database error is how a transient fault becomes a hung request.
   */
  async cloneType(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const src = (await c.query(`SELECT * FROM property.sr_request_type WHERE id=$1`, [id])).rows[0];
      if (!src) throw new NotFoundException('Request type not found');
      const base = (src.name || 'Request type') + ' (copy)';
      const stem = 'TYPE_' + String(base).toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40);
      const freshCode = () => `${stem}_${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`;
      let code = freshCode();
      const INSERT_CLONE =
        `INSERT INTO property.sr_request_type
           (code, name, public_description, synonyms, fee_amount, response_minutes, sla_minutes, expiry_date, available_from,
            responsible_email, actioning_officer_email, category_id, action_group_id, org_unit_id, division_id, section_id,
            vendor_id, workflow_id, is_possible_claim, is_possible_hazard, overview, information_required, action_by_council,
            immediate_action, customer_instructions, icon, sla_editable, is_public, is_active, location_mode, sort_order,
            responsible_officer_user_id, structure_unit_id)
         SELECT $2, $3, public_description, synonyms, fee_amount, response_minutes, sla_minutes, NULL, NULL,
            responsible_email, actioning_officer_email, category_id, action_group_id, org_unit_id, division_id, section_id,
            vendor_id, workflow_id, is_possible_claim, is_possible_hazard, overview, information_required, action_by_council,
            immediate_action, customer_instructions, icon, sla_editable, false, is_active, location_mode, COALESCE(sort_order,100)+1,
            responsible_officer_user_id, structure_unit_id
           FROM property.sr_request_type WHERE id=$1 RETURNING id`;
      // The SAVEPOINT is what makes the retry possible at all: this runs inside
      // one transaction (tenant.withUser), and a unique violation poisons the
      // whole of it, so without a point to roll back to the second attempt would
      // fail with "current transaction is aborted" instead of inserting.
      let r;
      try {
        await c.query('SAVEPOINT sr_clone_type');
        r = await c.query(INSERT_CLONE, [id, code, base]);
        await c.query('RELEASE SAVEPOINT sr_clone_type');
      } catch (e: any) {
        if (e?.code !== '23505') throw e;                 // not a duplicate: a real fault
        await c.query('ROLLBACK TO SAVEPOINT sr_clone_type');
        code = freshCode();
        r = await c.query(INSERT_CLONE, [id, code, base]);
      }
      const newId = r.rows[0].id;
      // carry the intake fields across too
      await c.query(
        `INSERT INTO property.sr_type_field (type_id, seq, field_key, label, field_type, options, is_required, help_text, show_public)
         SELECT $2, seq, field_key, label, field_type, options, is_required, help_text, show_public
           FROM property.sr_type_field WHERE type_id=$1`, [id, newId]);
      return { id: newId, code };
    });
  }
  /** The structured intake questions a request type asks when lodged. */
  typeFields(council: string, typeId: string) {
    return this.tenant.query(council,
      `SELECT id, seq, field_key AS "fieldKey", label, field_type AS "fieldType", options,
              is_required AS "isRequired", help_text AS "helpText", show_public AS "showPublic"
         FROM property.sr_type_field WHERE type_id=$1 ORDER BY seq, label`, [typeId]);
  }

  /** Price a request type's fee structure for a given set of driver values.
   *  Used by the type editor / lodge preview: pass the drivers directly. */
  async typeFee(council: string, typeId: string, drivers: Record<string, any> = {}, financialYearId?: string) {
    const t = (await this.tenant.query(council,
      `SELECT fee_structure_id AS "feeStructureId", fee_amount AS "feeAmount" FROM property.sr_request_type WHERE id=$1`,
      [typeId]))[0];
    if (!t) throw new NotFoundException('Request type not found');
    if (!t.feeStructureId) return { priced: false, feeStructureId: null, feeAmount: t.feeAmount ?? null };
    const quote = await this.fees.computeFeeStructure(council, t.feeStructureId, drivers, financialYearId);
    return { priced: true, feeStructureId: t.feeStructureId, ...quote };
  }

  /** Price a lodged request through its type's fee structure, reading the driver
   *  values from the request's own intake_data. Falls back to the type's flat
   *  fee_amount when no structure is linked. */
  async requestFee(council: string, id: string, financialYearId?: string) {
    const row = (await this.tenant.query(council,
      `SELECT sr.intake_data AS "intakeData", t.id AS "typeId", t.fee_structure_id AS "feeStructureId",
              t.fee_amount AS "feeAmount"
         FROM property.service_request sr
         JOIN property.sr_request_type t ON t.id=sr.type_id
        WHERE sr.id=$1`, [id]))[0];
    if (!row) throw new NotFoundException('Request not found');
    if (!row.feeStructureId) return { priced: false, feeStructureId: null, feeAmount: row.feeAmount ?? null };
    const drivers = (row.intakeData && typeof row.intakeData === 'object') ? row.intakeData : {};
    const quote = await this.fees.computeFeeStructure(council, row.feeStructureId, drivers, financialYearId);
    return { priced: true, feeStructureId: row.feeStructureId, ...quote };
  }

  /** Search the register for a request location: addresses, council assets /
   *  parks / reserves (by name), or streets. */
  async searchLocations(council: string, q: string, kind: string) {
    const term = `%${String(q || '').trim()}%`;
    if (!q || String(q).trim().length < 2) return [];
    if (kind === 'street') {
      return this.tenant.query(council,
        `SELECT id, full_name AS "label", 'street' AS "kind" FROM property.street
          WHERE is_active AND full_name ILIKE $1 ORDER BY full_name LIMIT 12`, [term]);
    }
    if (kind === 'asset') {
      /* THE VENUES AND FIELDS TOO (build 26, staff testing 16 November: "when
         the location is a council asset, park or reserve, shouldn't all the
         bookable venues and fields come up?"). A named council property is still
         linked as the property; a venue or field, or a council asset, is
         recorded as the location by name, with where it is. */
      const props = await this.tenant.query<any>(council,
        `SELECT id, COALESCE(property_name, formatted_address) AS "label", 'property' AS "kind" FROM property.property
          WHERE property_name IS NOT NULL AND property_name ILIKE $1 ORDER BY property_name LIMIT 12`, [term]);
      const venues = await this.tenant.query<any>(council,
        `SELECT v.id, v.name || CASE WHEN p.name IS NOT NULL THEN ', ' || p.name ELSE '' END
                       || CASE WHEN COALESCE(v.location_text, p.location_text) IS NOT NULL THEN ' (' || COALESCE(v.location_text, p.location_text) || ')' ELSE '' END AS "label",
                'venue' AS "kind"
           FROM property.venue v LEFT JOIN property.venue p ON p.id=v.parent_id
          WHERE v.is_active AND (v.name ILIKE $1 OR p.name ILIKE $1 OR v.location_text ILIKE $1)
          ORDER BY v.name LIMIT 12`, [term]).catch(() => [] as any[]);
      const assets = await this.tenant.query<any>(council,
        `SELECT a.id, a.name || COALESCE(' (' || NULLIF(a.asset_number, '') || ')', '') AS "label", 'asset' AS "kind"
           FROM property.asset a WHERE a.name ILIKE $1 ORDER BY a.name LIMIT 8`, [term]).catch(() => [] as any[]);
      return [...props, ...venues, ...assets].slice(0, 24);
    }
    // default: address. A plain `formatted_address ILIKE '%q%'` only ever finds a
    // property whose house number ALSO matches whatever number the staff member
    // typed — so a typo'd or simply wrong house number (e.g. "49 ken" typed for
    // the real "47 Kentucky St") returns NOTHING and the dropdown looks broken.
    // Match the STREET NAME as a prefix instead (tolerant of any house number,
    // or none typed yet) and return the real registered properties on it, same
    // approach as the resident portal's address typeahead; still union in the
    // plain contains-match so a suburb name or a full pasted address also hits.
    const raw = String(q || '').trim();
    const m = raw.match(/^(\d{1,5}[a-z]?)\s*(.*)$/i);
    const numTok = m ? m[1] : null;
    const nameFrag = (m ? m[2] : raw).trim();
    const out: Array<{ id: string; label: string; kind: string }> = []; const seen = new Set<string>();
    const push = (id: string, label?: string | null) => { const v = (label || '').trim(); if (v && !seen.has(v.toLowerCase())) { seen.add(v.toLowerCase()); out.push({ id, label: v, kind: 'property' }); } };
    if (nameFrag) {
      let streets: any[] = [];
      try {
        streets = await this.tenant.query<any>(council,
          `SELECT id FROM property.street WHERE is_active AND lower(name) LIKE $1
            ORDER BY char_length(name) ASC LIMIT 6`, [`${nameFrag.toLowerCase()}%`]);
      } catch { streets = []; }
      if (numTok) {
        for (const s of streets) {
          const props = await this.tenant.query<any>(council,
            `SELECT id, formatted_address AS "label" FROM property.property
              WHERE street_id=$1 AND (house_number_from=$2 OR house_number_to=$2)
              ORDER BY formatted_address LIMIT 4`, [s.id, numTok]);
          for (const p of props) push(p.id, p.label);
        }
      }
      for (const s of streets) {
        const props = await this.tenant.query<any>(council,
          `SELECT id, formatted_address AS "label" FROM property.property
            WHERE street_id=$1 AND formatted_address IS NOT NULL ORDER BY formatted_address LIMIT 5`, [s.id]);
        for (const p of props) { if (out.length >= 10) break; push(p.id, p.label); }
      }
    }
    if (out.length < 12) {
      const rows = await this.tenant.query<any>(council,
        `SELECT id, formatted_address AS "label" FROM property.property
          WHERE formatted_address ILIKE $1 ORDER BY formatted_address LIMIT 12`, [term]);
      for (const p of rows) { if (out.length >= 12) break; push(p.id, p.label); }
    }
    return out.slice(0, 12);
  }

  /* ===========================================================================
   * REVERSE GEOCODING, AGAINST THE COUNCIL'S OWN REGISTER
   * ===========================================================================
   * A coordinate arrives — out of a photograph's GPS tags, or from the resident
   * pressing "use my location" — and the question is what to call it.
   *
   * The obvious answer is a geocoding service, and it is the wrong one here for
   * three reasons, in increasing order of how much they matter.
   *
   *   1. THIS PRODUCT IS DELIVERED OFFLINE. The staff map already loads Leaflet
   *      from the internet and already carries a written-down defect about
   *      councils whose firewall blocks it. Putting a resident's ability to
   *      report a pothole behind the same dependency would be a worse version of
   *      a problem somebody has already been bitten by.
   *   2. A resident's position is personal information, and sending it to a
   *      third party so they can tell us the name of our own street is a
   *      disclosure with nothing to show for it.
   *   3. IT WOULD BE LESS ACCURATE. A geocoder returns a STRING. The council's
   *      own register returns a PROPERTY — a parcel, with an assessment, an
   *      owner, a street and a history. "12 Kentucky Street" as text tells a
   *      crew where to go. The property id tells the system which asset, which
   *      ratepayer, which previous reports and which earlier repair.
   *
   * So the register IS the geocoder. It is the one dataset here that is
   * authoritative for this council's area by definition, and it is already
   * geocoded: `property.geometry` holds a GeoJSON Point and `checkDuplicates`
   * has been doing haversine against it for some time.
   *
   * The failure this must not have is confident nonsense. A fix two kilometres
   * from the nearest known parcel is not "12 Kentucky Street"; it is a paddock,
   * a lake, or another council's area, and answering with the nearest address
   * anyway would put a work order on an innocent ratepayer's parcel. So there is
   * a hard radius, the distance comes back with the answer, and beyond the
   * radius the answer is honestly nothing.
   * ========================================================================= */

  /** Nothing further than this is called an address. Beyond it the honest answer
   *  is that the register does not know this place, which the resident can then
   *  describe in their own words. */
  static readonly REVERSE_GEOCODE_MAX_M = 400;
  /** The street match reaches further than the property match: knowing which
   *  road somebody is on is useful well past the point where naming a parcel
   *  would be a guess, and a crew sent to "Kentucky Street near the bridge" is
   *  better served than one sent to a confidently wrong number. */
  static readonly REVERSE_GEOCODE_STREET_M = 1500;
  /** Build 53: the nearest property is THE address only this close (or within the device's accuracy, up to 120 m). */
  static readonly REVERSE_GEOCODE_SURE_M = 50;

  /** Google's street address for a point, when the council chose Google Maps and saved a key. */
  private async googleAddress(council: string, lat: number, lng: number): Promise<{ label: string; source: 'google' } | null> {
    if (process.env.LGERP_NO_EXTERNAL_GEOCODE === '1') return null;
    const m = (await this.tenant.query<any>(council, `SELECT settings->'maps' AS maps FROM platform.council LIMIT 1`))[0]?.maps || {};
    const key = String(m.googleApiKey || '').trim();
    if (m.provider !== 'google' || !key) return null;
    const ref = String(process.env.PUBLIC_WEB_URL || process.env.PUBLIC_PORTAL_URL || '').trim();
    const r = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&result_type=street_address|premise|route&language=en-AU&region=au&key=${encodeURIComponent(key)}`,
      { headers: /^https?:\/\//.test(ref) ? { Referer: ref } : {}, signal: AbortSignal.timeout(5000) });
    const j: any = await r.json().catch(() => null);
    const a = j?.status === 'OK' ? j.results?.[0]?.formatted_address : null;
    return a ? { label: String(a).replace(/, Australia$/, ''), source: 'google' } : null;
  }

  /**
   * What the council's own register calls this position.
   *
   * Returns the nearest property inside the radius, the nearest few as
   * alternatives, and — only when no parcel was close enough — the street. Every
   * distance comes back in metres, because the resident is going to be asked to
   * confirm this, and "47 Kentucky Street (about 15 m away)" is a question they
   * can answer where "47 Kentucky Street" is one they can only accept.
   */
  async reverseGeocode(council: string, lat: number, lng: number, accuracyM: number | null = null) {
    const latitude = Number(lat), longitude = Number(lng);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      throw new BadRequestException('That position could not be read.');
    }
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      throw new BadRequestException('That position is not a point on the earth.');
    }
    /* Formatted into the SQL rather than bound, because they appear inside the
       haversine expression several times and that helper takes expressions, not
       placeholders. They are checked as finite numbers above and formatted with
       toFixed here, so nothing but digits, a sign and a point can reach the
       string. */
    const latSql = latitude.toFixed(8);
    const lngSql = longitude.toFixed(8);
    const dist = this.haversineSql(lngSql, latSql);

    /* Only genuinely geocoded parcels. A council that has not geocoded its
       register, or that filled the gap with one council-wide fallback point,
       would otherwise have every request placed at that point and a hotspot map
       showing a single enormous blob over the civic centre. */
    const props = await this.tenant.query<any>(council,
      `SELECT p.id, p.formatted_address AS "label", s.name AS "street",
              round(${dist}::numeric, 1) AS "distanceM"
         FROM property.property p
         LEFT JOIN property.street s ON s.id = p.street_id
        WHERE p.geometry->>'type' = 'Point'
          AND (p.geometry->'coordinates'->>0) IS NOT NULL
          AND (p.geometry->'coordinates'->>1) IS NOT NULL
          AND ${dist} <= ${Number(SrService.REVERSE_GEOCODE_MAX_M)}
        ORDER BY ${dist} ASC
        LIMIT 6`);

    /* The street, found through its properties rather than from a centreline,
       because the register holds parcels and not road geometry. The nearest
       geocoded parcel's street is the road somebody standing there is on, to a
       good enough approximation, and it is allowed to reach much further out
       than a parcel match is. Asked for only when no parcel was close enough,
       because when one was, the parcel already names the street. */
    /* Build 53 (Changes v16): the nearest property is only named as THE address
       when it is close enough to be the place: 50 m, or the device's own stated
       accuracy up to 120 m. Further than that it was a guess (a resident 300 m
       from the nearest geocoded parcel was being given that parcel's address),
       so it is offered as nearby instead and the street, or Google's answer, is
       used. */
    const sureM = Math.max(SrService.REVERSE_GEOCODE_SURE_M, Math.min(Number(accuracyM) || 0, 120));
    const sure = props.length && Number(props[0].distanceM) <= sureM ? props : [];
    const streetRows = sure.length ? [] : await this.tenant.query<any>(council,
      `SELECT s.id, s.name, round(min(${dist})::numeric, 1) AS "distanceM"
         FROM property.property p
         JOIN property.street s ON s.id = p.street_id
        WHERE p.geometry->>'type' = 'Point'
          AND (p.geometry->'coordinates'->>0) IS NOT NULL
          AND ${dist} <= ${Number(SrService.REVERSE_GEOCODE_STREET_M)}
        GROUP BY s.id, s.name
        ORDER BY min(${dist}) ASC
        LIMIT 3`);

    const nearest = sure[0] || null;
    /* With Google Maps chosen, and the register not sure, Google's own address
       for the point (Geocoding API), which the resident can correct. Nothing is
       sent to Google unless the council chose Google. */
    const google = nearest ? null : await this.googleAddress(council, latitude, longitude).catch(() => null);
    return {
      latitude: Math.round(latitude * 1e6) / 1e6,
      longitude: Math.round(longitude * 1e6) / 1e6,
      /** The best answer, or null for "the register does not know this place". */
      property: nearest
        ? { id: nearest.id, label: nearest.label, street: nearest.street, distanceM: Number(nearest.distanceM) }
        : null,
      /** The runners-up, so a resident standing between two houses can choose. */
      alternatives: (nearest ? props.slice(1) : props).map((r: any) => ({ id: r.id, label: r.label, street: r.street, distanceM: Number(r.distanceM) })),
      /** Google's address for the point, when Google Maps is chosen and the register was not sure. */
      external: google,
      /** Populated only when no parcel was close enough: the road, which is
       *  still worth knowing and is what the resident is offered instead. */
      streets: streetRows.map((r: any) => ({ id: r.id, name: r.name, distanceM: Number(r.distanceM) })),
      /**
       * One sentence for the app to show, composed here rather than in the
       * client. The three cases read quite differently to a person, and a client
       * assembling this string is a client that gets the "we do not know" case
       * wrong by printing an empty address.
       */
      summary: nearest
        ? `${nearest.label}${Number(nearest.distanceM) > 25 ? ` (about ${Math.round(Number(nearest.distanceM))} m away)` : ''}`
        : google ? `${google.label} (from Google Maps). Check it, and add the house number or a landmark if it is not quite right`
        : streetRows.length
          ? `${streetRows[0].name}, but no address close enough to be sure`
          : 'The council\'s records do not cover this spot, so please describe where it is',
    };
  }

  /**
   * Record WHERE a request is, and where that came from.
   *
   * A separate method rather than four more parameters on `saveRequest`, which
   * already takes thirty and is called from eleven places. Placing a request is
   * also a genuinely separate act from describing one: it happens after the
   * photographs have been read, it happens again when an officer corrects it
   * after ringing the reporter, and it is the one field of a request whose
   * provenance has to be recorded alongside its value.
   *
   * A null point CLEARS the placement, which is what an officer needs when the
   * photograph turned out to have been taken at the reporter's house.
   */
  async setLocationPoint(
    council: string,
    requestId: string,
    point: { latitude: number; longitude: number; source: 'photo' | 'device' | 'property' | 'staff' | 'map'; accuracyMetres?: number | null } | null,
    userId: string | null = null,
  ): Promise<void> {
    /* `withUser`, not a bare query, and the audit-attribution ratchet is what
       insisted. `service_request` carries audit.log_change(), and the trigger
       reads the acting user out of the session that `withUser` sets — so a plain
       `tenant.query` writes a change to somebody's request with nobody's name on
       it. The resident path passes null, which is correct and is what every
       other resident write does: no STAFF user did this, and the audit row
       saying so is the truth rather than a gap. */
    if (!point) {
      await this.tenant.withUser(council, userId, async (c) => {
        await c.query(
          `UPDATE property.service_request
              SET latitude=NULL, longitude=NULL, location_source=NULL, location_accuracy_m=NULL, updated_by=$2
            WHERE id=$1`, [requestId, userId]);
      });
      return;
    }
    const lat = Number(point.latitude), lng = Number(point.longitude);
    /* Refused rather than clamped. A coordinate outside the earth is not a
       slightly wrong position to be nudged into range, it is a sign the caller
       sent something that is not a coordinate, and writing the clamped version
       would put a work order on the prime meridian and lose the evidence that
       anything went wrong. */
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw new BadRequestException('That position is not a point on the earth.');
    }
    const acc = point.accuracyMetres == null || !Number.isFinite(Number(point.accuracyMetres))
      ? null
      : Math.max(0, Math.min(Math.round(Number(point.accuracyMetres) * 10) / 10, 9_999_999));
    await this.tenant.withUser(council, userId, async (c) => {
      await c.query(
        `UPDATE property.service_request
            SET latitude=$2, longitude=$3, location_source=$4, location_accuracy_m=$5, updated_by=$6
          WHERE id=$1`,
        [requestId, Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6, point.source, acc, userId]);
    });
  }

  // ---- "already reported?" duplicate detection ------------------------------
  /**
   * Find OPEN requests of the same type at the same location, reported recently —
   * the "this may already be reported" check shown to a customer before they
   * submit. The result is DE-IDENTIFIED: it never returns who reported it, their
   * contact, or the free-text description (which may contain personal detail) —
   * only the reference, the issue type, the (public) location, the status, when
   * it was reported and how many reports it has received.
   */
  async checkDuplicates(council: string, dto: { typeId?: string; propertyId?: string; locationText?: string; excludeId?: string; withinDays?: number; nearbyHouses?: number; radiusMetres?: number; forCustomerId?: string }) {
    if (!dto.typeId) return { matches: [], count: 0 };
    // A location is required to match — matching on type alone would over-flag.
    const hasProperty = !!dto.propertyId;
    const locText = (dto.locationText || '').trim();
    if (!hasProperty && !locText) return { matches: [], count: 0 };
    // The window is configurable PER REQUEST TYPE (a pothole may stay open for
    // weeks; a missed bin only a day or two). The type's setting wins; then any
    // caller-supplied value; then a 90-day default.
    const typeWindow = (await this.tenant.query<any>(council,
      `SELECT duplicate_window_days AS d FROM property.sr_request_type WHERE id=$1`, [dto.typeId]))[0]?.d;
    // Clamped integers — safe to inline where used.
    const withinDays = Math.max(1, Math.min(Math.round(Number(typeWindow ?? dto.withinDays) || 90), 365));
    const nearbyHouses = Math.max(0, Math.min(Math.round(Number(dto.nearbyHouses) || 8), 50));   // house-number spread on the same street
    const radiusMetres = Math.max(0, Math.min(Math.round(Number(dto.radiusMetres) || 150), 2000)); // real-coordinate radius

    // Resolve the source property's street, house number and coordinates so we
    // flag not just the exact same address but neighbouring ones too — a report
    // for "47 Kentucky St" should surface an open report at "45 Kentucky St".
    const houseExpr = `nullif(regexp_replace(coalesce(p.house_number_from,''), '[^0-9]', '', 'g'), '')::int`;
    let src: any = null;
    if (hasProperty) {
      const srcRows = await this.tenant.query<any>(council,
        `SELECT p.street_id AS "streetId",
                nullif(regexp_replace(coalesce(p.house_number_from,''), '[^0-9]', '', 'g'), '')::int AS "houseNo",
                CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>0)::float8 END AS "lng",
                CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>1)::float8 END AS "lat"
           FROM property.property p WHERE p.id=$1`, [dto.propertyId]);
      src = srcRows[0] || null;
    }

    const params: any[] = [dto.typeId];
    const where: string[] = [`sr.type_id=$1`, `sr.is_draft=false`, `sr.deleted_at IS NULL`, `st.is_open=true`, `sr.received_date > now() - interval '${withinDays} days'`];

    // Proximity predicate: exact property, same street within a house-number
    // spread, or (for genuinely geocoded properties) within a small radius.
    const near: string[] = [];
    if (hasProperty) {
      params.push(dto.propertyId); near.push(`sr.property_id=$${params.length}`);
      if (src && src.streetId && src.houseNo != null) {
        params.push(src.streetId); const pSt = params.length;
        params.push(src.houseNo); const pHn = params.length;
        params.push(nearbyHouses); const pRng = params.length;
        near.push(`(p.street_id=$${pSt} AND ${houseExpr} IS NOT NULL AND abs(${houseExpr} - $${pHn}) <= $${pRng})`);
      }
      if (src && src.lng != null && src.lat != null) {
        params.push(src.lng); const pLng = params.length;
        params.push(src.lat); const pLat = params.length;
        params.push(radiusMetres); const pRad = params.length;
        // Only genuinely distinct coordinates count — this side-steps a coarse
        // council-wide fallback point that would otherwise match everything.
        near.push(`(p.geometry->>'type'='Point' AND (p.geometry->'coordinates'->>0) IS NOT NULL
                    AND ((p.geometry->'coordinates'->>0)::float8 <> $${pLng} OR (p.geometry->'coordinates'->>1)::float8 <> $${pLat})
                    AND ${this.haversineSql('$' + pLng, '$' + pLat)} <= $${pRad})`);
      }
    } else {
      params.push(locText); near.push(`lower(btrim(sr.location_text)) = lower(btrim($${params.length}))`);
    }
    where.push(`(${near.join(' OR ')})`);
    if (dto.excludeId) { params.push(dto.excludeId); where.push(`sr.id <> $${params.length}`); }

    const distSelect = (src && src.lng != null && src.lat != null)
      ? `CASE WHEN p.geometry->>'type'='Point' AND (p.geometry->'coordinates'->>0) IS NOT NULL
              THEN ${this.haversineSql(String(src.lng), String(src.lat))} ELSE NULL END`
      : `NULL::float8`;

    const sql = `SELECT sr.id, sr.reference_number AS "referenceNumber", t.name AS "type",
                        COALESCE(p.formatted_address, sr.location_text) AS "location",
                        st.name AS "status", st.stage, sr.received_date AS "receivedDate", sr.customer_id AS "customerId",
                        sr.property_id AS "propertyId", p.street_id AS "streetId", ${houseExpr} AS "houseNo",
                        ${distSelect} AS "distM",
                        (SELECT count(*)::int FROM property.sr_corroboration cc WHERE cc.request_id=sr.id) AS "extraReports"
                   FROM property.service_request sr
                   JOIN property.sr_status st ON st.id=sr.status_id
                   LEFT JOIN property.sr_request_type t ON t.id=sr.type_id
                   LEFT JOIN property.property p ON p.id=sr.property_id
                  WHERE ${where.join(' AND ')}
                  ORDER BY sr.received_date DESC LIMIT 25`;
    const rows = await this.tenant.query<any>(council, sql, params);

    const matches = rows.map((r: any) => {
      const exact = hasProperty && r.propertyId && r.propertyId === dto.propertyId;
      const houseDiff = (!exact && src && src.streetId && src.houseNo != null && r.streetId === src.streetId && r.houseNo != null)
        ? Math.abs(Number(r.houseNo) - Number(src.houseNo)) : null;
      const distM = (!exact && r.distM != null) ? Math.round(Number(r.distM)) : null;
      let proximity: 'same' | 'nearby' = exact ? 'same' : 'nearby';
      let distanceLabel = 'Same location';
      let rank = 0;
      if (!exact) {
        if (houseDiff != null) {
          rank = houseDiff;
          distanceLabel = houseDiff === 0 ? 'Next door' : houseDiff <= 2 ? 'A few doors away' : 'Same street, nearby';
        } else if (distM != null) {
          rank = 100 + distM / 10;
          distanceLabel = distM < 50 ? 'A few doors away' : `About ${Math.round(distM / 10) * 10} m away`;
        } else {
          rank = 500; distanceLabel = 'Nearby';
        }
      }
      return {
        id: r.id, referenceNumber: r.referenceNumber, type: r.type, location: r.location,
        status: r.status, stage: r.stage, receivedDate: r.receivedDate,
        reports: 1 + Number(r.extraReports || 0),   // the original report + corroborations
        // Is this the querying resident's OWN request? (Safe to reveal to themselves.)
        mine: !!(dto.forCustomerId && r.customerId && r.customerId === dto.forCustomerId),
        proximity, distanceLabel, _rank: rank,
      };
    });
    // Closest first (exact, then nearest), then most recent; cap the list.
    matches.sort((a, b) => (a._rank - b._rank) || (new Date(b.receivedDate).getTime() - new Date(a.receivedDate).getTime()));
    const top = matches.slice(0, 5).map(({ _rank, ...m }) => m);
    return { matches: top, count: top.length };
  }

  /** Haversine distance in metres between a candidate property (`p.geometry`) and a source point. */
  private haversineSql(lngExpr: string, latExpr: string) {
    const plng = `(p.geometry->'coordinates'->>0)::float8`;
    const plat = `(p.geometry->'coordinates'->>1)::float8`;
    return `(2*6371000*asin(sqrt(power(sin(radians(${plat} - ${latExpr})/2),2)`
      + ` + cos(radians(${latExpr}))*cos(radians(${plat}))*power(sin(radians(${plng} - ${lngExpr})/2),2))))`;
  }

  /** Add the customer's report to an existing open request (a corroboration)
   *  instead of creating a duplicate. Captured privately; returns the existing
   *  reference so the customer can still track it. */
  async corroborate(council: string, user: string | null, requestId: string, dto: { customerId?: string; note?: string; source?: string } = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const sr = (await c.query(
        `SELECT sr.reference_number, st.is_open FROM property.service_request sr JOIN property.sr_status st ON st.id=sr.status_id WHERE sr.id=$1`, [requestId])).rows[0];
      if (!sr) throw new NotFoundException('Service request not found');
      if (!sr.is_open) throw new BadRequestException('That request has already been finalised — please log a new one.');
      // ON CONFLICT DO NOTHING answers the double-tap. `uq_sr_corroboration_once`
      // (0179) already holds one corroboration per resident per request, so a
      // resident tapping "Link my report" twice — a slow connection and an
      // impatient thumb, which is most of them — hit a raw 23505 and the app
      // showed a 500. The rule is unchanged; only the way it is delivered is. The
      // index is partial (`WHERE customer_id IS NOT NULL`), so an anonymous
      // corroboration still inserts every time, which is correct: those come only
      // from an officer recording separate phone calls, and each genuinely is
      // another report.
      const ins = await c.query(
        `INSERT INTO property.sr_corroboration (request_id, customer_id, note, source, created_by) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT DO NOTHING RETURNING id`,
        [requestId, dto.customerId || null, dto.note || null, dto.source || 'duplicate_check', user]);
      // A private internal note on the request so officers see the corroboration
      // (prioritisation signal) — not shown to any reporter.
      //
      // Only when a corroboration was actually recorded. Writing it on the
      // swallowed duplicate too would put a second "Additional report received"
      // in front of the officer for a report that was not received a second
      // time — the note is the human-readable half of the same count, and the
      // two must not be able to disagree.
      if (ins.rowCount) await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by)
         VALUES ('service_request',$1,'note','internal',$2,$3, now(), $4)`,
        [requestId, 'Additional report received', dto.note ? `Another resident reported this issue. Note: ${dto.note}` : 'Another resident reported this issue via the duplicate check.', user]);
      const extra = (await c.query(`SELECT count(*)::int AS n FROM property.sr_corroboration WHERE request_id=$1`, [requestId])).rows[0].n;
      return { requestId, referenceNumber: sr.reference_number, reports: 1 + Number(extra) };
    });
  }

  // ---- attachments (photos / documents, stored in the tenant DB) ------------
  private static readonly ATT_MAX = 12 * 1024 * 1024;   // 12 MB per file
  /* This used to be `startsWith('image/') || startsWith('text/')`, which accepts
     image/svg+xml and text/html - and the controller served the bytes back with
     the stored type and `inline`, while the staff web app opens an attachment
     through `URL.createObjectURL`, at the staff app's own origin, where the
     session token is kept. One officer-uploaded SVG was a session. See
     common/upload-types.ts for the whole of the reasoning; the rule is there
     rather than here so there cannot be a fifth copy of it. */
  private attachmentAllowed(ct: string): boolean {
    return ordinaryAttachmentType(ct);
  }
  private async insertAttachment(council: string, c: any, user: string | null, requestId: string, commentId: string | null, a: any) {
    const b64 = String(a?.dataBase64 || a?.data || '').replace(/^data:[^;]+;base64,/, '');
    if (!b64) throw new BadRequestException('The file had no data');
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length) throw new BadRequestException('The file was empty');
    if (buf.length > SrService.ATT_MAX) throw new BadRequestException('That file is larger than the 12 MB limit');
    const ct = a.contentType || 'application/octet-stream';
    if (!this.attachmentAllowed(ct)) throw new BadRequestException(`Files of type ${ct} are not accepted`);
    const me = user ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0] : null;
    // Where the bytes go is configuration (see AttachmentStorageService), and the
    // default is unchanged: straight into the `data` column, exactly as before.
    // The row records which store holds them, so reads follow the row rather than
    // the current setting — that is what lets a council move to object storage
    // without migrating what is already there and without a moment where a file
    // is unreachable.
    //
    // The row's id is minted HERE rather than by the database, because it is
    // part of the AAD that binds this file's ciphertext to this row (see
    // blob-crypto.ts). Without it the encryption would still hide the bytes from
    // a stolen backup but would not stop somebody with write access moving one
    // resident's photograph onto another resident's request.
    const attachmentId = randomUUID();
    const placed = await this.storage.put(
      { council, table: 'property.sr_attachment', column: 'data', rowKey: attachmentId }, 'sr', buf, ct);
    // A thumbnail, made once, the same way and for the same reason as on the
    // resident upload path (see common/image-thumbnail.ts). This is the STAFF
    // path, and it feeds the same resident screen: an inspecting officer's photo
    // on a resident's own request is shown on the resident's list card. Without
    // this the resident saw a picture for the photo they took themselves and an
    // empty square for the one the officer added — which reads as the council's
    // photo being broken rather than as two upload paths behaving differently.
    //
    // Images only: this path also carries PDFs, spreadsheets and Word documents,
    // and "the original is already small" would otherwise store a second copy of
    // a small spreadsheet that nothing will ever read. Private attachments get
    // one too — visibility is a flag on the row that staff can change, and 64 KB
    // is a bounded price for the thumbnail already existing if they do.
    const thumb = ct.toLowerCase().startsWith('image/') ? makeThumbnail(buf, ct) : null;
    // The thumbnail is a small copy of the same photograph and is exactly as
    // personal as the original, so it is sealed too — under its own column in
    // the AAD, which is what stops a full-size photo being swapped into the
    // thumbnail column (or the reverse) and still verifying.
    const thumbData = sealBlob(thumb?.data ?? null,
      { council, table: 'property.sr_attachment', column: 'thumb_data', rowKey: attachmentId });
    const r = await c.query(
      `INSERT INTO property.sr_attachment (id, request_id, comment_id, filename, content_type, byte_size, data, storage, storage_key, is_public, uploaded_by, uploaded_name,
                                           thumb_data, thumb_content_type, thumb_source, storage_sealed)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
      [attachmentId, requestId, commentId, String(a.filename || 'file').slice(0, 200), ct, buf.length,
       placed.inline, placed.storage, placed.key, a.isPublic === true, user, me?.display_name || null,
       thumbData, thumb?.contentType ?? null, thumb?.source ?? null, placed.sealedKeyId]);
    // Describe it as a RECORD — ONE record, for the photograph. The thumbnail
    // written two lines up gets no metadata row of its own: it is a 64 KB copy
    // of the same picture with the same disposal, and describing it separately
    // would double the count of every register that carries photos and export
    // two records to an EDRMS where the council has one. See the note on
    // `thumb_data` in storage/attachment-columns.ts.
    //
    // The marking is derived from `is_public`, which is the flag that already
    // decides whether a resident sees this photo on their own request — the
    // honest source of it. Capture takes the open client, so a metadata failure
    // rolls back to its own savepoint and the photograph is still saved.
    await this.records.capture(council, {
      blobTable: 'property.sr_attachment', blobColumn: 'data', rowId: attachmentId,
      registeredBy: user, metadataSource: 'captured', client: c,
    });
    return r.rows[0].id;
  }
  async addAttachment(council: string, user: string | null, requestId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const exists = (await c.query(`SELECT 1 FROM property.service_request WHERE id=$1`, [requestId])).rowCount;
      if (!exists) throw new NotFoundException('Service request not found');
      const id = await this.insertAttachment(council, c, user, requestId, dto.commentId || null, dto);
      return { id };
    });
  }
  // Request-level gallery = files attached directly to the request (NOT files
  // that belong to a comment; those are shown under their comment).
  listAttachments(council: string, requestId: string, opts: { publicOnly?: boolean } = {}) {
    return this.tenant.query(council,
      /* `seq` leads the ordering, and the photograph's own position and date come
         out with it. A resident sends a close-up and then a wide shot, and that
         order is their explanation of the problem — ordered by created_at alone,
         five files uploaded inside the same second came back in whatever order
         the index felt like.

         The per-photograph position answers the question an officer actually
         asks about a report that looks wrong: five pictures taken four hundred
         metres apart are somebody reporting a street rather than a pothole, and
         one dated two years ago is a picture of something already fixed. */
      `SELECT id, comment_id AS "commentId", filename, content_type AS "contentType", byte_size AS "byteSize",
              is_public AS "isPublic", uploaded_name AS "uploadedBy", created_at AS "createdAt",
              seq, latitude, longitude, taken_on AS "takenOn",
              (content_type LIKE 'image/%') AS "isImage", ('/api/sr/attachments/' || id) AS "url"
         FROM property.sr_attachment
        WHERE request_id=$1 AND comment_id IS NULL ${opts.publicOnly ? 'AND is_public' : ''}
        ORDER BY seq, created_at, id`, [requestId]);
  }
  /**
   * Open a service request attachment FOR DOWNLOAD.
   *
   * This is the most exposed of the download paths in the product: residents pull
   * their own reported photographs through the four portal routes that sit on top
   * of this same table, and a council-wide storm of those on a Monday morning is
   * an ordinary week rather than an attack. Reading each one whole first meant a
   * 40 MB scan was 40 MB of heap for the length of the response, and a hundred at
   * once was four gigabytes and an out-of-memory kill of the API for everybody.
   *
   * Two things follow, and they are the same two as the generic attachment path:
   *
   *   1. The row is selected WITHOUT its `data` column. The bytes are fetched by
   *      the `body()` thunk, which the caller invokes after it has decided the
   *      requester is allowed to see them. On the portal routes that decision IS
   *      the privacy boundary, so nothing may be read before it.
   *   2. `body()` returns a STREAM when the file is on the share or in the bucket,
   *      and a bounded buffer when it is a `bytea` or an encrypted envelope — see
   *      `AttachmentStorageService.openStored` for the bound and
   *      `openExternal` for why AES-GCM cannot honestly be streamed.
   *
   * `byteSize` is carried out as well because the callers that re-check ownership
   * against the row (the portal photo routes) select from this table themselves
   * and need the same number for the same bound.
   */
  async openAttachment(council: string, id: string): Promise<{
    filename: string; contentType: string; byteSize: number; body: () => Promise<BlobDelivery>;
  }> {
    const a = (await this.tenant.query<any>(council,
      `SELECT filename, content_type AS "contentType", byte_size AS "byteSize", storage, storage_key AS "storageKey"
         FROM property.sr_attachment WHERE id=$1`, [id]))[0];
    if (!a) throw new NotFoundException('Attachment not found');
    const ref = { council, table: 'property.sr_attachment', column: 'data', rowKey: id };
    return {
      filename: a.filename as string,
      contentType: a.contentType as string,
      byteSize: Number(a.byteSize || 0),
      body: () => this.storage.openStored(ref, a.storage, a.storageKey, Number(a.byteSize || 0),
        async () => (await this.tenant.query<any>(council,
          `SELECT data FROM property.sr_attachment WHERE id=$1`, [id]))[0]?.data ?? null),
    };
  }
  /* ==========================================================================
   * CHANGING WHO CAN SEE A FILE THAT IS ALREADY UPLOADED.
   *
   * ---- WHY THIS EXISTS -----------------------------------------------------
   * `is_public` decided a photograph's whole visible life at the instant it was
   * uploaded, and there was no way back. The controller offered GET, POST and
   * DELETE: to share a photo that had been filed privately an officer had to
   * DELETE it and upload it again. That is not a workaround, it is a records
   * failure — the deletion destroys the capture date, the uploader, the
   * disposal sentence and the EDRMS mapping that `insertAttachment` wrote, and
   * replaces them with today's, so the register says the council took the
   * photograph on the day somebody decided to show it to the resident.
   *
   * ---- WHY THE FLAG IS ENOUGH, AND NOTHING IS REPROCESSED ------------------
   * The thumbnail is made for EVERY image on upload, private or not, precisely
   * so that this method is one UPDATE (see the note in `insertAttachment`). The
   * resident's list card, their detail screen, the photo route and the comment
   * timeline all read the same row and all filter on `is_public`, so the next
   * read after this commits shows, or stops showing, the picture that is
   * already there. No bytes move and no image is re-encoded.
   *
   * ---- WHAT UN-SHARING HONESTLY MEANS --------------------------------------
   * Setting this back to false stops the photo being SHOWN FROM NOW ON. It is
   * not a recall: the resident may have opened it, and a phone that displayed
   * it may have kept a copy. The staff app says exactly that rather than
   * implying the picture has been taken back, because an officer who believes
   * they have unsent something will not do the other things — ring the
   * resident, tell their manager — that actually deal with it.
   *
   * ---- WHY A COMMENT'S FILE IS REFUSED HERE --------------------------------
   * A file attached to a comment inherits the comment's visibility (`addComment`
   * passes `isPublic: !isInternal`), and the resident's timeline shows a
   * comment's photos only underneath a comment they can see. Flipping one on
   * its own would either publish a picture that stays invisible because its
   * comment is internal, or strip the picture out of a conversation the
   * resident is reading with no explanation of where it went. The visibility of
   * those follows the comment, so the refusal says so rather than pretending
   * this is a file the officer simply has not found the right button for.
   *
   * ---- AND WHY THE RECORD IS RE-DESCRIBED ----------------------------------
   * The security marking on the record is derived from this flag (see
   * `attachment-columns.ts`: "a photo a resident can already see is public").
   * Leaving the marking behind would mean the records register says `council`
   * about a photograph the council is publishing to a resident. `capture` is
   * an upsert that never overwrites a row a records manager has EDITED, so a
   * deliberate human classification still outranks this.
   * ======================================================================== */
  async setAttachmentVisibility(council: string, user: string | null, id: string, isPublic: boolean) {
    /* Not `b?.isPublic === true` at the controller. A body this method cannot
       read as a yes or a no must be refused, not quietly resolved to "make it
       private": the two directions of this call are not equally safe to guess
       at, and a caller that guessed wrong in the other direction publishes a
       resident's photograph. */
    if (typeof isPublic !== 'boolean') throw new BadRequestException('Say whether this file should be visible to the customer');
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(
        `SELECT a.id, a.request_id AS "requestId", a.comment_id AS "commentId", a.filename,
                a.is_public AS "isPublic", s.reference_number AS "referenceNumber"
           FROM property.sr_attachment a
           JOIN property.service_request s ON s.id = a.request_id
          WHERE a.id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Attachment not found');
      if (a.commentId) {
        throw new BadRequestException(
          'This file belongs to a comment, and it is shown to the customer exactly when that comment is. '
          + 'Change the comment instead, or attach the file to the request itself.');
      }
      // Already where it is being asked to be. Write nothing: an UPDATE that
      // changes no value would still put a line in the request's log saying an
      // officer shared a photo that was already shared.
      if (a.isPublic === isPublic) return { id, isPublic, changed: false };

      await c.query(`UPDATE property.sr_attachment SET is_public=$2 WHERE id=$1`, [id, isPublic]);

      /* WHO DID THIS, WHEN, AND TO WHICH FILE — on the request, where the next
         officer to open it will read it. Publishing a photograph of somebody's
         property to a resident, or withdrawing one, is a decision a council has
         to be able to account for afterwards, and the file row itself records
         only the state it ended up in. Internal, like the corroboration note
         beside it: this is the council's own audit trail, not an update for the
         resident, who can see the photograph appear or disappear for themselves.

         The un-shared wording is deliberately about STOPPING IT BEING SHOWN
         rather than about unsending it, for the reason in the header. */
      const me = user ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0] : null;
      const who = me?.display_name ? ` by ${me.display_name}` : '';
      await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by)
         VALUES ('service_request',$1,'note','internal',$2,$3, now(), $4)`,
        [a.requestId,
         isPublic ? 'File shared with the customer' : 'File no longer shown to the customer',
         isPublic
           ? `"${a.filename}" was shared with the customer${who}. It is now shown on this request in their app.`
           : `"${a.filename}" is no longer shown to the customer in their app${who}. It was visible until now, `
             + 'so the customer may already have seen or kept a copy of it.',
         user]);

      // Same client, so this is the same transaction rather than a second one:
      // the marking and the flag it is derived from cannot end up disagreeing
      // because one of the two writes committed and the other did not.
      await this.records.capture(council, {
        blobTable: 'property.sr_attachment', blobColumn: 'data', rowId: id,
        registeredBy: user, metadataSource: 'captured', client: c,
      });
      return { id, isPublic, changed: true };
    });
  }
  async deleteAttachment(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      // Read where the bytes live before the row goes, or the stored object is
      // orphaned with nothing left pointing at it.
      const a = (await c.query(`SELECT storage, storage_key FROM property.sr_attachment WHERE id=$1`, [id])).rows[0];
      await c.query(`DELETE FROM property.sr_attachment WHERE id=$1`, [id]);
      if (a) await this.storage.remove(a.storage, a.storage_key);
      return { ok: true };
    });
  }

  saveCategory(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) { await c.query(`UPDATE property.sr_category SET name=$2 WHERE id=$1`, [dto.id, dto.name]); return { id: dto.id }; }
      const code = dto.code || ('CAT_' + String(dto.name || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 30));
      const r = await c.query(`INSERT INTO property.sr_category (code, name, sort_order) VALUES ($1,$2,COALESCE((SELECT max(sort_order)+10 FROM property.sr_category),100)) RETURNING id`, [code, dto.name]);
      return { id: r.rows[0].id };
    });
  }

  // ---- requests: list / scopes / kanban -------------------------------------
  private baseSelect() {
    return `SELECT sr.id, sr.reference_number AS "referenceNumber", sr.description, sr.priority,
              sr.received_date AS "receivedDate", sr.due_date AS "dueDate", sr.finalised_date AS "finalisedDate",
              sr.lodged_by AS "lodgedBy", sr.is_group AS "isGroup", sr.is_draft AS "isDraft",
              sr.is_possible_claim AS "isPossibleClaim", sr.is_possible_hazard AS "isPossibleHazard",
              sr.rating, sr.location_text AS "location",
              sr.sla_overridden AS "slaOverridden", sr.sla_override_reason AS "slaOverrideReason", sr.intake_data AS "intakeData", sr.location_kind AS "locationKind",
              sr.is_anonymous AS "isAnonymous",
              /* WHERE the problem is, and where that came from. The provenance
                 travels with the coordinate everywhere the coordinate goes,
                 because the two are only useful together: a crew sent to a point
                 deserves to know whether a person placed it, a phone did, or it
                 is the centroid of a parcel. See migration 0309. */
              sr.latitude, sr.longitude, sr.location_source AS "locationSource",
              sr.location_accuracy_m AS "locationAccuracyM",
              -- The row version travels with every read, so a client can send it
              -- back on save and have a stale edit refused rather than silently
              -- overwrite a colleague's work. See saveRequest.
              sr.row_version AS "rowVersion",
              cu.id AS "customerId", CASE WHEN sr.is_anonymous THEN 'Anonymous' ELSE cu.full_name END AS "customer",
              p.id AS "propertyId", COALESCE(p.formatted_address, sr.location_text) AS "property",
              /* The category's ID as well as its NAME. The resident draft form
                 keys its category and type pickers on the UUID, so a detail
                 that carried only the name left both pickers empty and the
                 type list showing "Nothing to choose yet" — a resident who had
                 saved a draft under the wrong type could not correct it. */
              cat.id AS "categoryId", cat.name AS "category", t.id AS "typeId", t.name AS "type",
              s.id AS "statusId", s.code AS "statusCode", s.name AS "status", s.stage, s.color, s.is_final AS "isFinal",
              /* Build 48: the request's place in the Org Structure (People & Payroll),
                 from its type's Responsible Officer. Department is the unit at the
                 Department level; an officer who sits above that level (a
                 directorate, say) has their own unit shown. */
              COALESCE(su.department, su.name) AS "department", su.directorate, su.section, su.team,
              sr.structure_unit_id AS "structureUnitId", su.name AS "structureUnit", su.path AS "structurePath",
              sr.officer_user_id AS "officerUserId", COALESCE(NULLIF(sr.officer_name, ''), ofu.display_name) AS "officer",
              (sr.due_date < now() AND sr.finalised_date IS NULL) AS "overdue"
         FROM property.service_request sr
         LEFT JOIN property.customer cu ON cu.id=sr.customer_id
         LEFT JOIN property.property p ON p.id=sr.property_id
         LEFT JOIN property.sr_category cat ON cat.id=sr.category_id
         LEFT JOIN property.sr_request_type t ON t.id=sr.type_id
         LEFT JOIN property.sr_status s ON s.id=sr.status_id
         LEFT JOIN property.v_org_unit_slots su ON su.id=sr.structure_unit_id
         LEFT JOIN platform.app_user ofu ON ofu.id=sr.officer_user_id`;
  }

  /**
   * THE REGISTER'S PREDICATE, BUILT ONCE.
   *
   * This was inside `list`, and `listCount` therefore had no way to count the
   * register except to CALL `list` and take the length of what came back. That
   * is the defect this whole pass is about, sitting inside the endpoint written
   * to fix it: `list` is capped, so the "total" it produced was capped too, at
   * 2,000. On the 250,000-request scale database the screen said "showing the
   * most recent 500 of 2,000" - a sentence that is honest about the cap it
   * mentions and wrong about the number it quotes, which is the worse half.
   * 250,000 requests reported as 2,000 is not a rounding; it is off by two
   * orders of magnitude, and an officer reading it concludes the register nearly
   * fits on the screen when almost none of it does.
   *
   * It was also the expensive way to be wrong. Counting through `list` built
   * 2,000 fully-joined rows across seven relations and shipped them to Node to
   * be discarded. A bare count over the same predicate is an index-only scan:
   * measured on the scale database, 22 ms for all 250,000 live requests
   * (EXPLAIN ANALYZE: parallel index-only scan on idx_sr_live_received, zero heap
   * fetches).
   *
   * `empty` is how the customer branch says "no rows at all" without the caller
   * having to know why. It returns early rather than building an impossible
   * predicate, and both the list and the count need that same short-circuit.
   */
  private async listWhere(council: string, opts: { scope?: string; userId?: string; q?: string; customerId?: string; propertyId?: string; id?: string; kind?: string; unitId?: string; viewer?: { userId?: string | null; perms?: string[] } | null }): Promise<{ where: string[]; params: any[]; empty: boolean; needsTypeJoin: boolean }> {
    const params: any[] = []; const where: string[] = ['sr.deleted_at IS NULL'];
    const scope = opts.scope || 'all';
    /* Build 46: the structure decides who sees what, on every list and count. */
    if (opts.viewer) { const v = this.visSql(await this.visibleTo(council, opts.viewer), opts.viewer.userId); if (v) where.push(v.replace(/^ AND /, '')); }
    if (scope === 'my-requests') { params.push(opts.userId || null); where.push(`sr.officer_user_id=$${params.length}::uuid`); }
    if (scope === 'my-team') {
      /* Build 48: the people whose positions report up to mine, and the units I manage, in the Org Structure. */
      const team = opts.userId ? await this.teamUsers(council, opts.userId) : [];
      const units = opts.userId ? await this.managedUnits(council, opts.userId) : [];
      const parts = [team.length ? `sr.officer_user_id IN (${team.map((x) => `'${x}'`).join(',')})` : '', units.length ? `sr.structure_unit_id IN (${units.map((x) => `'${x}'`).join(',')})` : ''].filter(Boolean);
      where.push(parts.length ? `(${parts.join(' OR ')})` : 'false');
    }
    /* Build 48: one unit of the Org Structure, and every unit under it. */
    if (opts.unitId && UUID_RE46.test(String(opts.unitId))) { params.push(opts.unitId); where.push(`sr.structure_unit_id IN (SELECT id FROM property.org_unit_descendants($${params.length}::uuid))`); }
    // Councillor Requests are service requests whose TYPE is of kind 'councillor';
    // ordinary service requests are 'service'. Filtering here keeps the two staff
    // areas (and the resident portal) cleanly separated.
    if (opts.kind) { params.push(opts.kind); where.push(`t.kind = $${params.length}`); }
    // Narrow to a single request by id (indexed PK lookup) — lets callers fetch
    // one owned row cheaply instead of scanning the whole list.
    if (opts.id) { params.push(opts.id); where.push(`sr.id = $${params.length}`); }
    // A by-id fetch returns the row whether it's a draft or not; list views still
    // separate live requests from drafts.
    if (!opts.id) { if (scope !== 'drafts') where.push('sr.is_draft = false'); else where.push('sr.is_draft = true'); }
    if (scope === 'my-open') { params.push(opts.userId); where.push(`sr.officer_user_id=$${params.length}`); where.push('sr.finalised_date IS NULL'); }
    if (scope === 'open') where.push('sr.finalised_date IS NULL');
    if (scope === 'overdue') where.push('sr.finalised_date IS NULL AND sr.due_date < now()');
    if (scope === 'nearly-due') where.push(`sr.finalised_date IS NULL AND sr.due_date >= now() AND sr.due_date < now() + interval '48 hours'`);
    /* Two scopes the rebuilt dashboard's tiles open. Both are written the same
       way as the counters behind those tiles, so pressing a tile and reading its
       figure cannot disagree:
         due-this-week — open, not yet late, falling due inside seven days.
         in-progress   — open work somebody has actually started, which is the
                         kanban lane rather than a separate flag. */
    if (scope === 'due-this-week') where.push(`sr.finalised_date IS NULL AND sr.due_date >= now() AND sr.due_date < now() + interval '7 days'`);
    if (scope === 'in-progress') where.push(`sr.finalised_date IS NULL AND EXISTS (SELECT 1 FROM property.sr_status st WHERE st.id=sr.status_id AND st.stage IN ('investigation','actioned'))`);
    /* The dashboard's age bars and its "not started" slice (build 26). Written
       the same way as the counters behind them (open_under_7 and so on), so a
       bar and the list it opens cannot disagree. */
    if (scope === 'not-started') where.push(`sr.finalised_date IS NULL AND NOT EXISTS (SELECT 1 FROM property.sr_status st WHERE st.id=sr.status_id AND st.stage IN ('investigation','actioned'))`);
    if (scope === 'age-0-7') where.push(`sr.finalised_date IS NULL AND sr.received_date >= now() - interval '7 days'`);
    if (scope === 'age-7-14') where.push(`sr.finalised_date IS NULL AND sr.received_date < now() - interval '7 days' AND sr.received_date >= now() - interval '14 days'`);
    if (scope === 'age-15-30') where.push(`sr.finalised_date IS NULL AND sr.received_date < now() - interval '14 days' AND sr.received_date >= now() - interval '30 days'`);
    if (scope === 'age-30-plus') where.push(`sr.finalised_date IS NULL AND sr.received_date < now() - interval '30 days'`);
    if (scope === 'finalised') where.push('sr.finalised_date IS NOT NULL');
    if (scope === 'group') where.push('sr.is_group = true');
    if (scope === 'created-by-me') { params.push(opts.userId); where.push(`sr.created_by=$${params.length}`); }
    if (scope === 'created-by-customers') where.push(`sr.lodged_by='customer'`);
    if (scope === 'created-by-staff' || scope === 'submitted-by-staff') where.push(`sr.lodged_by='staff'`);
    if (scope === 'possible-claims') where.push('sr.is_possible_claim = true');
    if (scope === 'possible-hazards') where.push('sr.is_possible_hazard = true');
    if (scope === 'rated') where.push('sr.rating IS NOT NULL');
    // A customer's list includes both the requests they raised AND any existing
    // request they corroborated via the duplicate check ("Add my report to this").
    // Corroboration deliberately doesn't create a new request, so without this the
    // customer would have no trace of the report they added to. Corroborated rows
    // carry the ORIGINAL reporter's customer_id, so the UI can tell them apart.
    //
    // Written as `sr.id IN (… UNION …)` rather than the more natural
    // `sr.customer_id = $n OR EXISTS (…)`. The OR form is what a reader would
    // write, and it is what this was, but PostgreSQL cannot use the customer
    // index through an OR: it scanned every live service request in date order
    // and filtered. Measured on a council-sized database (250,000 requests) that
    // was 135ms per call for a resident with three requests — on the single most
    // visited screen in the resident app, for a population of 100,000. The UNION
    // gives the planner two independently indexed branches feeding a semi-join on
    // the primary key: the same rows, 0.4ms.
    //
    // …AND THEN IT IS RUN AS A SEPARATE QUERY, which is the second half of the
    // same story and cost more than the first half did.
    //
    // Inlined, that UNION is not two extra rows of SQL to the planner — it is two
    // extra RELATIONS. `baseSelect` already joins seven, so the semi-join pushed
    // the planner to nine, past `from_collapse_limit` (8) and into an exhaustive
    // search of the join space. Measured on this same 250,000-request database:
    // execution 0.2 ms, PLANNING 17–21 ms, every single call, because the SQL text
    // is assembled per request and there is no plan to reuse. The screen the
    // UNION was written to make fast was spending 98% of its database time in the
    // planner instead of the executor — the fix worked and the win was eaten.
    //
    // Two statements keep the main query at seven relations (planning ~1.9 ms) and
    // cost one extra round trip on two index scans. Same rows, same privacy
    // semantics — the corroboration branch is still there, still UNIONed, still in
    // SQL — for ~15 ms less per call on the most-visited screen in the app.
    //
    // Not a MATERIALIZED CTE: a CTE is still a from-item, so it is still a ninth
    // relation and plans exactly as slowly (measured). Not `join_collapse_limit=1`
    // either: that plans in 0.5 ms and then EXECUTES in 102 ms, which is worse.
    if (opts.customerId) {
      const own = await this.tenant.query<{ id: string }>(council,
        `SELECT id FROM property.service_request WHERE customer_id=$1
          UNION
         SELECT request_id FROM property.sr_corroboration WHERE customer_id=$1`, [opts.customerId]);
      // No ids means no rows: the semi-join would have matched nothing, so
      // returning early is the same answer without asking the database again.
      if (!own.length) return { where, params, empty: true, needsTypeJoin: !!opts.kind };
      params.push(own.map((r) => r.id));
      where.push(`sr.id = ANY($${params.length}::uuid[])`);
    }
    if (opts.propertyId) { params.push(opts.propertyId); where.push(`sr.property_id=$${params.length}`); }
    /* ONE PREDICATE ON ONE TABLE. See migration 0265 for the measurements.
       This was five ILIKEs ORed across four joined tables, which no index can
       serve, so the search staff use all day was 513 ms for one officer and
       collapsed to eight seconds each with twenty of them - saturating the
       connection pool and queueing everything else on the server behind it.
       `search_text` carries all five values on the request, maintained by
       trigger, so the planner can use the trigram index for a selective term
       (2.9 ms) and walk the received_date index backwards for a broad one,
       stopping at the page size (5.7 ms), instead of sorting the register. */
    if (opts.q) { params.push(`%${opts.q}%`); where.push(`sr.search_text ILIKE $${params.length}`); }
    // `t.kind` above is the one predicate that reaches outside service_request,
    // so the count query knows from this whether it has to join the type table at
    // all. Every other predicate is on `sr`, which is what lets the count be an
    // index-only scan in the ordinary case.
    return { where, params, empty: false, needsTypeJoin: !!opts.kind };
  }

  /** List requests for a named scope (all, my-open, drafts, group, created-by-*,
   *  submitted-by-staff, possible-claims, possible-hazards) with optional text. */
  async list(council: string, opts: { scope?: string; userId?: string; q?: string; customerId?: string; propertyId?: string; id?: string; limit?: number; deidentifyForeign?: boolean; kind?: string; unitId?: string; viewer?: { userId?: string | null; perms?: string[] } | null } = {}) {
    const { where, params, empty } = await this.listWhere(council, opts);
    if (empty) return [];
    /* ======================================================================
     * THE CAP IS STILL HERE. WHAT IS NEW IS THAT IT SAYS SO.
     *
     * This returned the most recent 500 rows and nothing else. The register then
     * paged through those 500 in the browser at twenty-five a page, and filtered
     * them in the browser too. So on a council with 250,000 requests, request 501
     * and everything older was UNREACHABLE from the register - and the officer
     * typing a filter was told "Page 1 of 1, 3 records" about a search of the
     * most recent five hundred, with nothing on the screen to say so.
     *
     * Every test passed because the demo dataset has fewer than five hundred.
     *
     * One extra row is fetched so that "there are more" is a fact rather than an
     * inference from the count being exactly the cap, and the total is counted
     * separately so the screen can say how many there really are. Server-side
     * paging is the proper answer and is a larger change; a register that hides
     * records while claiming to be complete is the part that cannot wait.
     * ==================================================================== */
    const lim = Math.min(opts.limit || 500, 2000);
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const rows = await this.tenant.query<any>(council,
      `${this.baseSelect()} ${whereSql} ORDER BY sr.received_date DESC, sr.reference_number DESC LIMIT ${lim + 1}`, params);
    const truncated = rows.length > lim;
    if (truncated) rows.length = lim;

    // Flag rows the queried customer didn't raise but corroborated ("also reported").
    //
    // The test is "this row was not raised by the customer asking", and it is
    // written that way deliberately. It used to also require `r.customerId` to be
    // set, which made the flag FALSE for a request with no customer on it —
    // and `customer_id IS NULL` is not a missing value here, it is a product
    // state: `saveRequest` nulls it for "Lodge as an anonymous report", and a
    // staff-lodged request has none until a caller is linked. Six separate
    // privacy guards key off this one flag (de-identifying the row below,
    // never asking the database about a corroborated request's attachments,
    // withholding the full-size photo, returning only public facts on the
    // detail screen, refusing a comment onto another household's thread, and
    // refusing a rating overwrite) — so a false flag opened all six at once,
    // and the anonymous reporter is exactly the person with most to lose.
    // Comparing the owner to the asker makes NULL foreign, which is what every
    // one of those guards actually needs.
    //
    // Guarded by `opts.customerId` as before, so a staff list (which passes no
    // customer) still sets no flag at all and Customer 360 is untouched. A
    // resident's own rows always carry their customer id, so nothing they
    // raised is caught by this.
    if (opts.customerId) {
      for (const r of rows) r.alsoReported = r.customerId !== opts.customerId;
    }
    // PRIVACY BOUNDARY. A resident must never see another resident's identity or
    // private request content. Staff (Customer 360) see everything; a customer-
    // facing "my requests" view passes deidentifyForeign, which strips every
    // reporter-identifying / private field from any request they merely
    // corroborated — leaving only the public incident facts (reference, type,
    // location, status, dates). Redaction is done here at the data layer so it
    // cannot be bypassed by a caller forgetting to hide a column.
    /* `truncated` is used by `listCount` below rather than being attached here:
       a property set on an array does not survive JSON.stringify, so an array
       cannot carry a fact about itself across HTTP. Every caller of this method
       treats the result as an array, several of them in the resident app, so the
       shape stays an array and the one screen that needs the truth asks for it. */
    void truncated;
    if (opts.deidentifyForeign && opts.customerId) {
      return rows.map((r: any) => r.alsoReported ? this.deidentifyForeignRow(r) : r);
    }
    return rows;
  }

  /**
   * How many requests the register's current filters ACTUALLY match, against the
   * number it is showing.
   *
   * The register shows the most recent five hundred and pages and filters those
   * in the browser. On a council with 250,000 requests that meant request 501 and
   * everything older could not be reached from the screen, and an officer typing
   * a filter was told "Page 1 of 1, 3 records" about a search of five hundred
   * rows, with nothing saying so. Every test passed, because the demo dataset has
   * fewer than five hundred.
   *
   * Server-side paging is the proper answer and is a larger change. This is the
   * part that cannot wait: a register that hides records while presenting itself
   * as complete is worse than a slow one.
   *
   * A bare count over the same predicate, so it costs one indexed scan and never
   * builds the row payload.
   *
   * IT DID NOT USED TO BE. It called `list` with a limit of 2,000 and returned
   * that array's length, which is the very defect this endpoint exists to fix,
   * one level up: `list` is capped, so the "total" was capped too. On the
   * 250,000-request scale database the screen read "showing the most recent 500
   * of 2,000" - candid about the cap it names and wrong by two orders of
   * magnitude about the number it quotes, which is the half that matters. An
   * officer reading 2,000 concludes the register nearly fits on the screen. It
   * does not; 249,500 requests are off the end of it.
   *
   * It was also the expensive way to be wrong: 2,000 fully-joined rows across
   * seven relations, built, transferred and thrown away. The predicate now comes
   * from `listWhere`, shared with `list` so the two cannot disagree about what
   * the filters mean, and the count is taken in the database. Measured on the
   * scale database: 22 ms for all 250,000 live requests, a parallel index-only
   * scan on idx_sr_live_received with zero heap fetches.
   *
   * The type table is joined only when a `kind` filter needs it. Every other
   * predicate sits on service_request, and keeping the join out is the difference
   * between an index-only scan and a scan that has to visit the heap.
   */
  async listCount(council: string, opts: {
    scope?: string; q?: string; customerId?: string; propertyId?: string; userId?: string; kind?: string; unitId?: string; viewer?: { userId?: string | null; perms?: string[] } | null;
  } = {}): Promise<{ total: number; cap: number }> {
    const { where, params, empty, needsTypeJoin } = await this.listWhere(council, opts);
    if (empty) return { total: 0, cap: 500 };
    const join = needsTypeJoin ? 'LEFT JOIN property.sr_request_type t ON t.id=sr.type_id' : '';
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.service_request sr ${join}
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`, params);
    return { total: Number(r?.n || 0), cap: 500 };
  }

  /**
   * Strip every reporter-identifying / private field from a request the viewing
   * customer only corroborated — keep only public incident facts.
   *
   * The ADDRESS is part of that stripping, which is easy to get wrong because it
   * feels like an incident fact rather than personal data. It is not: the
   * duplicate check one screen earlier deliberately shows another resident's
   * report as "At this location" or "Nearby" precisely so that tapping "I have
   * this problem too" does not reveal where a stranger lives. Handing the exact
   * address back afterwards made corroboration a way of unmasking the thing the
   * previous screen had just hidden — the same address, one tap later.
   *
   * `locationLabel` carries the same privacy-safe phrasing the duplicate check
   * uses, so the resident still knows the report they joined is theirs and the
   * app has something to render.
   */
  private deidentifyForeignRow(r: any) {
    return {
      id: r.id, referenceNumber: r.referenceNumber,
      type: r.type, typeId: r.typeId, category: r.category,
      // Deliberately nulled — see the note above. locationKind survives because
      // "a road" or "a park" identifies nobody, and it is what lets the app show
      // a sensible icon.
      property: null, propertyId: null, location: null, locationKind: r.locationKind,
      locationLabel: 'At this location',
      status: r.status, statusCode: r.statusCode, stage: r.stage, color: r.color, isFinal: r.isFinal,
      receivedDate: r.receivedDate, dueDate: r.dueDate, finalisedDate: r.finalisedDate, overdue: r.overdue,
      isDraft: r.isDraft, isGroup: r.isGroup,
      alsoReported: true,
      // Explicitly nulled so the shape stays stable but carries no PII:
      customer: null, customerId: null, description: null, priority: null,
      officer: null, officerUserId: null, department: null,
      rating: null, intakeData: null, slaOverrideReason: null,
      isPossibleClaim: null, isPossibleHazard: null,
      /* THE COORDINATES ARE PART OF THE ADDRESS, and migration 0309 made that a
         live question rather than a theoretical one. A request now carries a
         latitude and longitude, often read out of the photograph the FIRST
         reporter took while standing outside their own house. Handing those to
         the second reporter would undo the whole point of showing them "At this
         location" a screen earlier: an exact address withheld as text and then
         returned as six decimal places is still an exact address, and a more
         precise one.

         This method builds its result from scratch, so a field nobody listed is
         withheld by default and these would have been. They are named anyway,
         because "it is absent because the allow-list is an allow-list" is the
         kind of safety that survives exactly until somebody adds a spread. */
      latitude: null, longitude: null, locationSource: null, locationAccuracyM: null,
    };
  }

  /** Kanban board: open requests grouped by stage lane, plus finalised. */
  /* ---- THE SERVICE REGISTER IS NOT THE COUNCILLOR REGISTER ---------------
   *
   * A councillor request IS a service_request whose TYPE carries
   * kind='councillor'. That shared table is the right model and is deliberate:
   * same workflow, same SLA clock, same staff queue. What it means is that
   * every staff query over property.service_request has to say WHICH register
   * it is answering for, and three did not.
   *
   * `kanban()`, `breakdown()` and `breakdownRequests()` had no kind filter, so
   * an elected member's request to the organisation appeared on the general
   * service-request board and in both of its breakdowns, beside the potholes.
   * Everywhere else in this product the two catalogues are kept strictly apart
   * (see SrService.interpret, which has been scoped since a councillor type
   * named "Abandoned Vehicles" broke the matcher), and `dashboard()` directly
   * below already takes a `kind` option. These three were the omission.
   *
   * All three now take the register as a parameter rather than hard-coding it,
   * so a screen that wants the councillor board can ask for it instead of a
   * fourth query growing its own copy of this rule. The default is the service
   * register, because that is what a staff board means when it says nothing,
   * and because defaulting the other way would silently change what every
   * existing caller returns. */
  async kanban(council: string, kind: 'service' | 'councillor' = 'service', viewer?: { userId?: string | null; perms?: string[] } | null, scope?: string) {
    let vis = viewer ? this.visSql(await this.visibleTo(council, viewer), viewer.userId) : '';
    const me = viewer?.userId && UUID_RE46.test(viewer.userId) ? viewer.userId : null;
    if (scope === 'my-requests') vis += me ? ` AND sr.officer_user_id='${me}'` : ' AND false';
    if (scope === 'created-by-me') vis += me ? ` AND sr.created_by='${me}'` : ' AND false';
    if (scope === 'my-team') { const t = me ? await this.teamUsers(council, me) : []; vis += t.length ? ` AND sr.officer_user_id IN (${t.map((x) => `'${x}'`).join(',')})` : ' AND false'; }
    const lanes = [
      { key: 'received', name: 'Received' },
      { key: 'investigation', name: 'Under Investigation' },
      { key: 'actioned', name: 'Being Actioned' },
      { key: 'finalised', name: 'Finalised' },
    ];
    const rows = await this.tenant.query<any>(council,
      `SELECT sr.id, sr.reference_number AS "referenceNumber", s.stage,
              t.name AS "type", COALESCE(p.formatted_address, sr.location_text, 'undefined') AS "location",
              (sr.due_date < now() AND sr.finalised_date IS NULL) AS "overdue"
         FROM property.service_request sr
         LEFT JOIN property.sr_status s ON s.id=sr.status_id
         LEFT JOIN property.sr_request_type t ON t.id=sr.type_id
         LEFT JOIN property.property p ON p.id=sr.property_id
        WHERE sr.is_draft=false AND sr.deleted_at IS NULL AND COALESCE(t.kind, 'service') = $1${vis}
        ORDER BY sr.received_date DESC LIMIT 600`, [kind]);
    return lanes.map((l) => {
      const cards = rows.filter((r) => r.stage === l.key);
      return { ...l, count: cards.length, cards: cards.slice(0, 100) };
    });
  }

  // ---- dashboard ------------------------------------------------------------
  async dashboard(council: string, opts: { from?: string; to?: string; officerId?: string; typeId?: string; kind?: string; categoryId?: string; teamId?: string; divisionId?: string; unitId?: string; viewer?: { userId?: string | null; perms?: string[] } | null; scope?: string } = {}) {
    const visD = opts.viewer ? this.visSql(await this.visibleTo(council, opts.viewer), opts.viewer.userId) : '';
    const meD = opts.viewer?.userId && UUID_RE46.test(opts.viewer.userId) ? opts.viewer.userId : null;
    let scopeD = '';
    if (opts.scope === 'my-requests') scopeD = meD ? ` AND sr.officer_user_id='${meD}'` : ' AND false';
    if (opts.scope === 'created-by-me') scopeD = meD ? ` AND sr.created_by='${meD}'` : ' AND false';
    if (opts.scope === 'my-team') {
      const t = meD ? await this.teamUsers(council, meD) : [];
      const mu = meD ? await this.managedUnits(council, meD) : [];
      const parts = [t.length ? `sr.officer_user_id IN (${t.map((x) => `'${x}'`).join(',')})` : '', mu.length ? `sr.structure_unit_id IN (${mu.map((x) => `'${x}'`).join(',')})` : ''].filter(Boolean);
      scopeD = parts.length ? ` AND (${parts.join(' OR ')})` : ' AND false';
    }
    const from = opts.from || null, to = opts.to || null, off = opts.officerId || null, typ = opts.typeId || null, knd = opts.kind || null;
    /* Build 48: the units are the Org Structure's (People & Payroll). unitId is
       the deepest level chosen on the board; teamId and divisionId are the
       older names for the same thing and are read the same way. A unit takes in
       every unit under it, so choosing a Directorate takes in its Departments,
       Sections and Teams. */
    const asUnit = (v?: string) => (v && UUID_RE46.test(String(v)) ? String(v) : null);
    const cat = opts.categoryId || null, team = asUnit(opts.unitId) || asUnit(opts.teamId), divn = asUnit(opts.divisionId);
    const filt = (o: number) => `sr.deleted_at IS NULL`
      + ` AND ($${o}::uuid IS NULL OR sr.officer_user_id=$${o})`
      + ` AND ($${o + 1}::uuid IS NULL OR sr.type_id=$${o + 1})`
      + ` AND ($${o + 2}::text IS NULL OR EXISTS (SELECT 1 FROM property.sr_request_type kt WHERE kt.id=sr.type_id AND kt.kind=$${o + 2}))`
      + ` AND ($${o + 3}::uuid IS NULL OR sr.category_id=$${o + 3} OR EXISTS (SELECT 1 FROM property.sr_request_type ct WHERE ct.id=sr.type_id AND ct.category_id=$${o + 3}))`
      + ` AND ($${o + 4}::uuid IS NULL OR sr.structure_unit_id IN (SELECT d.id FROM property.org_unit_descendants($${o + 4}::uuid) d))`
      + ` AND ($${o + 5}::uuid IS NULL OR sr.structure_unit_id IN (SELECT d.id FROM property.org_unit_descendants($${o + 5}::uuid) d))`
      + visD + scopeD;
    const F = [off, typ, knd, cat, team, divn];
    const scope = filt(4);     // after $1 from, $2 to, $3 nearly-due hours
    const scope2 = filt(1);
    /* ======================================================================
     * EVERY FIGURE THE BOARD LEADS WITH, IN ONE PASS OVER ONE TABLE.
     *
     * The six original counters and the nine added below are all `FILTER`
     * clauses on the SAME aggregate over the SAME `WHERE ${scope}`, so the
     * planner reads service_request once and evaluates fifteen predicates per
     * row. Adding a counter here costs a boolean test, not a scan — which is
     * the whole reason the dashboard's extra figures were taken from here
     * rather than from a second query. Measured on the seeded database the
     * endpoint is unchanged at ~11 ms; see the note on the monthly series below
     * for what a per-figure pass costs instead (1,690 ms).
     *
     * WHAT THE NEW ONES ANSWER, because a figure nobody reads costs attention:
     *   unassigned     — open work with no officer's name on it, which is the
     *                    work that silently goes overdue because nobody owns it.
     *   drafts         — intake somebody started and never finished. A draft is
     *                    invisible to every register an officer looks at.
     *   possible_claims / possible_hazards — the two risk flags. A hazard
     *                    flagged and never actioned is the one that ends up in
     *                    the paper.
     *   overdue_0_7 / _8_30 / _30_plus — the SHAPE of the overdue pile. Thirty
     *                    overdue that are all a day late is a bad week; thirty
     *                    that are all a month late is a broken process, and the
     *                    single "overdue" figure cannot tell those apart.
     *   avg_days_to_finalise — how long a resident actually waits, which is the
     *                    question the SLA percentage does not answer (a request
     *                    finalised on day 89 of a 90-day target is "on time").
     *
     * `unassigned` and `drafts` are deliberately NOT date-ranged, for the same
     * reason `open` and `overdue` are not: they are states of the register as it
     * stands this morning, not things that happened in a window.
     * ==================================================================== */
    const openNotDraft = `sr.finalised_date IS NULL AND sr.is_draft=false`;
    const k = (await this.tenant.query<any>(council,
      `SELECT
         count(*) FILTER (WHERE ($1::date IS NULL OR sr.received_date::date >= $1) AND ($2::date IS NULL OR sr.received_date::date <= $2)) AS received,
         count(*) FILTER (WHERE ${openNotDraft}) AS open,
         /* Open INCLUDING drafts, which no tile shows. It is here because it is
            what lets the monthly series drop a whole query — see the opening
            balance below. One more boolean on a pass that is already running,
            against a 71 ms scan of everything older than the window. */
         count(*) FILTER (WHERE sr.finalised_date IS NULL) AS open_all,
         count(*) FILTER (WHERE ${openNotDraft} AND sr.due_date >= now() AND sr.due_date < now() + ($3 || ' hours')::interval) AS nearly_due,
         count(*) FILTER (WHERE ${openNotDraft} AND sr.due_date < now()) AS overdue,
         count(*) FILTER (WHERE sr.finalised_date IS NOT NULL AND ($1::date IS NULL OR sr.finalised_date::date >= $1) AND ($2::date IS NULL OR sr.finalised_date::date <= $2)) AS finalised,
         count(*) FILTER (WHERE sr.is_group=true) AS groups,
         count(*) FILTER (WHERE ${openNotDraft} AND sr.officer_user_id IS NULL) AS unassigned,
         count(*) FILTER (WHERE sr.is_draft=true) AS drafts,
         count(*) FILTER (WHERE sr.is_possible_claim=true AND sr.is_draft=false) AS possible_claims,
         count(*) FILTER (WHERE sr.is_possible_hazard=true AND sr.is_draft=false) AS possible_hazards,
         /* Build 32 (item 3): requests reopened in the period, and every reopening. */
         count(*) FILTER (WHERE sr.last_reopened_at IS NOT NULL AND ($1::date IS NULL OR sr.last_reopened_at::date >= $1) AND ($2::date IS NULL OR sr.last_reopened_at::date <= $2)) AS reopened,
         COALESCE(sum(sr.reopen_count) FILTER (WHERE sr.reopen_count > 0 AND ($1::date IS NULL OR sr.received_date::date >= $1) AND ($2::date IS NULL OR sr.received_date::date <= $2)), 0) AS reopen_events,
         /* THE AGE BANDS ARE COUNTED AS CUMULATIVE THRESHOLDS AND SUBTRACTED IN
            JAVASCRIPT, which is two counters rather than three and one date
            comparison each rather than two. A band written as "older than seven
            days AND newer than thirty" makes the planner evaluate both ends of
            every band for every row; "older than seven" and "older than thirty"
            are each a single comparison, and the middle band is the difference
            between them. The overdue counter above is the third threshold and
            was already being counted, so the three bands cost two extra
            predicates in all and still partition it exactly. */
         count(*) FILTER (WHERE ${openNotDraft} AND sr.due_date < now() - interval '7 days') AS overdue_over_7,
         count(*) FILTER (WHERE ${openNotDraft} AND sr.due_date < now() - interval '30 days') AS overdue_over_30,
         /* ---- THE FIGURES THE REBUILT BOARD LEADS WITH --------------------
            All of them more FILTERs on the pass that is already running, for
            the reason written at the top of this query: a counter here costs a
            boolean test per row, and a second query costs another scan.

            DUE THIS WEEK is work that is NOT yet late and falls due inside
            seven days. It is deliberately exclusive of overdue: a tile that
            counted both would double-count the one pile an officer most needs
            to tell apart, and the board shows them side by side.

            OPEN BY AGE is the age of the OPEN pile, measured from when each
            request was received, which is a different question from how late
            the overdue ones are (that is overdueAge, above). Counted as
            cumulative thresholds and differenced in JavaScript for the same
            reason the overdue bands are: one comparison per band rather than
            two, and bands that partition the total by construction.

            THE STATUS SPLIT comes from sr_status.stage, which is the lane the
            kanban board already uses: received is work nobody has started,
            investigation and actioned are work in hand. A request with no
            status at all counts as open and not started, because that is what
            it is. */
         count(*) FILTER (WHERE ${openNotDraft} AND sr.due_date >= now() AND sr.due_date < now() + interval '7 days') AS due_this_week,
         count(*) FILTER (WHERE ${openNotDraft} AND sr.received_date >= now() - interval '7 days') AS open_under_7,
         count(*) FILTER (WHERE ${openNotDraft} AND sr.received_date >= now() - interval '14 days') AS open_under_14,
         count(*) FILTER (WHERE ${openNotDraft} AND sr.received_date >= now() - interval '30 days') AS open_under_30,
         count(*) FILTER (WHERE ${openNotDraft} AND EXISTS (SELECT 1 FROM property.sr_status st WHERE st.id=sr.status_id AND st.stage IN ('investigation','actioned'))) AS in_progress,
         count(*) FILTER (WHERE sr.is_draft=false) AS total_register,
         /* THE LODGED-BY SPLIT, COUNTED HERE RATHER THAN IN A SECOND FULL SCAN.
            It was its own GROUP BY over the whole table, measured
            at 67 ms on the 250,000-request database, for two numbers, in series
            with this query. As two FILTERs on the pass that is already running
            it costs about 6 ms and one fewer round trip. The grouped form
            returned every value of lodged_by and the caller read exactly these
            two, so nothing is lost. */
         count(*) FILTER (WHERE sr.is_draft=false AND sr.lodged_by='customer') AS lodged_customer,
         count(*) FILTER (WHERE sr.is_draft=false AND sr.lodged_by='staff') AS lodged_staff,
         /* EXTRACT ONCE, OVER THE AVERAGE, not once per row over a quarter of a
            million of them. Taking the epoch of each difference and averaging
            those, and averaging the differences and taking the epoch once, are
            the same number: the mean of a linear function is that function of
            the mean. Measured on the 250,000-request database the first form
            costs 56 ms and this one 46 ms, against a bare scan of the same
            table at 45 ms. Interval arithmetic is cheap; going through numeric
            250,000 times is not. */
         EXTRACT(EPOCH FROM avg(sr.finalised_date - sr.received_date)
           FILTER (WHERE sr.finalised_date IS NOT NULL AND ($1::date IS NULL OR sr.finalised_date::date >= $1) AND ($2::date IS NULL OR sr.finalised_date::date <= $2))) / 86400.0 AS avg_days_to_finalise
       FROM property.service_request sr WHERE ${scope}`, [from, to, String(NEARLY_DUE_HOURS), ...F]))[0];

    // finalised within vs outside SLA
    const sla = (await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE finalised_date <= due_date) AS within,
              count(*) FILTER (WHERE finalised_date > due_date) AS outside
         FROM property.service_request sr WHERE finalised_date IS NOT NULL AND due_date IS NOT NULL AND ${scope2}`, [...F]))[0];

    /* ======================================================================
     * THE MONTHLY SERIES, IN ONE PASS.
     *
     * This was three correlated subqueries inside a six-row months CTE, so it
     * made EIGHTEEN full aggregate passes over service_request, each of them
     * using `date_trunc('month', received_date) = m` - which is not sargable, so
     * none of them could use the index on received_date either.
     *
     * Measured on a 250,000 request database: 1,690 ms, on the dashboard that is
     * the first screen most staff open in the morning. The whole rest of the
     * dashboard is 170 ms. Rewritten as two bounded scans grouped by month it is
     * about 15 ms.
     *
     * The open-at-month-end figure cannot be grouped the same way, because a
     * request is open across a RANGE of months rather than in one. It is derived
     * instead: open at the end of a month is everything received up to that point
     * minus everything finalised up to that point, which is the same number and
     * needs no third pass.
     *
     * It used to need a third query all the same, for the OPENING balance the
     * running figure starts from - a scan of everything received before the
     * window, which on a council with history is the larger half of the table
     * and measured 71 ms. That one is gone too; see the note on the opening
     * balance below the loop for the identity that replaces it. Two scans here,
     * both index-ranged on the six months they cover.
     * ==================================================================== */
    /* ---- HOW MANY MONTHS THE TREND COVERS ---------------------------------
       It was six, always, which was fine while the board had one fixed range and
       became a contradiction the moment the period selector arrived: a dashboard
       headed "Last 12 months" drawing a six-month chart. The window is taken
       from the range the caller asked for, clamped to something a line chart can
       actually be read at: fewer than three points is not a trend, and past two
       years the months stop being legible on the axis.

       Still two bounded, index-ranged scans: a longer window reads more of the
       same index, it does not add a query. */
    const monthsBack = (() => {
      if (!from || !to) return 6;
      const a = new Date(from), b = new Date(to);
      if (isNaN(a.getTime()) || isNaN(b.getTime())) return 6;
      const n = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth()) + 1;
      return Math.max(3, Math.min(24, n));
    })();
    const since = `date_trunc('month', now()) - interval '${monthsBack - 1} months'`;
    const [recvRows, finRows, typeRows, catRows, teamRows, topOverdueRows] = await Promise.all([
      this.tenant.query<any>(council,
        `SELECT to_char(date_trunc('month', sr.received_date),'YYYY-MM') AS ym, count(*)::int AS n
           FROM property.service_request sr
          WHERE sr.received_date >= ${since} AND ${scope2}
          GROUP BY 1`, [...F]),
      this.tenant.query<any>(council,
        `SELECT to_char(date_trunc('month', sr.finalised_date),'YYYY-MM') AS ym, count(*)::int AS n
           FROM property.service_request sr
          WHERE sr.finalised_date >= ${since} AND ${scope2}
          GROUP BY 1`, [...F]),
      /* GROUPED FIRST, NAMED AFTERWARDS, AND THE DATE PREDICATE LEFT SARGABLE.
       * Written the obvious way — join the catalogue in and `GROUP BY t.id,
       * t.name` — this sorted a quarter of a million joined rows and spilled to
       * disk on one of its workers: 97 ms measured. Grouping on `type_id` alone
       * is a hash aggregate over 53 distinct values with nothing to sort, and
       * the names are joined onto the 53 rows that survive: 74 ms, against a
       * bare scan of the same table at 45 ms.
       * `received_date::date >= $4` casts every row and can therefore never use
       * the index on received_date, so the comparison is made against the
       * column itself, with the upper bound written as "< the day after" to
       * keep the last day of the range inclusive exactly as the cast did. */
      this.tenant.query<any>(council,
        `SELECT t.id, t.name, g.total, g.open, g.overdue
           FROM (SELECT sr.type_id,
                        count(*)::int AS total,
                        count(*) FILTER (WHERE sr.finalised_date IS NULL)::int AS open,
                        count(*) FILTER (WHERE sr.finalised_date IS NULL AND sr.due_date < now())::int AS overdue
                   FROM property.service_request sr
                  WHERE sr.is_draft=false AND sr.type_id IS NOT NULL
                    AND ($7::date IS NULL OR sr.received_date >= $7::date)
                    AND ($8::date IS NULL OR sr.received_date < ($8::date + 1))
                    AND ${scope2}
                  GROUP BY sr.type_id) g
           JOIN property.sr_request_type t ON t.id = g.type_id
          ORDER BY g.total DESC, t.name`, [...F, from, to]),
      /* ---- BY CATEGORY AND BY TEAM, each in one grouped pass --------------
         The same shape as the type breakdown above and for the same reasons:
         group on the id alone so the aggregate has nothing to sort, join the
         names onto the handful of rows that survive, and leave the date
         predicate off the cast so the index on received_date is still usable.

         Both coalesce the missing case into a named row rather than dropping
         it. A request with no category and one with no team are real rows in
         this register, and a breakdown whose bars do not add up to the total is
         a breakdown somebody has to reconcile by hand. */
      this.tenant.query<any>(council,
        `SELECT c.id, c.name, g.total
           FROM (SELECT COALESCE(sr.category_id, (SELECT ct.category_id FROM property.sr_request_type ct WHERE ct.id=sr.type_id)) AS cid,
                        count(*)::int AS total
                   FROM property.service_request sr
                  WHERE sr.is_draft=false
                    AND ($7::date IS NULL OR sr.received_date >= $7::date)
                    AND ($8::date IS NULL OR sr.received_date < ($8::date + 1))
                    AND ${scope2}
                  GROUP BY 1) g
           LEFT JOIN property.sr_category c ON c.id = g.cid
          ORDER BY g.total DESC, c.name`, [...F, from, to]),
      this.tenant.query<any>(council,
        /* By the Department level of the Org Structure: the department the
           request's unit sits in, or the unit itself when it sits above that
           level. A row with no unit is work whose type has no Responsible
           Officer yet. */
        `SELECT u.id, u.name, u.kind, g.total
           FROM (SELECT COALESCE(us.department_id, us.id) AS uid, count(*)::int AS total
                   FROM property.service_request sr
                   LEFT JOIN property.v_org_unit_slots us ON us.id = sr.structure_unit_id
                  WHERE sr.is_draft=false
                    AND ($7::date IS NULL OR sr.received_date >= $7::date)
                    AND ($8::date IS NULL OR sr.received_date < ($8::date + 1))
                    AND ${scope2}
                  GROUP BY 1) g
           LEFT JOIN property.org_unit u ON u.id = g.uid
          ORDER BY g.total DESC, u.name`, [...F, from, to]),
      /* ---- THE FIVE MOST OVERDUE ------------------------------------------
         Ordered by due date rather than by a computed "days overdue", which is
         the same order and leaves the index on due_date usable. Five rows, and
         the count of how many there are in all is the `overdue` figure above,
         so the card can say what it is not showing. */
      this.tenant.query<any>(council,
        `SELECT sr.id, sr.reference_number AS "reference", sr.description, sr.due_date AS "dueDate",
                t.name AS "typeName",
                COALESCE(c.name, ct.name) AS "categoryName",
                EXTRACT(DAY FROM (now() - sr.due_date))::int AS "daysOverdue"
           FROM property.service_request sr
           LEFT JOIN property.sr_request_type t ON t.id = sr.type_id
           LEFT JOIN property.sr_category c ON c.id = sr.category_id
           LEFT JOIN property.sr_category ct ON ct.id = (SELECT rt.category_id FROM property.sr_request_type rt WHERE rt.id = sr.type_id)
          WHERE sr.finalised_date IS NULL AND sr.is_draft=false AND sr.due_date < now() AND ${scope2}
          ORDER BY sr.due_date ASC
          LIMIT 5`, [...F]),
    ]);
    const recvBy = new Map(recvRows.map((r: any) => [r.ym, Number(r.n)]));
    const finBy = new Map(finRows.map((r: any) => [r.ym, Number(r.n)]));
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    /* ---- THE OPENING BALANCE, DERIVED RATHER THAN COUNTED ----------------
     *
     * How many requests were already open the moment the six-month window
     * starts. It used to be its own query — a scan of everything RECEIVED
     * BEFORE the window, which on a council with years of history is the larger
     * half of the table and measured 71 ms on the 250,000-request database.
     *
     * It does not need to be asked. The running balance this loop computes is
     * opening + received - finalised, and by the last month it has arrived at
     * the number of requests open TODAY, which the aggregate above already
     * counted. So the identity can be run backwards:
     *
     *     opening = open today - (received in the window) + (finalised in it)
     *
     * It is exact rather than approximate. Expanding both sides, the only term
     * that could break it is "received inside the window but finalised before
     * it", and nothing can be finalised before it was received. The figure it
     * needs is open INCLUDING drafts, because the two month queries below count
     * drafts too, which is why `open_all` is counted above beside `open`.
     *
     * Two consequences worth stating: the opening balance is now free, and it
     * can no longer disagree with the "Open" tile — the series and the tile are
     * computed from the same count instead of from two separate passes taken a
     * few milliseconds apart. */
    const windowReceived = recvRows.reduce((t: number, r: any) => t + Number(r.n), 0);
    const windowFinalised = finRows.reduce((t: number, r: any) => t + Number(r.n), 0);
    let running = Number(k.open_all) - windowReceived + windowFinalised;
    const now = new Date();
    const monthly: any[] = [];
    for (let back = monthsBack - 1; back >= 0; back--) {
      const dt = new Date(now.getFullYear(), now.getMonth() - back, 1);
      const ym = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      const received = recvBy.get(ym) || 0;
      const finalised = finBy.get(ym) || 0;
      running = running + received - finalised;
      /* The year is on the label once the window is longer than a year, because
         "Oct" twice on one axis is two different months. */
      const label = monthsBack > 12 ? `${MONTHS[dt.getMonth()]} ${String(dt.getFullYear()).slice(2)}` : MONTHS[dt.getMonth()];
      monthly.push({ label, ym, received, finalised, open: running });
    }

    /* The card shows a handful of rows; everything past them is summed into one
       honest "and N more" line rather than silently dropped, which is the same
       rule the capped registers in this product follow. */
    const TYPE_ROWS = 6;
    const byType = typeRows.slice(0, TYPE_ROWS).map((r: any) => ({
      id: r.id, name: r.name, total: Number(r.total), open: Number(r.open), overdue: Number(r.overdue),
    }));
    const rest = typeRows.slice(TYPE_ROWS);
    const byTypeOther = { types: rest.length, total: rest.reduce((s: number, r: any) => s + Number(r.total), 0) };

    /* EVERY FIELD THE ORIGINAL SHAPE HAD IS STILL HERE, IN THE SAME PLACE.
     * The resident app, the councillor dashboard and db/srtest.js all read this
     * payload, and the suite asserts `monthly.length === 6`, the six named kpi
     * keys, `lodgedBy.staff` and `finalisedSla.within` by name. Everything below
     * is ADDED beside them: nothing is renamed, moved or dropped, so an older
     * client reads exactly what it read before. */
    return {
      kpis: {
        received: Number(k.received), open: Number(k.open), nearlyDue: Number(k.nearly_due),
        overdue: Number(k.overdue), finalised: Number(k.finalised), groups: Number(k.groups),
        unassigned: Number(k.unassigned), drafts: Number(k.drafts),
        possibleClaims: Number(k.possible_claims), possibleHazards: Number(k.possible_hazards),
        reopened: Number(k.reopened || 0), reopenEvents: Number(k.reopen_events || 0),
        /* Added for the rebuilt board. `total` is the whole register in scope
           rather than the date-ranged `received`, because the tile beside it is
           labelled Total Service Requests and that is what somebody reads it
           as. `dueThisWeek` excludes anything already late. */
        total: Number(k.total_register), dueThisWeek: Number(k.due_this_week), inProgress: Number(k.in_progress),
        // null rather than 0 when nothing was finalised: "no answer yet" and
        // "answered, and the answer is nought days" are different facts, and a
        // tile that prints 0.0 days for an empty month is the wrong one.
        avgDaysToFinalise: k.avg_days_to_finalise == null ? null : Number(k.avg_days_to_finalise),
      },
      /* The SHAPE of the overdue pile, not just its size — see the note above.
         Differenced from the cumulative thresholds, so the three bands partition
         `overdue` exactly by construction rather than by three predicates that
         somebody has to keep in step; db/srtest.js asserts that they add up. */
      overdueAge: {
        d0to7: Number(k.overdue) - Number(k.overdue_over_7),
        d8to30: Number(k.overdue_over_7) - Number(k.overdue_over_30),
        d30plus: Number(k.overdue_over_30),
      },
      byType, byTypeOther,
      /* ---- THE OPEN PILE BY AGE -------------------------------------------
         How long the work that is still open has been sitting, which is a
         different question from how late the late ones are. Differenced from
         cumulative thresholds, so the four bands partition `open` exactly by
         construction rather than by four predicates somebody has to keep in
         step with each other. */
      openAge: {
        d0to7: Number(k.open_under_7),
        d7to14: Number(k.open_under_14) - Number(k.open_under_7),
        d15to30: Number(k.open_under_30) - Number(k.open_under_14),
        d30plus: Number(k.open) - Number(k.open_under_30),
      },
      /* ---- THE STATUS SPLIT ------------------------------------------------
         Three buckets that partition the register exactly: not started, in
         hand, finished. OVERDUE IS NOT A FOURTH BUCKET, and this is the one
         place the design in the mockup had to be read rather than copied: it
         is a property OF the open work (both of the first two buckets can be
         overdue), so counting it as a slice would both double-count those
         requests and make the slices add up to more than the register holds.
         It is returned beside them, labelled as what it is, and the board
         draws it as a marker on the open work rather than as a slice. */
      byStatus: {
        notStarted: Number(k.open) - Number(k.in_progress),
        inProgress: Number(k.in_progress),
        completed: Number(k.total_register) - Number(k.open),
        overdueOfOpen: Number(k.overdue),
        total: Number(k.total_register),
      },
      byCategory: catRows.map((r: any) => ({ id: r.id || null, name: r.name || 'No category', total: Number(r.total) })),
      byTeam: teamRows.map((r: any) => ({ id: r.id || null, name: r.name || 'Not in the Org Structure yet', kind: r.kind || null, total: Number(r.total) })),
      topOverdue: topOverdueRows.map((r: any) => ({
        id: r.id, reference: r.reference, description: r.description,
        type: r.typeName || null, category: r.categoryName || 'No category',
        dueDate: r.dueDate, daysOverdue: Math.max(0, Number(r.daysOverdue || 0)),
      })),
      lodgedBy: { customer: Number(k.lodged_customer), staff: Number(k.lodged_staff) },
      finalisedSla: { within: Number(sla.within || 0), outside: Number(sla.outside || 0) },
      monthly: monthly.map((m) => ({ label: m.label, ym: m.ym, received: Number(m.received), finalised: Number(m.finalised), open: Number(m.open) })),
    };
  }

  // ---- request detail + CRUD ------------------------------------------------
  async getRequest(council: string, id: string) {
    const sr = (await this.tenant.query<any>(council, `${this.baseSelect()} WHERE sr.id=$1 AND sr.deleted_at IS NULL`, [id]))[0];
    if (!sr) throw new NotFoundException('Service request not found');
    sr.type = sr.type; // keep
    const type = sr.typeId ? (await this.tenant.query<any>(council,
      `SELECT t.workflow_id AS "workflowId", t.public_description AS "publicDescription", t.responsible_email AS "responsibleEmail",
              ag.name AS "actionGroup", v.name AS "vendor", t.sla_minutes AS "slaMinutes", t.sla_editable AS "slaEditable"
         FROM property.sr_request_type t LEFT JOIN property.sr_action_group ag ON ag.id=t.action_group_id LEFT JOIN property.sr_vendor v ON v.id=t.vendor_id
        WHERE t.id=$1`, [sr.typeId]))[0] : null;
    sr.typeDetail = type || null;
    sr.typeFields = sr.typeId ? await this.typeFields(council, sr.typeId) : [];
    sr.attachments = await this.listAttachments(council, id);
    sr.workflow = type?.workflowId ? await this.workflowSteps(council, type.workflowId) : [];
    sr.history = await this.history(council, id);
    sr.comments = await this.comments(council, id);
    sr.communications = await this.tenant.query(council,
      `SELECT kind, direction, subject, body, occurred_at AS "occurredAt" FROM property.communication WHERE entity_code='service_request' AND record_id=$1 ORDER BY occurred_at DESC`, [id]);
    /* WHAT THE CUSTOMER WAS SENT ABOUT THIS REQUEST (build 26, staff testing 16
       November: "no communications are logged, isn't an automatic email meant to
       be sent?"). The acknowledgement and every status update go to the customer
       through the notification service, which records them against the customer,
       not here, so this tab showed nothing. Each one is listed now with what
       happened on each channel, in words: an email that was not sent because the
       council's email is not set up says so. */
    const notices = await this.tenant.query<any>(council,
      `SELECT m.title, m.body, COALESCE(m.sent_at, m.created_at) AS at,
              COALESCE(json_agg(json_build_object('channel', d.channel, 'status', d.status) ORDER BY d.channel) FILTER (WHERE d.id IS NOT NULL), '[]') AS deliveries
         FROM property.notification_message m
         LEFT JOIN property.notification_delivery d ON d.message_id=m.id
        WHERE m.module_code='service_request' AND m.source_record_id=$1
        GROUP BY m.id ORDER BY COALESCE(m.sent_at, m.created_at) DESC`, [id]).catch(() => [] as any[]);
    const said: Record<string, string> = { delivered: 'sent', simulated: 'recorded (no text-message gateway is set up)', skipped: 'not sent, there is nowhere on file to send it', withheld: 'held back (this is a test copy)', queued: 'waiting to send', failed: 'failed, it will be tried again' };
    const channelName: Record<string, string> = { email: 'Email', sms: 'Text message', push: 'Phone notification', in_app: 'In the app', inapp: 'In the app' };
    for (const n of notices) {
      const how = (n.deliveries || []).map((d: any) => `${channelName[d.channel] || d.channel}: ${said[d.status] || d.status}`).join('. ');
      (sr.communications as any[]).push({ kind: 'notice to the customer', direction: 'outbound', subject: `${n.title}${how ? `. ${how}.` : ''}`, body: n.body, occurredAt: n.at });
    }
    (sr.communications as any[]).sort((a: any, b: any) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime());
    sr.additionalReports = Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.sr_corroboration WHERE request_id=$1`, [id]))[0]?.n || 0);
    /* The referral, if there is one, on the STAFF detail only.
     *
     * Deliberately NOT in `baseSelect()`. That projection is shared with the
     * register list, the resident's own list and `deidentifyForeignRow`, and
     * `referral_note` is an officer's note which may say "spoke to Dave, they
     * think it is the neighbour's tap" — a sentence that must not travel to a
     * resident because somebody widened a shared SELECT. The resident learns
     * about a referral through the visible comment the referral writes, which is
     * a deliberate act with its own switch, and the portal composes its own
     * narrower answer in ReferralService.
     *
     * An authority that has since been switched off is still joined, because the
     * question this answers is "where did this go", and the answer does not stop
     * being true when a council tidies its register. */
    sr.referral = (await this.tenant.query<any>(council,
      `SELECT sr.referred_at AS "referredAt", sr.referral_method AS "method", sr.referral_note AS "note",
              u.display_name AS "by",
              a.id AS "authorityId", a.name AS "authority", a.responsibility, a.phone,
              a.after_hours_phone AS "afterHoursPhone", a.website, a.report_url AS "reportUrl",
              a.email, a.is_active AS "authorityActive"
         FROM property.service_request sr
         JOIN property.external_authority a ON a.id = sr.referred_authority_id
         LEFT JOIN platform.app_user u ON u.id = sr.referred_by
        WHERE sr.id = $1`, [id]))[0] || null;
    /* EVERY TIME IT WAS SENT ON, not just the latest referral above. The two are
       different questions and an officer asks both: "where is this now" is the
       referral, and "what have we actually sent them, and when" is this list,
       which includes the attempts that were refused or failed. A send that did
       not go is the one an officer most needs to see, because the alternative is
       a council believing the authority was told. */
    sr.referralSends = await this.tenant.query(council,
      `SELECT s.id, s.to_email AS "toEmail", s.subject, s.body_text AS "bodyText",
              s.included_reporter_name AS "includedReporterName",
              s.included_reporter_contact AS "includedReporterContact",
              s.included_intake_answers AS "includedIntakeAnswers",
              s.photo_count AS "photoCount", s.outcome, s.outcome_reason AS "outcomeReason",
              s.sent_at AS "sentAt", u.display_name AS "sentBy", a.name AS authority
         FROM property.sr_referral_send s
         JOIN property.external_authority a ON a.id = s.authority_id
         LEFT JOIN platform.app_user u ON u.id = s.sent_by
        WHERE s.request_id = $1 ORDER BY s.sent_at DESC`, [id]);
    return sr;
  }

  history(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT h.changed_at AS "changedAt", h.note, fs.name AS "from", ts.name AS "to", u.display_name AS "by"
         FROM property.sr_status_history h
         LEFT JOIN property.sr_status fs ON fs.id=h.from_status_id
         LEFT JOIN property.sr_status ts ON ts.id=h.to_status_id
         LEFT JOIN platform.app_user u ON u.id=h.changed_by
        WHERE h.request_id=$1 ORDER BY h.changed_at`, [id]);
  }
  async comments(council: string, id: string) {
    /* ---- A DELETED REQUEST SERVES NO COMMENTS ---------------------------
     *
     * The soft delete hides a request from the grid, from the open and from
     * the duplicate check, and it RETAINS the row and its comments on purpose:
     * the record of what the council did survives the deletion. This route
     * forgot that a request could be deleted and served those retained
     * comments to anybody holding the id. It was the one place a deleted
     * request was still readable, and the comments are the part that carries
     * what the council said about a resident.
     *
     * Found by covering the route: it was reachable and nothing drove it.
     */
    const live = await this.tenant.query<any>(council,
      `SELECT 1 FROM property.service_request WHERE id = $1 AND deleted_at IS NULL`, [id]);
    if (!live.length) throw new NotFoundException('That service request is not available.');
    const rows = await this.tenant.query<any>(council,
      `SELECT c.id, c.body, c.is_internal AS "isInternal", c.author_name AS "author", c.created_at AS "createdAt"
         FROM property.sr_comment c WHERE c.request_id=$1 ORDER BY c.created_at DESC`, [id]);
    if (!rows.length) return rows;
    // One query for every comment's attachments, not one per comment. A request
    // that has been worked for a few weeks carries dozens of comments, and this
    // is opened every time an officer looks at it — so the old loop turned a
    // routine screen into forty sequential round trips, each holding a pooled
    // connection, at exactly the moment 400 staff are all looking at requests.
    const atts = await this.tenant.query<any>(council,
      `SELECT comment_id AS "commentId", id, filename, content_type AS "contentType", byte_size AS "byteSize",
              is_public AS "isPublic", (content_type LIKE 'image/%') AS "isImage",
              ('/api/sr/attachments/' || id) AS "url"
         FROM property.sr_attachment
        WHERE comment_id = ANY($1::uuid[])
        ORDER BY created_at`, [rows.map((r) => r.id)]);
    const byComment = new Map<string, any[]>();
    for (const a of atts) {
      const { commentId, ...rest } = a;
      (byComment.get(commentId) ?? byComment.set(commentId, []).get(commentId)!).push(rest);
    }
    for (const cm of rows) cm.attachments = byComment.get(cm.id) ?? [];
    return rows;
  }

  /** Create or update a request. On create the type sets the category, workflow,
   *  routing and the SLA-derived due date, and an opening status-history row is
   *  written. */
  /** Server-side completeness check for a request going LIVE (not a draft). The
   *  client enforces these too, but the API must not depend on the client — a
   *  direct call could otherwise create a request with no required location or
   *  with required intake questions unanswered. */
  private async assertRequestComplete(c: any, dto: any, type: any) {
    if (type?.location_mode === 'required' && !dto.propertyId && !String(dto.location || '').trim()) {
      throw new BadRequestException('This request type requires a location.');
    }
    if (dto.typeId) {
      const reqFields = (await c.query(
        `SELECT field_key AS "fieldKey", label, field_type AS "fieldType" FROM property.sr_type_field WHERE type_id=$1 AND is_required=true`, [dto.typeId])).rows;
      const answers = dto.intakeData || {};
      const missing = reqFields.filter((f: any) => {
        const v = answers[f.fieldKey];
        // A boolean's "No" (false) is a valid answer; only undefined/null/'' is missing.
        if (f.fieldType === 'boolean') return v === undefined || v === null;
        return v === undefined || v === null || String(v).trim() === '';
      }).map((f: any) => f.label);
      if (missing.length) throw new BadRequestException(`Please complete: ${missing.join(', ')}`);
    }
  }

  /**
   * Save a request, and acknowledge it to the person who lodged it.
   *
   * The acknowledgement is new. Until now a resident who reported a pothole in
   * the app was told nothing at all until an officer happened to move the
   * status, which could be days: the very first message in the whole lifecycle,
   * the one that says "we have this", was the one message the product did not
   * send. It is raised here, after the transaction has committed and outside it,
   * for the same reason every other notification in this service is: a courtesy
   * that fails must never roll back the request it was about.
   *
   * It is raised once, when the request becomes REAL - a new live request, or a
   * draft being submitted - and never on a later edit, because "we have your
   * report" is only true the first time.
   */
  async saveRequest(council: string, user: string | null, dto: any) {
    const res: any = await this.saveRequestInner(council, user, dto);
    const ack = res?.acknowledge;
    if (ack) delete res.acknowledge;
    /* Triage (CRM-07), once, when the request becomes real. Not awaited: it is
       advice for the officer, and a model call must never hold up lodgement. */
    if (ack && ack.kind !== 'councillor' && res?.id) void this.triageSvc.triage(council, res.id);
    /* Build 46: the type's Responsible Officer is emailed every new request. */
    if (ack && res?.id) void this.assign.notifyResponsibleOfficer(council, res.id);
    /* Item 14: no acknowledgement while automated messages are off for it. */
    if (ack?.customerId && !(res?.id && await this.related.autoOff(council, res.id))) {
      await this.notifications.notifyCustomer(council, {
        customerId: ack.customerId,
        categoryCode: 'service_updates',
        topicCode: 'service_requests',
        title: `${ack.reference} — received`,
        body: `We have your ${ack.typeName || 'request'}${ack.location ? ` at ${ack.location}` : ''}. `
            + `We will let you know as it progresses.`,
        linkScreen: ack.kind === 'councillor' ? 'CouncillorRequestDetail' : 'ServiceRequestDetail',
        linkParams: { id: res.id, reference: ack.reference },
        moduleCode: 'service_request',
        sourceRecordId: res.id,
        eventKey: 'service_request.raised',
        merge: {
          reference: ack.reference,
          typeName: ack.typeName || 'request',
          status: ack.status || 'Received',
          location: ack.location || '',
          dueDate: ack.dueDate || '',
        },
      });
    }
    return res;
  }

  private async saveRequestInner(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      // An anonymous report is never tied to a named customer.
      const isAnonymous = dto.isAnonymous === true;
      const customerId = isAnonymous ? null : (dto.customerId || null);
      // resolve the type (drives category, workflow, routing, SLA)
      const type = dto.typeId ? (await c.query(
        `SELECT id, category_id, action_group_id, org_unit_id, vendor_id, workflow_id, sla_minutes, is_possible_claim, is_possible_hazard,
                location_mode, is_active, available_from, expiry_date,
                (is_active AND (available_from IS NULL OR available_from <= current_date) AND (expiry_date IS NULL OR expiry_date >= current_date)) AS selectable
           FROM property.sr_request_type WHERE id=$1`, [dto.typeId])).rows[0] : null;

      if (dto.id) {
        // FOR UPDATE, so the row cannot change between the decisions taken below
        // (promotion, re-routing, SLA recalculation) and the UPDATE that applies
        // them. Without it two officers saving the same request at once each
        // re-derive routing from a state the other has already moved on from.
        const cur = (await c.query(
          `SELECT is_draft, status_id, type_id, current_step_seq, received_date, row_version, priority
             FROM property.service_request WHERE id=$1 FOR UPDATE`, [dto.id])).rows[0];
        if (!cur) throw new NotFoundException('Service request not found');
        // Optimistic locking. A service request is the most contended record in
        // the system — a contact-centre officer, a field officer and a
        // supervisor can all have the same one open — and until now the second
        // save silently discarded the first person's work, with neither of them
        // told. When the client sends the version it loaded, a save against a
        // stale copy is refused instead.
        //
        // Clients that do NOT send a version keep the old last-write-wins
        // behaviour, so this can be adopted screen by screen rather than in one
        // flag day. See apps/web/src/api.ts for the web client's handling.
        if (dto.rowVersion != null && Number(dto.rowVersion) !== Number(cur.row_version)) {
          throw new ConflictException(
            'Someone else has changed this request since you opened it. Reload it to see their changes, then apply yours again.');
        }
        const goingLive = dto.isDraft !== true;
        const promoting = cur.is_draft && goingLive;
        const typeChanged = !!dto.typeId && String(cur.type_id || '') !== String(dto.typeId);
        // A request going LIVE must be complete (location + required intake fields).
        if (goingLive) await this.assertRequestComplete(c, dto, type);

        // When the type changes, re-route to the new type's department/action-group/
        // vendor and re-derive the SLA. Only reset the workflow/status when the
        // request is still at its opening (a draft, or step 1) so a mid-flight
        // request is never yanked backwards.
        const atOpening = promoting || (cur.current_step_seq ?? 1) <= 1;
        let newWfId: string | null = null, newStatusId: string | null = null, newStepSeq: number | null = null;
        if (typeChanged && atOpening) {
          newWfId = type?.workflow_id || (await c.query(`SELECT id FROM property.sr_workflow WHERE is_default LIMIT 1`)).rows[0]?.id || null;
          const fs = newWfId ? (await c.query(`SELECT seq, status_id FROM property.sr_workflow_step WHERE workflow_id=$1 ORDER BY seq LIMIT 1`, [newWfId])).rows[0] : null;
          newStatusId = fs?.status_id || null; newStepSeq = fs?.seq || 1;
        }
        const routeOrg = typeChanged ? (type?.org_unit_id || null) : null;
        const routeAg = typeChanged ? (type?.action_group_id || null) : null;
        const routeVendor = typeChanged ? (type?.vendor_id || null) : null;
        // (Re)start the SLA clock: on promotion (so a long-held draft isn't instantly
        // overdue) and on type change (new SLA). received_date is only re-stamped on
        // promotion.
        const pReceived = promoting ? new Date().toISOString() : null;
        const effReceived = pReceived || cur.received_date;
        const recomputeDue = typeChanged || promoting;
        /* The service-level targets for the type and priority now on the
           request, on the business-hours calendar (migration 0441). */
        const tgt = recomputeDue
          ? (await c.query(`SELECT * FROM property.sr_sla_targets($1, $2, $3::timestamptz)`,
              [dto.typeId || cur.type_id, dto.priority || cur.priority || 'normal', effReceived])).rows[0] || {}
          : null;
        const dueVal = recomputeDue ? (tgt?.resolution_due || null) : null;
        await c.query(
          /* location_text and property_id are held under the same rule
             intake_data has: a save that does not MENTION them leaves them
             alone. They used to be written unconditionally from `dto.location
             || null`, so any client that omitted the field wiped a stored
             address while location_kind survived, leaving a draft that claimed
             to have an address and showed a dash where it should be. */
          /* WHO REPORTED IT is held under the same rule, and this pair was the
             last in the statement still written unconditionally.
             is_anonymous and customer_id are ONE answer, not two, so they are
             guarded together by a single flag ($31). An officer who ticked
             "Anonymous" at the counter had that cleared by any later save that
             did not mention it, and because customer_id is DERIVED from the same
             answer the row then landed neither anonymous NOR attached to a
             person. Migration 0148 was written to keep "deliberately anonymous"
             apart from "customer not filled in yet"; writing both columns from
             an absent key collapsed them into the third state it exists to make
             impossible, a blank reporter with no recorded reason.
             The staff form sends both, so this was reachable through the API
             rather than through a screen. That is not a reason to leave it: the
             next caller is what the guard is for, and the five fields above it
             were each found the same way. */
          `UPDATE property.service_request SET description=$2, priority=$3,
             customer_id=CASE WHEN $31 THEN $4 ELSE customer_id END,
             property_id=CASE WHEN $26 THEN $5 ELSE property_id END,
             location_text=CASE WHEN $27 THEN $6 ELSE location_text END,
             type_id=$7, category_id=COALESCE($8, category_id),
             /* Under the same rule as location and intake_data, and for a worse
                reason than either. These three were written unconditionally, and
                neither portal caller sends any of them - so a resident who opened
                their own draft, changed a word and saved it had is_possible_hazard
                written as FALSE. On a type the council has configured as a hazard
                (a fallen power line, a dangerous tree) the flag was set correctly
                at insert from the type default and then cleared by the resident's
                own edit, and the request was lodged without the marking the
                council's own configuration says it must carry. The notes column
                went to NULL the same way, taking any staff note on the draft with
                it and leaving no audit row.
                A save that does not MENTION a field leaves it alone. */
             is_possible_claim=CASE WHEN $28 THEN $9 ELSE is_possible_claim END,
             is_possible_hazard=CASE WHEN $29 THEN $10 ELSE is_possible_hazard END,
             is_draft=$11,
             notes=CASE WHEN $30 THEN $12 ELSE notes END,
             intake_data=COALESCE($14::jsonb, intake_data), location_kind=COALESCE($15, location_kind),
             is_anonymous=CASE WHEN $31 THEN $16 ELSE is_anonymous END,
             org_unit_id=COALESCE($17, org_unit_id), action_group_id=COALESCE($18, action_group_id), vendor_id=COALESCE($19, vendor_id),
             workflow_id=COALESCE($20, workflow_id), status_id=COALESCE($21, status_id), current_step_seq=COALESCE($22, current_step_seq),
             received_date=COALESCE($23, received_date), due_date=CASE WHEN $24 THEN $25 ELSE due_date END,
             updated_by=$13 WHERE id=$1`,
          [dto.id, dto.description || null, dto.priority || 'normal', customerId, dto.propertyId || null, dto.location || null,
           dto.typeId || null, type?.category_id || null,
           dto.isPossibleClaim === true || (typeChanged && type?.is_possible_claim === true),
           dto.isPossibleHazard === true || (typeChanged && type?.is_possible_hazard === true),
           dto.isDraft === true, dto.notes || null, user,
           /* An empty object means "the answers are gone", which is what a
              resident clearing a field is asking for, and it must not be
              confused with the field being absent. `dto.intakeData ? …` treated
              {} as truthy already, so the only thing that was wrong here was a
              client that omitted the key; this states the rule explicitly so
              the next reader does not have to work it out. */
           dto.intakeData !== undefined && dto.intakeData !== null
             ? JSON.stringify(dto.intakeData) : null,
           dto.locationKind || null, isAnonymous,
           routeOrg, routeAg, routeVendor, newWfId, newStatusId, newStepSeq, pReceived, recomputeDue, dueVal,
           dto.propertyId !== undefined, dto.location !== undefined,
           /* A type change still imposes the type's own defaults, which is why
              typeChanged counts as mentioning the flags. */
           dto.isPossibleClaim !== undefined || typeChanged,
           dto.isPossibleHazard !== undefined || typeChanged,
           dto.notes !== undefined,
           /* Either key counts as mentioning the reporter, because they are one
              answer: naming a customer is a statement that the report is not
              anonymous, and ticking anonymous is a statement that there is no
              customer to name. */
           dto.isAnonymous !== undefined || dto.customerId !== undefined]);
        if (recomputeDue && tgt) {
          await c.query(
            `UPDATE property.service_request SET sla_policy_id=$2, sla_calendar_id=$3, sla_business=$4,
                    response_due_at=CASE WHEN responded_at IS NULL THEN $5 ELSE response_due_at END
              WHERE id=$1`,
            [dto.id, tgt.policy_id || null, tgt.calendar_id || null, tgt.business === true, tgt.response_due || null]);
        }
        if (promoting) {
          await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by) VALUES ($1,NULL,$2,'Request logged',$3)`, [dto.id, newStatusId || cur.status_id, user]);
          await this.onLodged(c, dto.id);
        } else if (typeChanged) {
          // Internal audit row (from = to keeps it out of the resident timeline).
          await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by) VALUES ($1,$2,$3,'Request type changed — re-routed',$4)`,
            [dto.id, cur.status_id, newStatusId || cur.status_id, user]);
        }
        // Hand back the new version so a client that stays on the form can save
        // again without reloading. Without this, sending the version you loaded
        // would make the SECOND consecutive save look like a conflict.
        // The reference number comes back too. Submitting a saved DRAFT takes
        // this branch, and the confirmation screen has nothing else to show the
        // reference of the request just lodged — a councillor who worked from a
        // draft was thanked and handed an empty reference box.
        const after = (await c.query(`SELECT row_version, reference_number FROM property.service_request WHERE id=$1`, [dto.id])).rows[0];
        return {
          id: dto.id, referenceNumber: after?.reference_number ?? null, rowVersion: after?.row_version ?? null,
          // Submitting a saved draft is the moment the council has it.
          acknowledge: promoting ? await this.ackFor(c, dto.id) : null,
        };
      }

      if (!dto.typeId) throw new BadRequestException('Choose a request type');
      if (type && type.selectable === false) throw new BadRequestException('This request type is not currently available (it is inactive or outside its availability dates).');
      const isDraft = dto.isDraft === true;
      // A request created LIVE must be complete (location + required intake fields).
      if (!isDraft) await this.assertRequestComplete(c, dto, type);
      const ref = (await c.query(`SELECT meta.next_sequence_value('SR_REFERENCE') AS n`)).rows[0].n;
      const wfId = type?.workflow_id || (await c.query(`SELECT id FROM property.sr_workflow WHERE is_default LIMIT 1`)).rows[0]?.id || null;
      // initial status = first workflow step (or 'received')
      const firstStep = wfId ? (await c.query(`SELECT seq, status_id FROM property.sr_workflow_step WHERE workflow_id=$1 ORDER BY seq LIMIT 1`, [wfId])).rows[0] : null;
      const statusId = firstStep?.status_id || (await c.query(`SELECT id FROM property.sr_status WHERE code='received'`)).rows[0]?.id;
      const received = dto.receivedDate || new Date().toISOString();
      /* Both service-level targets, from the policy for this type and priority
         on the council's business-hours calendar (migration 0441). A type with
         no policy keeps its own minutes on the calendar, exactly as before. */
      const tg = (await c.query(`SELECT * FROM property.sr_sla_targets($1, $2, $3::timestamptz)`,
        [dto.typeId, dto.priority || 'normal', received])).rows[0] || {};
      const due = tg.resolution_due || null;
      const lodgedBy = dto.lodgedBy === 'customer' ? 'customer' : 'staff';

      const r = await c.query(
        `INSERT INTO property.service_request
           (reference_number, category_id, type_id, customer_id, property_id, location_text, description, status_id, workflow_id,
            current_step_seq, org_unit_id, action_group_id, vendor_id, priority, lodged_by, lodged_by_user_id, received_date, due_date,
            is_possible_claim, is_possible_hazard, is_draft, notes, intake_data, location_kind, is_anonymous, created_by, updated_by,
            sla_policy_id, sla_calendar_id, sla_business, response_due_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23::jsonb,$24,$25,$26,$26,$27,$28,$29,$30) RETURNING id`,
        [ref, type?.category_id || dto.categoryId || null, dto.typeId, customerId, dto.propertyId || null, dto.location || null,
         dto.description || null, statusId, wfId, firstStep?.seq || 1, type?.org_unit_id || null, type?.action_group_id || null, type?.vendor_id || null,
         dto.priority || 'normal', lodgedBy, user, received, due,
         dto.isPossibleClaim === true || type?.is_possible_claim === true, dto.isPossibleHazard === true || type?.is_possible_hazard === true, isDraft, dto.notes || null,
         dto.intakeData ? JSON.stringify(dto.intakeData) : '{}', dto.locationKind || null, isAnonymous, user,
         tg.policy_id || null, tg.calendar_id || null, tg.business === true, tg.response_due || null]);
      const id = r.rows[0].id;
      if (!isDraft) {
        await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by) VALUES ($1,NULL,$2,'Request logged',$3)`, [id, statusId, user]);
        await this.onLodged(c, id);
      }
      return { id, referenceNumber: ref, acknowledge: isDraft ? null : await this.ackFor(c, id) };
    });
  }

  /** Build 32: a request just lodged gets its first stage's checklist and
   *  branches, is routed by location (item 9) and handed to a team member by
   *  the team's assignment method (item 7). Never stops a request lodging. */
  private async onLodged(c: any, id: string) {
    try {
      await c.query('SAVEPOINT on_lodged');
      const sr = (await c.query(`SELECT workflow_id, current_step_seq FROM property.service_request WHERE id=$1`, [id])).rows[0];
      if (sr?.workflow_id && sr.current_step_seq != null) await this.engine.enterStep(c, id, sr.workflow_id, Number(sr.current_step_seq));
      await this.assign.applyOnLodge(c, id);
      await c.query('RELEASE SAVEPOINT on_lodged');
    } catch { await c.query('ROLLBACK TO SAVEPOINT on_lodged').catch(() => undefined); }
  }

  /** What the acknowledgement needs, read where the row is already to hand. An
   *  anonymous report and a request lodged at the counter for nobody in
   *  particular both come back with no customer, and the caller sends nothing. */
  private async ackFor(c: any, id: string) {
    return (await c.query(
      `SELECT sr.customer_id AS "customerId", sr.reference_number AS reference,
              st.name AS status, t.name AS "typeName", COALESCE(t.kind,'service') AS kind,
              COALESCE(p.formatted_address, sr.location_text) AS location,
              to_char(sr.due_date AT TIME ZONE 'Australia/Sydney', 'DD/MM/YYYY') AS "dueDate"
         FROM property.service_request sr
         LEFT JOIN property.sr_status st ON st.id = sr.status_id
         LEFT JOIN property.sr_request_type t ON t.id = sr.type_id
         LEFT JOIN property.property p ON p.id = sr.property_id
        WHERE sr.id=$1`, [id])).rows[0] || null;
  }

  /**
   * Move a request to a new status, and tell the person who lodged it.
   *
   * The notification is raised AFTER the change is committed and outside its
   * transaction, deliberately. A notification is a courtesy on top of the thing
   * that actually happened; raising it inside would mean a failure to notify
   * rolls back the status change itself, which is exactly backwards. (And
   * `notifyCustomer` never throws — see its own note.)
   */
  async changeStatus(council: string, user: string | null, id: string, dto: any) {
    const res: any = await this.changeStatusInner(council, user, id, dto);
    const n = res?.notify;
    /* Item 14: with automated messages off, a status change tells the customer
       nothing by itself; only words the officer chose to share still go. */
    if (n?.customerId && n.autoOff && !n.publicComment) n.customerId = null;
    if (n?.customerId) {
      // Closing a request and moving it along are the same code path but not the
      // same message. The one a resident reads most carefully is the last one,
      // and a council that wants to say something different at the end - what
      // was done, how to ask for a review - needs the end to be addressable on
      // its own. `is_final` already decides that everywhere else in this
      // service, so it decides it here too rather than a second list of codes.
      const finalised = n.isFinal === true;
      await this.notifications.notifyCustomer(council, {
        customerId: n.customerId,
        categoryCode: 'service_updates',
        topicCode: 'service_requests',
        title: `${n.reference} — ${n.status}`,
        // The officer's own words when they shared them, because "Under
        // Investigation" tells a resident less than the sentence explaining it.
        body: n.publicComment || `Your ${n.typeName || 'request'} has moved to ${n.status}.`,
        linkScreen: n.kind === 'councillor' ? 'CouncillorRequestDetail' : 'ServiceRequestDetail',
        linkParams: { id, reference: n.reference },
        moduleCode: 'service_request',
        sourceRecordId: id,
        eventKey: finalised ? 'service_request.finalised' : 'service_request.status_changed',
        merge: {
          reference: n.reference,
          typeName: n.typeName || 'request',
          status: n.status,
          previousStatus: n.previousStatus || '',
          location: n.location || '',
          // The same sentence under two names. The closing message calls it the
          // outcome because that is what it is, and the running one calls it the
          // officer's note; a council writing either template should not have to
          // know which word the other one uses.
          outcome: n.publicComment || '',
          officerNote: n.publicComment || '',
        },
      });
    }
    /* 26 November testing: EVERYONE WHO LINKED THEIR REPORT TO THIS REQUEST is
       told with the person who lodged it, so one update reaches every affected
       resident. Each hears about the request they added their report to, and
       never who else reported it. The council's switch for automated messages
       is honoured the same way. */
    const nl = (res as any)?.notifyLinked;
    if (nl && !(nl.autoOff && !nl.publicComment)) {
      const n = nl;
      const linked = await this.tenant.query<any>(council,
        `SELECT DISTINCT c.customer_id FROM property.sr_corroboration c JOIN property.service_request sr ON sr.id=c.request_id
          WHERE c.request_id=$1 AND c.customer_id IS NOT NULL AND c.customer_id IS DISTINCT FROM sr.customer_id`, [id]).catch(() => [] as any[]);
      for (const l of linked) {
        await this.notifications.notifyCustomer(council, {
          customerId: l.customer_id, categoryCode: 'service_updates', topicCode: 'service_requests',
          title: `${n.reference} — ${n.status}`,
          body: n.publicComment || `The ${n.typeName || 'request'} you added your report to has moved to ${n.status}.`,
          linkScreen: 'ServiceRequestDetail', linkParams: { id, reference: n.reference },
          moduleCode: 'service_request', sourceRecordId: id,
          eventKey: n.isFinal === true ? 'service_request.finalised' : 'service_request.status_changed',
          merge: { reference: n.reference, typeName: n.typeName || 'request', status: n.status, previousStatus: n.previousStatus || '', location: '', outcome: n.publicComment || '', officerNote: n.publicComment || '' },
        }).catch(() => undefined);
      }
      if (res && linked.length) (res as any).linkedReportersTold = linked.length;
    }
    /* Item 11: finalising a parent can finalise its open children with the same
       closing comment; each child's customer is told under their own reference
       (by the change of status on that child, which also honours its own
       automated message switch). */
    let childrenFinalised = 0;
    const failedChildren: string[] = [];
    if (res?.finalised && dto.finaliseChildren === true) {
      const kids = await this.tenant.query<any>(council,
        `SELECT sr.id, sr.reference_number AS ref FROM property.service_request sr JOIN property.sr_status st ON st.id=sr.status_id
          WHERE sr.group_parent_id=$1 AND sr.deleted_at IS NULL AND NOT st.is_final ORDER BY sr.received_date`, [id]);
      for (const k of kids) {
        try {
          await this.changeStatus(council, user, k.id, { statusId: res.finalStatusId, comment: dto.comment, commentPublic: dto.commentPublic,
            note: `Finalised with its parent ${res.reference}`, breachReasonCode: dto.breachReasonCode, breachReasonText: dto.breachReasonText, override: dto.override, overrideReason: dto.overrideReason || (dto.override ? `Finalised with its parent ${res.reference}` : undefined) });
          childrenFinalised++;
        } catch (e: any) { failedChildren.push(`${k.ref}: ${String(e?.message || e)}`); }
      }
    }
    return { ok: true, ...(dto.finaliseChildren === true ? { childrenFinalised, failedChildren } : {}) };
  }

  private async changeStatusInner(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const sr = (await c.query(`SELECT status_id, workflow_id, current_step_seq, is_draft, action_group_id FROM property.service_request WHERE id=$1`, [id])).rows[0];
      if (!sr) throw new NotFoundException('Service request not found');
      const target = dto.statusId
        ? (await c.query(`SELECT id, is_final FROM property.sr_status WHERE id=$1`, [dto.statusId])).rows[0]
        : (await c.query(`SELECT id, is_final FROM property.sr_status WHERE code=$1`, [dto.statusCode])).rows[0];
      if (!target) throw new BadRequestException('Unknown status');
      // Enforce a closing comment whenever a request is finalised (reaches a
      // final status), no matter which path did it — the status dropdown, the
      // Kanban board, or the finalise endpoint. This guarantees every finalised
      // request carries a recorded reason for closure. `comment` is the text a
      // resident/officer would read; the audit `note` is only an internal label.
      const commentText = String(dto.comment || '').trim();
      if (target.is_final === true && !commentText) {
        throw new BadRequestException('A closing comment is required to finalise a request — record what was done to resolve it.');
      }
      /* Item 15: a request that missed a service level carries a breach reason
         before it is finalised, when the council requires one. */
      if (target.is_final === true && !sr.is_draft) {
        const b = await this.related.breachState(c, id);
        if (b.breached && dto.breachReasonCode) await this.related.putBreachReason(c, user, id, dto.breachReasonCode, dto.breachReasonText);
        else if (b.breached && b.mode === 'required' && !b.code)
          throw new BadRequestException('This request missed its service level. Choose a breach reason before finalising it.');
      }
      /* Build 32: the workflow decides whether this move is allowed (items 2
         and 3: enforced transitions, overrides with a reason, reopening). */
      const move = await this.engine.checkMove(c, user, sr, target, dto);
      const step = move.toSeq != null ? { seq: move.toSeq } : null;
      await c.query(
        `UPDATE property.service_request SET status_id=$2, current_step_seq=COALESCE($3, current_step_seq),
           finalised_date = CASE WHEN $4 THEN COALESCE(finalised_date, now()) ELSE NULL END, is_draft=false, updated_by=$5,
           reopen_count = reopen_count + CASE WHEN $6 THEN 1 ELSE 0 END, last_reopened_at = CASE WHEN $6 THEN now() ELSE last_reopened_at END WHERE id=$1`,
        [id, target.id, step?.seq || null, target.is_final === true, user, move.reopen]);
      // A comment can be posted alongside the status change so the officer can
      // explain it — and optionally share that explanation with the customer in
      // the app (commentPublic). `note` alone (used by non-final kanban moves)
      // only writes the audit trail; it never posts a customer-facing comment.
      // The audit note holds only an internal label — never the officer's comment
      // text. Anything meant for the customer goes to sr_comment (below) with its
      // own is_internal flag; the resident timeline never renders this note.
      const kind = dto.auto ? 'auto' : move.kind;
      const detail = dto.auto ? { ...(dto.autoDetail || {}), why: dto.autoWhy || null } : move.detail;
      await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by, kind, detail) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
        [id, sr.status_id, target.id, [move.note, dto.autoWhy, dto.note].filter(Boolean).join('. ') || null, user, kind, detail ? JSON.stringify(detail) : null]);
      /* Entering a new stage sets up its checklist and branches (items 4 and
         6), and a stage with its own team hands the request to that team, by
         the team's assignment method (item 7). */
      if (sr.workflow_id && step?.seq != null && Number(step.seq) !== Number(sr.current_step_seq ?? -1)) {
        const entered = await this.engine.enterStep(c, id, sr.workflow_id, Number(step.seq));
        if (entered.actionGroupId && entered.actionGroupId !== sr.action_group_id) {
          await c.query(`UPDATE property.service_request SET action_group_id=$2, officer_user_id=NULL, officer_name=NULL, officer_email=NULL WHERE id=$1`, [id, entered.actionGroupId]);
          await this.assign.autoAssign(c, id, entered.actionGroupId);
        }
      }
      // The reopening reason, when it was given on its own rather than as the comment.
      if (move.reopen && !commentText && move.detail?.reason) {
        const me = (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0];
        await c.query(`INSERT INTO property.sr_comment (request_id, body, is_internal, author_user_id, author_name) VALUES ($1,$2,$3,$4,$5)`,
          [id, `Reopened: ${String(move.detail.reason).slice(0, 4000)}`, dto.commentPublic !== true, user, me?.display_name || null]);
      }
      if (commentText) {
        const me = (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0];
        const isInternal = dto.commentPublic !== true;   // default private unless explicitly shared
        await c.query(
          `INSERT INTO property.sr_comment (request_id, body, is_internal, author_user_id, author_name) VALUES ($1,$2,$3,$4,$5)`,
          [id, commentText.slice(0, 5000), isInternal, user, me?.display_name || null]);
      }
      // Everything the notification needs, gathered here where the row is
      // already to hand — the caller raises it after this transaction commits.
      // A draft has not been lodged yet and an anonymous report has nobody to
      // tell, so both come back with no customer and no notification is raised.
      const n = (await c.query(
        `SELECT sr.customer_id AS "customerId", sr.reference_number AS reference, sr.is_draft AS "isDraft",
                st.name AS status, st.is_final AS "isFinal", t.name AS "typeName", COALESCE(t.kind,'service') AS kind,
                prev.name AS "previousStatus",
                COALESCE(p.formatted_address, sr.location_text) AS location
           FROM property.service_request sr
           LEFT JOIN property.sr_status st ON st.id = sr.status_id
           LEFT JOIN property.sr_status prev ON prev.id = $2
           LEFT JOIN property.sr_request_type t ON t.id = sr.type_id
           LEFT JOIN property.property p ON p.id = sr.property_id
          WHERE sr.id=$1`, [id, sr.status_id])).rows[0];
      const off = (await c.query(`SELECT auto_messages_off FROM property.service_request WHERE id=$1`, [id])).rows[0]?.auto_messages_off === true;
      return {
        ok: true,
        finalised: target.is_final === true, finalStatusId: target.id, reference: n?.reference,
        notify: n && n.customerId && !n.isDraft
          ? { ...n, autoOff: off, publicComment: dto.commentPublic === true ? commentText : null }
          : null,
        notifyLinked: n && !n.isDraft ? { ...n, autoOff: off, publicComment: dto.commentPublic === true ? commentText : null } : null,
      };
    });
  }

  finalise(council: string, user: string | null, id: string, dto: any = {}) {
    // A closing comment is mandatory — changeStatus rejects a final status with
    // no comment. Pass the officer's comment (and any share flag) straight through.
    return this.changeStatus(council, user, id, {
      statusCode: 'finalised',
      note: dto.note || 'Request finalised',
      comment: dto.comment,
      commentPublic: dto.commentPublic,
      breachReasonCode: dto.breachReasonCode,
      breachReasonText: dto.breachReasonText,
      finaliseChildren: dto.finaliseChildren === true,
    });
  }

  /** Move a request to a Kanban stage (drag-and-drop). Uses that stage's entry
   *  status (lowest sort order). No-op if the request is already in the stage. */
  async moveToStage(council: string, user: string | null, id: string, stage: string, extra: { comment?: string; commentPublic?: boolean; override?: boolean; overrideReason?: string; reopenReason?: string } = {}) {
    /* Build 32: of the statuses in the lane, the one the request's workflow
       allows from where it is, so the board never picks a status the workflow
       would refuse when another in the same lane is allowed. */
    const st = (await this.tenant.query<any>(council,
      `SELECT s.id FROM property.sr_status s
         LEFT JOIN property.service_request sr ON sr.id=$2
         LEFT JOIN property.sr_workflow_step ws ON ws.workflow_id=sr.workflow_id AND ws.status_id=s.id
         LEFT JOIN property.sr_workflow_transition t ON t.workflow_id=sr.workflow_id AND t.from_seq=sr.current_step_seq AND t.to_seq=ws.seq
        WHERE s.stage=$1 ORDER BY (t.id IS NOT NULL) DESC, s.sort_order, s.name LIMIT 1`, [stage, id]))[0];
    if (!st) throw new BadRequestException('No status is configured for that stage');
    /* The comment the board now asks for (26) goes the same way as Change
       status's: on the request's comments, shared with the customer only when
       the officer ticked it. */
    const comment = String(extra.comment || '').trim();
    return this.changeStatus(council, user, id, { statusId: st.id, note: `Moved to “${stage}” on the board`, ...(comment ? { comment, commentPublic: extra.commentPublic === true } : {}),
      override: extra.override === true, overrideReason: extra.overrideReason, reopenReason: extra.reopenReason });
  }

  /** Build 48: a breakdown slice is a level of the Org Structure (People & Payroll).
   *  division is the Directorate level (the name is kept for the older screens). */
  /** What a slice with no value is called: a type nobody chose, or a request with no place in the Org Structure. */
  static breakdownNone(by: string): string { return by === 'type' ? 'Unassigned' : 'Not in the Org Structure yet'; }
  static breakdownLabel(by: string): { label: string; join: string } {
    const j = `LEFT JOIN property.v_org_unit_slots us ON us.id=sr.structure_unit_id`;
    if (by === 'type') return { label: 't.name', join: '' };
    if (by === 'division' || by === 'directorate') return { label: 'us.directorate', join: j };
    if (by === 'section') return { label: 'us.section', join: j };
    if (by === 'team') return { label: 'us.team', join: j };
    return { label: 'COALESCE(us.department, us.name)', join: j };
  }

  /**
   * The requests behind one breakdown slice (drill-down), capped at 300.
   *
   * The cheapest capped register in the product to make honest, for the same
   * reason `ratings` was: the true number is ALREADY on the screen, one pixel
   * away. `breakdown` above counts each slice in the database, so the row an
   * officer clicks says "Roads, 4,200" and the drill-down it opens hands back 300
   * of them and then said "300 requests". Two numbers about the same slice, on the
   * same screen, three seconds apart, and the smaller one looked like the answer.
   *
   * So this needs no count endpoint either. It reports the cap it applied and the
   * screen compares that against the slice total it is already holding.
   * A council closing 40,000 requests a year passes 300 in a single slice of a
   * single quarter, so on real data this was not an edge case, it was every slice.
   */
  async breakdownRequests(council: string, by: 'division' | 'directorate' | 'department' | 'section' | 'team' | 'type', value: string, opts: { from?: string; to?: string; kind?: 'service' | 'councillor'; viewer?: { userId?: string | null; perms?: string[] } | null } = {}) {
    const from = opts.from || null, to = opts.to || null, kind = opts.kind || 'service';
    const visB = opts.viewer ? this.visSql(await this.visibleTo(council, opts.viewer), opts.viewer.userId) : '';
    const { label, join } = SrService.breakdownLabel(by);
    return this.tenant.query(council,
      `SELECT sr.id, sr.reference_number AS "referenceNumber", t.name AS "type",
              COALESCE(p.formatted_address, sr.location_text, 'undefined') AS "location",
              st.name AS "status", st.color AS "color", sr.received_date AS "receivedDate",
              (sr.finalised_date IS NULL AND sr.due_date < now()) AS "overdue"
         FROM property.service_request sr ${join}
         LEFT JOIN property.sr_request_type t ON t.id=sr.type_id
         LEFT JOIN property.sr_status st ON st.id=sr.status_id
         LEFT JOIN property.property p ON p.id=sr.property_id
        WHERE sr.is_draft=false AND sr.deleted_at IS NULL AND COALESCE(t.kind, 'service') = $4 AND COALESCE(${label}, '${SrService.breakdownNone(by)}') = $1
          AND ($2::date IS NULL OR sr.received_date::date >= $2) AND ($3::date IS NULL OR sr.received_date::date <= $3)${visB}
        ORDER BY sr.received_date DESC LIMIT ${BREAKDOWN_DRILL_CAP}`, [value, from, to, kind]);
  }

  async assignToMe(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const me = (await c.query(`SELECT id, display_name, email FROM platform.app_user WHERE id=$1`, [user])).rows[0];
      await c.query(`UPDATE property.service_request SET officer_user_id=$2, officer_name=$3, officer_email=$4, updated_by=$2 WHERE id=$1`,
        [id, user, me?.display_name || null, me?.email || null]);
      await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by) SELECT $1, status_id, status_id, $2, $3 FROM property.service_request WHERE id=$1`,
        [id, `Assigned to ${me?.display_name || 'me'}`, user]);
      return { ok: true };
    });
  }

  async reallocate(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      let officerName: string | null = null, officerEmail: string | null = null;
      if (dto.officerUserId) {
        const u = (await c.query(`SELECT display_name, email FROM platform.app_user WHERE id=$1`, [dto.officerUserId])).rows[0];
        officerName = u?.display_name || null; officerEmail = u?.email || null;
      }
      await c.query(
        `UPDATE property.service_request SET
           officer_user_id=COALESCE($2, officer_user_id), officer_name=COALESCE($3, officer_name), officer_email=COALESCE($4, officer_email),
           action_group_id=COALESCE($5, action_group_id), updated_by=$6 WHERE id=$1`,
        /* Build 48: the request's place in the Org Structure follows its type's
           Responsible Officer, so reallocating changes who has it, not where it sits. */
        [id, dto.officerUserId || null, officerName, officerEmail, dto.actionGroupId || null, user]);
      await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by) SELECT $1, status_id, status_id, 'Reallocated', $2 FROM property.service_request WHERE id=$1`, [id, user]);
      return { ok: true };
    });
  }

  /**
   * A COMMENT THE RESIDENT CAN SEE, AND WAS NEVER TOLD ABOUT.
   *
   * `is_internal = false` means the comment and its files are visible to the
   * customer in the app. That was the whole of it: the comment was written, it
   * appeared in their app, and nothing reached them. A resident found out by
   * opening the app on the off-chance, or they did not find out. The only way
   * an officer's words reached anybody was as a passenger on a status change,
   * so "reply to the resident" and "move the request along" were the same
   * action whether or not they belonged together.
   *
   * ===================== WHAT IS DELIBERATELY NOT SENT ========================
   *
   * An INTERNAL note sends nothing, obviously, and the check is `isInternal`
   * rather than anything about the text.
   *
   * A comment by the RESIDENT THEMSELVES sends nothing either. The portal has
   * its own addComment, which does not call this, but an officer acting on a
   * resident's behalf at the counter goes through here - so the send is skipped
   * when the comment's author is the customer. Emailing somebody their own
   * words back is the kind of thing that teaches people to ignore an inbox.
   *
   * The notification goes out AFTER the transaction commits, not inside it. A
   * mail failure must never roll back a comment an officer has written.
   */
  async addComment(council: string, user: string | null, id: string, dto: any) {
    const isInternal = dto.isInternal !== false;

    const written = await this.tenant.withUser(council, user, async (c) => {
      const atts = Array.isArray(dto.attachments) ? dto.attachments : [];
      if (!dto.body?.trim() && !atts.length) throw new BadRequestException('Enter a comment or attach a file');
      const me = (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0];
      // is_internal=false means the note (and its files) are visible to the customer in the app.
      const body = (dto.body || '').trim() || (atts.length ? '(attachment)' : '');
      const cid = (await c.query(
        `INSERT INTO property.sr_comment (request_id, body, is_internal, author_user_id, author_name) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [id, body, isInternal, user, me?.display_name || null])).rows[0].id;
      for (const a of atts) await this.insertAttachment(council, c, user, id, cid, { ...a, isPublic: !isInternal });
      /* Item 13: staff tagged in an internal note. */
      if (Array.isArray(dto.mentions) && dto.mentions.length) await this.related.recordMentions(council, c, user, id, cid, isInternal, dto.mentions, body);

      if (isInternal) return null;
      /* The same shape and the same joins changeStatus uses, including
         `is_draft`: a comment on a draft the resident has not submitted must
         not email them about it. `kind` comes off the TYPE, which is where the
         councillor/service split lives, and decides which screen the link
         opens. */
      const sr = (await c.query(`
        SELECT sr.customer_id AS "customerId", sr.reference_number AS reference, sr.is_draft AS "isDraft",
               COALESCE(t.kind, 'service') AS kind,
               t.name AS "typeName", st.name AS status,
               COALESCE(p.formatted_address, sr.location_text) AS location
          FROM property.service_request sr
          LEFT JOIN property.sr_status st ON st.id = sr.status_id
          LEFT JOIN property.sr_request_type t ON t.id = sr.type_id
          LEFT JOIN property.property p ON p.id = sr.property_id
         WHERE sr.id = $1`, [id])).rows[0];
      if (!sr?.customerId || sr.isDraft) return null;
      /* Their own words, back at them. An officer taking a comment at the
         counter on the resident's behalf goes through this method, and emailing
         somebody a copy of what they just said is how an inbox gets ignored. */
      if (dto.onBehalfOfCustomer === true) return null;
      return { ...sr, comment: body, officerName: me?.display_name || '' };
    });

    if (written) {
      await this.notifications.notifyCustomer(council, {
        customerId: written.customerId,
        categoryCode: 'service_updates',
        topicCode: 'service_requests',
        title: `${written.reference} — an update from the council`,
        /* The comment itself is the body. A notice saying only "there is a new
           comment, open the app to read it" is a second errand, and on a lock
           screen it is worse than nothing. */
        body: written.comment,
        linkScreen: written.kind === 'councillor' ? 'CouncillorRequestDetail' : 'ServiceRequestDetail',
        linkParams: { id, reference: written.reference },
        moduleCode: 'service_request',
        sourceRecordId: id,
        eventKey: 'service_request.comment_added',
        merge: {
          reference: written.reference,
          typeName: written.typeName || 'request',
          status: written.status || '',
          location: written.location || '',
          comment: written.comment,
          officerName: written.officerName,
        },
      }).catch(() => { /* the comment is saved; a mail failure is not its problem */ });
    }
    return { ok: true };
  }

  addCommunication(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by)
         VALUES ('service_request',$1,$2,$3,$4,$5,now(),$6)`,
        [id, dto.kind || 'note', dto.direction || 'outbound', dto.subject || null, dto.body || null, user]);
      return { ok: true };
    });
  }

  rate(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const rating = Math.max(1, Math.min(5, Math.round(Number(dto.rating) || 0)));
      await c.query(`UPDATE property.service_request SET rating=$2, rating_comment=$3, rating_at=now() WHERE id=$1`, [id, rating, dto.comment || null]);
      return { ok: true, rating };
    });
  }

  async deleteRequest(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      // Soft delete — the request is hidden everywhere but its history, comments
      // and attachments are retained (records-retention obligation). Idempotent.
      const r = await c.query(`UPDATE property.service_request SET deleted_at=now(), updated_by=$2 WHERE id=$1 AND deleted_at IS NULL`, [id, user]);
      if (!r.rowCount) {
        const exists = (await c.query(`SELECT 1 FROM property.service_request WHERE id=$1`, [id])).rowCount;
        if (!exists) throw new NotFoundException('Service request not found');
      }
      return { ok: true };
    });
  }

  // ---- reporting ------------------------------------------------------------
  /** Breakdown of requests by an organisational or type dimension. */
  async breakdown(council: string, by: 'division' | 'directorate' | 'department' | 'section' | 'team' | 'type', opts: { from?: string; to?: string; kind?: 'service' | 'councillor'; viewer?: { userId?: string | null; perms?: string[] } | null } = {}) {
    const from = opts.from || null, to = opts.to || null, kind = opts.kind || 'service';
    const visB = opts.viewer ? this.visSql(await this.visibleTo(council, opts.viewer), opts.viewer.userId) : '';
    /* The request type is ALWAYS joined, as `t`, because the kind filter needs
       it on every grouping. It used to be joined only when grouping BY type,
       which is why the first version of that filter referenced a table that
       was not in the query on the other three groupings: caught by srtest's
       "Breakdown by department returns totals". Grouping by type now reads its
       label off the same join rather than asking for a second one. */
    const { label, join } = SrService.breakdownLabel(by);
    const rows = await this.tenant.query<any>(council,
      `SELECT COALESCE(${label}, '${SrService.breakdownNone(by)}') AS "name",
              count(*) AS "total",
              count(*) FILTER (WHERE sr.finalised_date IS NULL) AS "open",
              count(*) FILTER (WHERE sr.finalised_date IS NULL AND sr.due_date < now()) AS "overdue",
              count(*) FILTER (WHERE sr.finalised_date IS NOT NULL) AS "finalised"
         FROM property.service_request sr
              LEFT JOIN property.sr_request_type t ON t.id = sr.type_id
              ${join}
        WHERE sr.is_draft=false AND sr.deleted_at IS NULL AND COALESCE(t.kind, 'service') = $3 AND ($1::date IS NULL OR sr.received_date::date >= $1) AND ($2::date IS NULL OR sr.received_date::date <= $2)${visB}
        GROUP BY 1 ORDER BY "total" DESC`, [from, to, kind]);
    return rows.map((r) => ({ name: r.name, total: Number(r.total), open: Number(r.open), overdue: Number(r.overdue), finalised: Number(r.finalised) }));
  }

  /**
   * Ratings register + average satisfaction.
   *
   * THE CHEAPEST CAP IN THE PRODUCT TO MAKE HONEST, because the true totals were
   * already here. Both row lists below stop at 500, but `agg.n` and `fbAgg.n` are
   * counted over the WHOLE table in the same round trip the screen already makes,
   * so every number on this screen - the average, the star histogram, the by-type
   * table, the six-month trend - has always covered every rating ever given. Only
   * the two ROW LISTS were silent, and the screen had no way to know it.
   *
   * So this one needs no count endpoint and costs nothing extra: it only has to
   * SAY what its cap is, so the screen can compare the list it was handed against
   * the count already sitting beside it. Ratings arrive with a finalised request,
   * so a council closing 40,000 requests a year at a 10% response rate passes 500
   * within about eighteen months. After that, the comment an officer is hunting
   * for - the one the resident quoted down the phone - is behind the cap while
   * the average above it still says 4.1 from 3,900 responses.
   */
  async ratings(council: string) {
    const list = await this.tenant.query(council,
      `SELECT sr.reference_number AS "referenceNumber", t.name AS "type", cu.full_name AS "customer",
              sr.rating, sr.rating_service AS "ratingService", sr.rating_app AS "ratingApp",
              sr.rating_contact AS "ratingContact", sr.rating_comment AS "comment", sr.rating_at AS "ratedAt"
         FROM property.service_request sr
         LEFT JOIN property.sr_request_type t ON t.id=sr.type_id
         LEFT JOIN property.customer cu ON cu.id=sr.customer_id
        WHERE sr.rating IS NOT NULL AND sr.deleted_at IS NULL ORDER BY sr.rating_at DESC LIMIT ${RATINGS_CAP}`);
    const agg = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, round(avg(rating)::numeric,2) AS avg,
              round(avg(rating_service)::numeric,1) AS "avgService", round(avg(rating_app)::numeric,1) AS "avgApp",
              count(*) FILTER (WHERE rating_contact) AS "contactRequested"
         FROM property.service_request WHERE rating IS NOT NULL AND deleted_at IS NULL`))[0];
    // Star distribution (5→1) for the histogram.
    const distRows = await this.tenant.query<any>(council,
      `SELECT rating::int AS stars, count(*)::int AS n FROM property.service_request WHERE rating IS NOT NULL AND deleted_at IS NULL GROUP BY rating`);
    const distribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const r of distRows) distribution[r.stars] = Number(r.n);
    // Average rating by request type (min 1 rating).
    const byType = (await this.tenant.query<any>(council,
      `SELECT t.name AS type, count(*)::int AS n, round(avg(sr.rating)::numeric,2) AS avg
         FROM property.service_request sr JOIN property.sr_request_type t ON t.id=sr.type_id
        WHERE sr.rating IS NOT NULL AND sr.deleted_at IS NULL GROUP BY t.name ORDER BY avg DESC, n DESC LIMIT 20`))
      .map((r: any) => ({ type: r.type, count: Number(r.n), average: Number(r.avg) }));
    // Monthly trend (last 6 months): count + average.
    const trend = (await this.tenant.query<any>(council,
      `SELECT to_char(date_trunc('month', rating_at), 'Mon YYYY') AS month, date_trunc('month', rating_at) AS m,
              count(*)::int AS n, round(avg(rating)::numeric,2) AS avg
         FROM property.service_request WHERE rating IS NOT NULL AND deleted_at IS NULL AND rating_at > now() - interval '6 months'
        GROUP BY 1,2 ORDER BY m`))
      .map((r: any) => ({ month: r.month, count: Number(r.n), average: Number(r.avg) }));

    // ---- Resident APP feedback (the About screen) — shown alongside ratings. ----
    const fbItems = await this.tenant.query(council,
      `SELECT f.id, f.rating, f.category, f.message, f.app_version AS "appVersion", f.status,
              f.created_at AS "createdAt", cu.full_name AS "customer"
         FROM property.portal_feedback f LEFT JOIN property.customer cu ON cu.id=f.customer_id
        ORDER BY f.created_at DESC LIMIT ${RATINGS_CAP}`);
    const fbAgg = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, round(avg(rating)::numeric,2) AS avg, count(*) FILTER (WHERE rating>=4) AS positive
         FROM property.portal_feedback`))[0];
    const fbDistRows = await this.tenant.query<any>(council,
      `SELECT rating::int AS stars, count(*)::int AS n FROM property.portal_feedback WHERE rating IS NOT NULL GROUP BY rating`);
    const fbDistribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const r of fbDistRows) fbDistribution[r.stars] = Number(r.n);
    const fbByCategory = (await this.tenant.query<any>(council,
      `SELECT COALESCE(category,'other') AS category, count(*)::int AS n FROM property.portal_feedback GROUP BY 1 ORDER BY n DESC`))
      .map((r: any) => ({ category: r.category, count: Number(r.n) }));

    return {
      average: Number(agg.avg || 0), count: Number(agg.n || 0),
      avgService: Number(agg.avgService || 0), avgApp: Number(agg.avgApp || 0),
      contactRequested: Number(agg.contactRequested || 0),
      /* `count` above is the whole-table count and `ratings` is the capped 500,
         so the screen has both halves and only needed the cap to compare them. */
      distribution, byType, trend, ratings: list, ratingsCap: RATINGS_CAP,
      feedback: {
        average: Number(fbAgg.avg || 0), count: Number(fbAgg.n || 0), positive: Number(fbAgg.positive || 0),
        distribution: fbDistribution, byCategory: fbByCategory, items: fbItems, cap: RATINGS_CAP,
      },
    };
  }

  /** Mark a piece of resident app feedback as reviewed (or back to new). */
  async setFeedbackReviewed(council: string, user: string | null, id: string, reviewed: boolean) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.portal_feedback SET status=$2 WHERE id=$1 RETURNING id`, [id, reviewed ? 'reviewed' : 'new']);
      if (!r.rowCount) throw new NotFoundException('Feedback not found');
      return { id, status: reviewed ? 'reviewed' : 'new' };
    });
  }

  /** Service-standards / SLA performance per request type. */
  async serviceStandards(council: string, opts: { from?: string; to?: string; kind?: 'service' | 'councillor' } = {}) {
    const from = opts.from || null, to = opts.to || null, kind = opts.kind || 'service';
    const rows = await this.tenant.query<any>(council,
      `SELECT t.name AS "type",
              count(*) FILTER (WHERE sr.finalised_date IS NOT NULL) AS "finalised",
              count(*) FILTER (WHERE sr.finalised_date IS NOT NULL AND sr.finalised_date <= sr.due_date) AS "onTime",
              count(*) FILTER (WHERE sr.finalised_date IS NULL AND sr.due_date < now()) AS "overdueOpen",
              count(*) FILTER (WHERE sr.reopen_count > 0) AS "reopened", COALESCE(sum(sr.reopen_count), 0) AS "reopenEvents",
              round(t.sla_minutes/1440.0, 1) AS "slaDays"
         FROM property.service_request sr JOIN property.sr_request_type t ON t.id=sr.type_id
        WHERE sr.is_draft=false AND sr.deleted_at IS NULL AND t.kind = $3 AND ($1::date IS NULL OR sr.received_date::date >= $1) AND ($2::date IS NULL OR sr.received_date::date <= $2)
        GROUP BY t.name, t.sla_minutes HAVING count(*) FILTER (WHERE sr.finalised_date IS NOT NULL) > 0 ORDER BY t.name`, [from, to, kind]);
    return rows.map((r) => {
      const finalised = Number(r.finalised), onTime = Number(r.onTime);
      return { type: r.type, slaDays: Number(r.slaDays), finalised, onTime, overdueOpen: Number(r.overdueOpen), reopened: Number(r.reopened || 0), reopenEvents: Number(r.reopenEvents || 0), onTimePct: finalised ? Math.round(onTime / finalised * 100) : null };
    });
  }

  // ==========================================================================
  //  Workflow builder — a workflow is a set of ordered stages, each with its
  //  own status, DEFAULT SLA, responsible action group / officer, a checklist,
  //  and the stages it may move to next (a real graph, not just a line).
  // ==========================================================================
  async getWorkflow(council: string, id: string) {
    const wf = (await this.tenant.query<any>(council,
      `SELECT id, code, name, is_default AS "isDefault", is_active AS "isActive", family_code AS "familyCode", version, state,
              published_at AS "publishedAt", based_on_id AS "basedOnId", enforce_transitions AS "enforceTransitions",
              (SELECT count(*)::int FROM property.service_request sr WHERE sr.workflow_id=w.id AND sr.finalised_date IS NULL AND sr.deleted_at IS NULL AND NOT sr.is_draft) AS "runningRequests"
         FROM property.sr_workflow w WHERE id=$1`, [id]))[0];
    if (!wf) throw new NotFoundException('Workflow not found');
    const steps = await this.tenant.query<any>(council,
      `SELECT ws.id, ws.seq, ws.name, ws.sla_hours AS "slaHours", ws.is_terminal AS "isTerminal", ws.is_start AS "isStart", ws.join_rule AS "joinRule",
              ws.officer_email AS "officerEmail", ws.instructions, ws.action_group_id AS "actionGroupId", ag.name AS "actionGroup",
              s.id AS "statusId", s.code AS "statusCode", s.name AS "statusName", s.stage, s.color
         FROM property.sr_workflow_step ws
         JOIN property.sr_status s ON s.id=ws.status_id
         LEFT JOIN property.sr_action_group ag ON ag.id=ws.action_group_id
        WHERE ws.workflow_id=$1 ORDER BY ws.seq`, [id]);
    for (const st of steps) {
      st.actions = await this.tenant.query(council,
        `SELECT id, seq, label, is_required AS "isRequired", depends_on AS "dependsOn" FROM property.sr_workflow_step_action WHERE step_id=$1 ORDER BY seq, label`, [st.id]);
      st.branches = await this.tenant.query(council,
        `SELECT seq, name, action_group_id AS "actionGroupId", officer_user_id AS "officerUserId", sla_hours AS "slaHours", checklist FROM property.sr_workflow_step_branch WHERE step_id=$1 ORDER BY seq`, [st.id]);
    }
    const transitions = await this.tenant.query(council,
      `SELECT from_seq AS "fromSeq", to_seq AS "toSeq", conditions, match_mode AS "matchMode", is_default AS "isDefault", rule_order AS "ruleOrder", name
         FROM property.sr_workflow_transition WHERE workflow_id=$1 ORDER BY from_seq, rule_order, to_seq`, [id]);
    const versions = await this.workflowVersions(council, wf.familyCode);
    return { ...wf, steps, transitions, versions, operators: OPERATORS, conditionFields: CONDITION_FIELDS };
  }

  /** Every version of a workflow family, newest first (item 5). */
  async workflowVersions(council: string, familyCode: string) {
    return this.tenant.query(council,
      `SELECT w.id, w.version, w.state, w.name, w.published_at AS "publishedAt", u.display_name AS "publishedBy",
              (SELECT count(*)::int FROM property.service_request sr WHERE sr.workflow_id=w.id AND sr.finalised_date IS NULL AND sr.deleted_at IS NULL AND NOT sr.is_draft) AS "runningRequests"
         FROM property.sr_workflow w LEFT JOIN platform.app_user u ON u.id=w.published_by WHERE w.family_code=$1 ORDER BY w.version DESC`, [familyCode]);
  }

  /**
   * Save a workflow (item 5). A new workflow is published as version 1. Saving
   * a PUBLISHED workflow never changes it: the changes go to its draft (made
   * from it if there is none), and the draft is what Publish makes live. An
   * archived version cannot be changed.
   */
  async saveWorkflow(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, (c) => this.saveWorkflowIn(c, user, dto));
  }
  /** The save itself, on a connection the caller holds, so configuration
   *  promotion (build 33) can save workflows inside its one transaction.
   *  `dto.newVersion` makes a published workflow save as a new version even
   *  when no request has run on it yet, so an import can be reversed. */
  async saveWorkflowIn(c: any, user: string | null, dto: any) {
    {
      if (!dto.name?.trim()) throw new BadRequestException('A workflow needs a name');
      const steps: any[] = Array.isArray(dto.steps) ? dto.steps : [];
      if (!steps.length) throw new BadRequestException('A workflow needs at least one stage');
      let wfId = dto.id;
      let draft = false, version = 1;
      if (wfId) {
        const cur = (await c.query(`SELECT id, code, family_code, version, state, name, is_default FROM property.sr_workflow WHERE id=$1`, [wfId])).rows[0];
        if (!cur) throw new NotFoundException('Workflow not found');
        if (cur.state === 'archived') throw new BadRequestException(`Version ${cur.version} is archived and cannot be changed. Open the published version or its draft.`);
        const everUsed = (await c.query(`SELECT 1 FROM property.service_request WHERE workflow_id=$1 LIMIT 1`, [cur.id])).rows.length > 0;
        const hasDraft = (await c.query(`SELECT 1 FROM property.sr_workflow WHERE family_code=$1 AND state='draft'`, [cur.family_code])).rows.length > 0;
        if (cur.state === 'published' && !everUsed && !hasDraft && dto.newVersion !== true) {
          /* No request has ever run on it, so nothing can depend on it yet:
             it is changed where it stands, keeping its version number. */
          version = cur.version;
        } else if (cur.state === 'published') {
          const existing = (await c.query(`SELECT id, version FROM property.sr_workflow WHERE family_code=$1 AND state='draft'`, [cur.family_code])).rows[0];
          if (existing) { wfId = existing.id; version = existing.version; }
          else {
            version = Number((await c.query(`SELECT max(version) AS v FROM property.sr_workflow WHERE family_code=$1`, [cur.family_code])).rows[0].v) + 1;
            wfId = (await c.query(
              `INSERT INTO property.sr_workflow (code, name, is_default, family_code, version, state, based_on_id, updated_by, enforce_transitions)
               SELECT $1,$2,false,$3,$4,'draft',$5,$6, enforce_transitions FROM property.sr_workflow WHERE id=$5 RETURNING id`,
              [`${cur.family_code}_V${version}`, dto.name, cur.family_code, version, cur.id, user])).rows[0].id;
          }
          draft = true;
        } else { draft = true; version = cur.version; }
        await c.query(`UPDATE property.sr_workflow SET name=$2, is_active=true, updated_by=$3, updated_at=now() WHERE id=$1`, [wfId, dto.name, user]);
        if (typeof dto.enforceTransitions === 'boolean') await c.query(`UPDATE property.sr_workflow SET enforce_transitions=$2 WHERE id=$1`, [wfId, dto.enforceTransitions]);
        if (dto.isDefault === true) {
          const fam = (await c.query(`SELECT family_code FROM property.sr_workflow WHERE id=$1`, [wfId])).rows[0].family_code;
          await c.query(`UPDATE property.sr_workflow SET is_default=false WHERE family_code<>$1`, [fam]);
          await c.query(`UPDATE property.sr_workflow SET is_default=true WHERE family_code=$1 AND state='published'`, [fam]);
        }
      } else {
        const code = dto.code || ('WF_' + String(dto.name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40));
        wfId = (await c.query(`INSERT INTO property.sr_workflow (code, name, is_default, family_code, version, state, published_at, published_by, updated_by) VALUES ($1,$2,$3,$1,1,'published',now(),$4,$4) RETURNING id`,
          [code, dto.name, dto.isDefault === true, user])).rows[0].id;
        if (dto.isDefault === true) await c.query(`UPDATE property.sr_workflow SET is_default=false WHERE id<>$1`, [wfId]);
        await c.query(`UPDATE property.sr_workflow SET enforce_transitions=$2 WHERE id=$1`, [wfId, dto.enforceTransitions !== false]);
      }
      // rebuild stages, checklists, branches and transitions from scratch (idempotent save)
      await c.query(`DELETE FROM property.sr_workflow_transition WHERE workflow_id=$1`, [wfId]);
      await c.query(`DELETE FROM property.sr_workflow_step WHERE workflow_id=$1`, [wfId]);   // cascades to actions and branches
      let seq = 0;
      const actionKeys = new Set<string>();
      for (const st of steps) { seq += 1; let a = 0; for (const x of (Array.isArray(st.actions) ? st.actions : [])) if (x?.label?.trim()) { a += 1; actionKeys.add(`${seq}.${a}`); } }
      seq = 0;
      for (const st of steps) {
        seq += 1;
        const status = st.statusId
          ? (await c.query(`SELECT id FROM property.sr_status WHERE id=$1`, [st.statusId])).rows[0]
          : (await c.query(`SELECT id FROM property.sr_status WHERE code=$1`, [st.statusCode])).rows[0];
        if (!status) throw new BadRequestException(`Stage ${seq} has no valid status`);
        const joinRule = st.joinRule === 'any' ? 'any' : 'all';
        const stepId = (await c.query(
          `INSERT INTO property.sr_workflow_step (workflow_id, seq, status_id, name, sla_hours, action_group_id, officer_email, instructions, is_terminal, is_start, join_rule)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [wfId, seq, status.id, st.name || null, st.slaHours ?? null, st.actionGroupId || null, st.officerEmail || null,
           st.instructions || null, st.isTerminal === true, st.isStart === true || seq === 1, joinRule]))
          .rows[0].id;
        let aseq = 0;
        for (const a of (Array.isArray(st.actions) ? st.actions : [])) {
          if (!a?.label?.trim()) continue;
          aseq += 1;
          // Item 6: an action waits only for actions in this stage or an earlier one, never itself.
          const deps = (Array.isArray(a.dependsOn) ? a.dependsOn : []).map((d: any) => ({ stepSeq: Number(d.stepSeq), actionSeq: Number(d.actionSeq) }))
            .filter((d: any) => actionKeys.has(`${d.stepSeq}.${d.actionSeq}`) && (d.stepSeq < seq || (d.stepSeq === seq && d.actionSeq !== aseq)));
          for (const d of deps) if (d.stepSeq === seq && d.actionSeq > aseq) {
            // A later action in the same stage is allowed, but not a loop back to this one.
            const other = (Array.isArray(st.actions) ? st.actions.filter((x: any) => x?.label?.trim()) : [])[d.actionSeq - 1];
            if ((other?.dependsOn || []).some((x: any) => Number(x.stepSeq) === seq && Number(x.actionSeq) === aseq))
              throw new BadRequestException(`In stage ${seq}, "${a.label.trim()}" and "${other.label}" wait for each other, so neither could ever be completed.`);
          }
          await c.query(`INSERT INTO property.sr_workflow_step_action (step_id, seq, label, is_required, depends_on) VALUES ($1,$2,$3,$4,$5::jsonb)`,
            [stepId, aseq, a.label.trim(), a.isRequired === true, JSON.stringify(deps)]);
        }
        // Item 4: parallel branches on this stage.
        let bseq = 0;
        for (const b of (Array.isArray(st.branches) ? st.branches : [])) {
          if (!String(b?.name || '').trim()) continue;
          bseq += 1;
          const checklist = (Array.isArray(b.checklist) ? b.checklist : String(b.checklist || '').split('\n')).map((x: any) => String(x?.label ?? x).trim()).filter(Boolean);
          await c.query(`INSERT INTO property.sr_workflow_step_branch (step_id, seq, name, action_group_id, officer_user_id, sla_hours, checklist) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
            [stepId, bseq, String(b.name).trim().slice(0, 120), b.actionGroupId || null, b.officerUserId || null, b.slaHours ?? null, JSON.stringify(checklist)]);
        }
        if (bseq === 1) throw new BadRequestException(`Stage ${seq} has one branch. A stage splits into two or more branches, or none.`);
      }
      // transitions: either explicit rules from dto, or a sensible default (linear + finalise)
      const trans: Array<{ f: number; to: number; conditions: any[]; matchMode: string; isDefault: boolean; ruleOrder: number; name: string | null }> = [];
      if (Array.isArray(dto.transitions) && dto.transitions.length) {
        for (const [i, t] of dto.transitions.entries()) {
          const f = Number(t.fromSeq), to = Number(t.toSeq);
          if (!(f >= 1 && to >= 1 && f <= seq && to <= seq && f !== to)) continue;
          const conditions = (Array.isArray(t.conditions) ? t.conditions : []).map((x: any) => ({ field: String(x?.field || ''), op: String(x?.op || ''), value: x?.value ?? null }));
          for (const x of conditions) {
            if (!(CONDITION_FIELDS as readonly string[]).includes(x.field) && !/^custom:[A-Za-z0-9_]{1,60}$/.test(x.field)) throw new BadRequestException(`A rule from stage ${f} tests "${x.field}", which is not a field a rule can test.`);
            if (!(OPERATORS as readonly string[]).includes(x.op)) throw new BadRequestException(`A rule from stage ${f} uses "${x.op}", which is not one of the operators.`);
            if (!['is_empty', 'is_not_empty'].includes(x.op) && (x.value == null || String(x.value).trim() === '')) throw new BadRequestException(`A rule from stage ${f} needs a value for "${describeCondition(x)}".`);
          }
          trans.push({ f, to, conditions, matchMode: t.matchMode === 'any' ? 'any' : 'all', isDefault: t.isDefault === true, ruleOrder: Number(t.ruleOrder) || (i + 1) * 10, name: t.name ? String(t.name).slice(0, 120) : null });
        }
        for (let f = 1; f <= seq; f++) if (trans.filter((t) => t.f === f && t.isDefault).length > 1) throw new BadRequestException(`Stage ${f} has more than one default move. Choose one.`);
      } else {
        for (let i = 1; i < seq; i++) trans.push({ f: i, to: i + 1, conditions: [], matchMode: 'all', isDefault: false, ruleOrder: 100, name: null });
        const term = steps.findIndex((s) => s.isTerminal === true) + 1;
        if (term > 0) for (let i = 1; i < term; i++) trans.push({ f: i, to: term, conditions: [], matchMode: 'all', isDefault: false, ruleOrder: 100, name: null });
      }
      const seen = new Set<string>();
      for (const t of trans) {
        const k = `${t.f}-${t.to}`; if (seen.has(k)) continue; seen.add(k);
        await c.query(`INSERT INTO property.sr_workflow_transition (workflow_id, from_seq, to_seq, conditions, match_mode, is_default, rule_order, name) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
          [wfId, t.f, t.to, JSON.stringify(t.conditions), t.matchMode, t.isDefault, t.ruleOrder, t.name]);
      }
      return { id: wfId, steps: seq, draft, version };
    }
  }

  /** Item 5: publish a draft. It becomes the version request types use for new
   *  requests; the version it replaces is archived; running requests stay put. */
  async publishWorkflow(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, (c) => this.publishWorkflowIn(c, user, id));
  }
  async publishWorkflowIn(c: any, user: string | null, id: string) {
    {
      const d = (await c.query(`SELECT id, family_code, version, state FROM property.sr_workflow WHERE id=$1`, [id])).rows[0];
      if (!d) throw new NotFoundException('Workflow not found');
      if (d.state !== 'draft') throw new BadRequestException('Only a draft can be published.');
      const prev = (await c.query(`SELECT id, is_default FROM property.sr_workflow WHERE family_code=$1 AND state='published'`, [d.family_code])).rows[0];
      if (prev) await c.query(`UPDATE property.sr_workflow SET state='archived', is_default=false, updated_by=$2, updated_at=now() WHERE id=$1`, [prev.id, user]);
      await c.query(`UPDATE property.sr_workflow SET state='published', published_at=now(), published_by=$2, is_default=$3, updated_by=$2, updated_at=now() WHERE id=$1`, [id, user, !!prev?.is_default]);
      const types = prev ? (await c.query(`UPDATE property.sr_request_type SET workflow_id=$2 WHERE workflow_id=$1`, [prev.id, id])).rowCount || 0 : 0;
      return { id, version: d.version, previousId: prev?.id || null, requestTypesMoved: types };
    }
  }

  /** Throw a draft away. Nothing runs on a draft, so nothing else changes. */
  async discardWorkflowDraft(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const d = (await c.query(`SELECT state FROM property.sr_workflow WHERE id=$1`, [id])).rows[0];
      if (d?.state !== 'draft') throw new BadRequestException('Only a draft can be discarded.');
      const used = (await c.query(`SELECT 1 FROM property.service_request WHERE workflow_id=$1 UNION ALL SELECT 1 FROM property.sr_request_type WHERE workflow_id=$1 LIMIT 1`, [id])).rowCount;
      if (used) throw new BadRequestException('This draft is in use, so it cannot be discarded.');
      await c.query(`DELETE FROM property.sr_workflow WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  /** Item 5: what changed between two versions, in words. */
  async compareWorkflows(council: string, aId: string, bId: string) {
    const [a, b] = [await this.getWorkflow(council, aId), await this.getWorkflow(council, bId)];
    const changes: Array<{ area: string; change: string }> = [];
    const stageName = (w: any, seq: number) => w.steps.find((s: any) => s.seq === seq)?.name || `stage ${seq}`;
    const n = Math.max(a.steps.length, b.steps.length);
    for (let i = 1; i <= n; i++) {
      const x = a.steps.find((s: any) => s.seq === i), y = b.steps.find((s: any) => s.seq === i);
      if (x && !y) { changes.push({ area: `Stage ${i}`, change: `"${x.name}" removed` }); continue; }
      if (!x && y) { changes.push({ area: `Stage ${i}`, change: `"${y.name}" added` }); continue; }
      const diff = (label: string, p: any, q: any) => { if (String(p ?? '') !== String(q ?? '')) changes.push({ area: `Stage ${i}, ${y.name}`, change: `${label}: ${p ?? 'none'} → ${q ?? 'none'}` }); };
      diff('Name', x.name, y.name); diff('Status', x.statusName, y.statusName); diff('Service level (hours)', x.slaHours, y.slaHours);
      diff('Team', x.actionGroup, y.actionGroup); diff('Final stage', x.isTerminal ? 'yes' : 'no', y.isTerminal ? 'yes' : 'no'); diff('Branches join on', x.joinRule, y.joinRule);
      const al = (s: any) => s.actions.map((t: any) => `${t.label}${t.isRequired ? ' (required)' : ''}${(t.dependsOn || []).length ? ` waits for ${t.dependsOn.length}` : ''}`).join('; ');
      diff('Checklist', al(x) || 'none', al(y) || 'none');
      const bl = (s: any) => s.branches.map((t: any) => t.name).join(', ');
      diff('Branches', bl(x) || 'none', bl(y) || 'none');
    }
    const tl = (w: any) => new Map<string, string>(w.transitions.map((t: any) => [`${t.fromSeq}-${t.toSeq}`,
      `${(t.conditions || []).map(describeCondition).join(t.matchMode === 'any' ? ' or ' : ' and ') || 'no conditions'}${t.isDefault ? ', default' : ''}`]));
    const ta = tl(a), tb = tl(b);
    for (const [k, v] of tb) { const [f, t] = k.split('-').map(Number); if (!ta.has(k)) changes.push({ area: 'Moves', change: `Added: ${stageName(b, f)} → ${stageName(b, t)} (${v})` }); else if (ta.get(k) !== v) changes.push({ area: 'Moves', change: `${stageName(b, f)} → ${stageName(b, t)}: ${ta.get(k)} → ${v}` }); }
    for (const [k] of ta) if (!tb.has(k)) { const [f, t] = k.split('-').map(Number); changes.push({ area: 'Moves', change: `Removed: ${stageName(a, f)} → ${stageName(a, t)}` }); }
    return { a: { id: a.id, version: a.version, state: a.state }, b: { id: b.id, version: b.version, state: b.state }, changes };
  }

  /** Item 5: an administrator moves running requests from one version to another. Recorded on each. */
  async moveRequestsToVersion(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const from = (await c.query(`SELECT id, family_code, version FROM property.sr_workflow WHERE id=$1`, [dto?.fromId])).rows[0];
      const to = (await c.query(`SELECT id, family_code, version, state FROM property.sr_workflow WHERE id=$1`, [dto?.toId])).rows[0];
      if (!from || !to) throw new NotFoundException('Workflow not found');
      if (from.family_code !== to.family_code) throw new BadRequestException('Requests can only be moved between versions of the same workflow.');
      if (to.state !== 'published') throw new BadRequestException('Requests can only be moved to the published version.');
      const ids: string[] = Array.isArray(dto?.requestIds) && dto.requestIds.length ? dto.requestIds : (await c.query(
        `SELECT id FROM property.service_request WHERE workflow_id=$1 AND finalised_date IS NULL AND deleted_at IS NULL AND NOT is_draft`, [from.id])).rows.map((r: any) => r.id);
      let moved = 0;
      for (const rid of ids) {
        const sr = (await c.query(`SELECT id, status_id, current_step_seq FROM property.service_request WHERE id=$1 AND workflow_id=$2`, [rid, from.id])).rows[0];
        if (!sr) continue;
        const keep = (await c.query(`SELECT seq FROM property.sr_workflow_step WHERE workflow_id=$1 AND seq=$2 AND status_id=$3`, [to.id, sr.current_step_seq, sr.status_id])).rows[0];
        const byStatus = keep || (await c.query(`SELECT seq FROM property.sr_workflow_step WHERE workflow_id=$1 AND status_id=$2 ORDER BY seq LIMIT 1`, [to.id, sr.status_id])).rows[0];
        const seq = byStatus?.seq ?? (await c.query(`SELECT min(seq) AS s FROM property.sr_workflow_step WHERE workflow_id=$1`, [to.id])).rows[0].s;
        await c.query(`UPDATE property.service_request SET workflow_id=$2, current_step_seq=$3, updated_by=$4 WHERE id=$1`, [rid, to.id, seq, user]);
        await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by, kind, detail) VALUES ($1,$2,$2,$3,$4,'version',$5::jsonb)`,
          [rid, sr.status_id, `Moved from workflow version ${from.version} to version ${to.version}${dto?.reason ? `: ${String(dto.reason).slice(0, 300)}` : ''}`, user, JSON.stringify({ from: from.version, to: to.version })]);
        await this.engine.enterStep(c, rid, to.id, Number(seq));
        moved++;
      }
      return { moved };
    });
  }

  // ---- Items 1, 4 and 6 on a request ------------------------------------------
  /** The request's current stage: checklist, branches, whether it is ready to finish, and where it would go. */
  async requestWorkflow(council: string, id: string) {
    return this.tenant.withUser(council, null, async (c) => {
      const view = await this.engine.actionsIn(c, id);
      const ready = await this.engine.stageReady(c, id);
      const sr = (await c.query(`SELECT workflow_id, current_step_seq, reopen_count AS "reopenCount", routing_reason AS "routingReason", assigned_by_method AS "assignedByMethod" FROM property.service_request WHERE id=$1`, [id])).rows[0];
      const next = sr?.workflow_id && sr.current_step_seq != null ? await this.engine.pickTransition(c, id, sr.workflow_id, Number(sr.current_step_seq)) : null;
      const names = sr?.workflow_id ? new Map<number, string>((await c.query(`SELECT ws.seq, COALESCE(ws.name, s.name) AS n FROM property.sr_workflow_step ws JOIN property.sr_status s ON s.id=ws.status_id WHERE ws.workflow_id=$1`, [sr.workflow_id])).rows.map((r: any) => [Number(r.seq), r.n])) : new Map();
      return { ...view, ready: ready.ready, notReadyBecause: ready.why, reopenCount: sr?.reopenCount ?? 0, routingReason: sr?.routingReason || null, assignedByMethod: sr?.assignedByMethod || null,
        next: next ? { ...next, toName: (next as any).toSeq != null ? names.get((next as any).toSeq) : null, optionNames: ((next as any).options || []).map((s: number) => ({ seq: s, name: names.get(s) })) } : null };
    });
  }

  async setRequestAction(council: string, user: string | null, id: string, key: string, done: boolean) {
    await this.tenant.withUser(council, user, (c) => this.engine.setActionDone(c, user, id, key, done));
    const advanced = done ? await this.autoFinish(council, user, id) : null;
    return { ...(await this.requestWorkflow(council, id)), advanced };
  }

  async updateBranch(council: string, user: string | null, id: string, branchId: string, dto: any) {
    await this.tenant.withUser(council, user, async (c) => {
      const b = (await c.query(`SELECT id, status, checklist FROM property.sr_request_branch WHERE id=$1 AND request_id=$2`, [branchId, id])).rows[0];
      if (!b) throw new NotFoundException('That branch is not on this request.');
      if (dto?.officerUserId !== undefined) {
        const u = dto.officerUserId ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [dto.officerUserId])).rows[0] : null;
        await c.query(`UPDATE property.sr_request_branch SET officer_user_id=$2, officer_name=$3 WHERE id=$1`, [branchId, dto.officerUserId || null, u?.display_name || null]);
      }
      if (dto?.actionGroupId !== undefined) await c.query(`UPDATE property.sr_request_branch SET action_group_id=$2 WHERE id=$1`, [branchId, dto.actionGroupId || null]);
      if (Array.isArray(dto?.checklist)) {
        const cur: any[] = Array.isArray(b.checklist) ? b.checklist : [];
        const next = cur.map((x, i) => ({ ...x, done: dto.checklist[i]?.done === true }));
        await c.query(`UPDATE property.sr_request_branch SET checklist=$2::jsonb WHERE id=$1`, [branchId, JSON.stringify(next)]);
      }
      if (dto?.complete === true) {
        const cl: any[] = (await c.query(`SELECT checklist FROM property.sr_request_branch WHERE id=$1`, [branchId])).rows[0].checklist || [];
        const open = cl.filter((x) => !x.done);
        if (open.length) throw new BadRequestException(`This branch's checklist is not finished: ${open.map((x) => x.label).join(', ')}.`);
        await c.query(`UPDATE property.sr_request_branch SET status='done', completed_by=$2, completed_at=now() WHERE id=$1`, [branchId, user]);
        const nm = (await c.query(`SELECT name FROM property.sr_request_branch WHERE id=$1`, [branchId])).rows[0].name;
        await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by, kind, detail) SELECT $1, status_id, status_id, $2, $3, 'branch', $4::jsonb FROM property.service_request WHERE id=$1`,
          [id, `Branch "${nm}" completed`, user, JSON.stringify({ branchId })]);
      }
      if (dto?.reopen === true) await c.query(`UPDATE property.sr_request_branch SET status='open', completed_by=NULL, completed_at=NULL WHERE id=$1`, [branchId]);
    });
    const advanced = dto?.complete === true ? await this.autoFinish(council, user, id) : null;
    return { ...(await this.requestWorkflow(council, id)), advanced };
  }

  /** When the stage's work is done and a rule (or the default) decides where it goes, move it. */
  private async autoFinish(council: string, user: string | null, id: string) {
    const r = await this.tenant.withUser(council, user, async (c) => {
      const ready = await this.engine.stageReady(c, id);
      if (!ready.ready) return null;
      const sr = (await c.query(`SELECT workflow_id, current_step_seq FROM property.service_request WHERE id=$1`, [id])).rows[0];
      if (!sr?.workflow_id || sr.current_step_seq == null) return null;
      const has = (await c.query(`SELECT 1 FROM property.sr_workflow_step_action a JOIN property.sr_workflow_step ws ON ws.id=a.step_id WHERE ws.workflow_id=$1 AND ws.seq=$2 UNION ALL
                                   SELECT 1 FROM property.sr_workflow_step_branch b JOIN property.sr_workflow_step ws ON ws.id=b.step_id WHERE ws.workflow_id=$1 AND ws.seq=$2 LIMIT 1`, [sr.workflow_id, sr.current_step_seq])).rowCount;
      if (!has) return null;
      const pick = await this.engine.pickTransition(c, id, sr.workflow_id, Number(sr.current_step_seq));
      if (pick.kind !== 'rule' && pick.kind !== 'default') return null;
      /* A request is never finalised by a rule on its own: finalising needs a
         closing comment, so an officer finishes the stage and writes it. */
      const fin = (await c.query(`SELECT s.is_final FROM property.sr_workflow_step ws JOIN property.sr_status s ON s.id=ws.status_id WHERE ws.workflow_id=$1 AND ws.seq=$2`, [sr.workflow_id, (pick as any).toSeq])).rows[0];
      return fin?.is_final ? null : pick;
    });
    if (!r) return null;
    return this.goToStep(council, user, id, (r as any).toSeq, (r as any).why, { transitionId: (r as any).transitionId, rule: r.kind });
  }

  /** Item 1: finish the current stage. The rules decide where it goes, or the officer chooses (toSeq). */
  async finishStage(council: string, user: string | null, id: string, dto: any = {}) {
    const pre = await this.tenant.withUser(council, user, async (c) => {
      const sr = (await c.query(`SELECT workflow_id, current_step_seq FROM property.service_request WHERE id=$1`, [id])).rows[0];
      if (!sr) throw new NotFoundException('Service request not found');
      if (!sr.workflow_id || sr.current_step_seq == null) throw new BadRequestException('This request has no workflow, so choose its next status with Change status.');
      const ready = await this.engine.stageReady(c, id);
      if (!ready.ready) throw new BadRequestException(`This stage is not finished yet: ${ready.why.join('; ')}.`);
      return { sr, pick: await this.engine.pickTransition(c, id, sr.workflow_id, Number(sr.current_step_seq)) };
    });
    const { pick } = pre;
    if (pick.kind === 'rule' || pick.kind === 'default') return this.goToStep(council, user, id, (pick as any).toSeq, (pick as any).why, { transitionId: (pick as any).transitionId, rule: pick.kind }, dto);
    if (pick.kind === 'choose') {
      const to = Number(dto?.toSeq);
      if (!(pick as any).options.includes(to)) {
        const err: any = new BadRequestException('No rule decides where this request goes next, so choose the next stage.');
        throw err;
      }
      return this.goToStep(council, user, id, to, 'The officer chose the next stage', { rule: 'chosen' }, dto);
    }
    throw new BadRequestException('This stage has no move onwards in the workflow.');
  }

  /** Item 6: a work order raised from this request waits for one of its actions (or for nothing). */
  async setJobWaitsFor(council: string, user: string | null, id: string, jobId: string, actionKey: string | null) {
    return this.tenant.withUser(council, user, async (c) => {
      const j = (await c.query(`SELECT id FROM property.job WHERE id=$1 AND service_request_id=$2`, [jobId, id])).rows[0];
      if (!j) throw new NotFoundException('That work order was not raised from this request.');
      const key = actionKey ? String(actionKey) : null;
      if (key) {
        const sr = (await c.query(`SELECT workflow_id FROM property.service_request WHERE id=$1`, [id])).rows[0];
        const m = key.match(/^(\d+)\.(\d+)$/);
        const ok = m && sr?.workflow_id && (await c.query(`SELECT 1 FROM property.sr_workflow_step_action a JOIN property.sr_workflow_step ws ON ws.id=a.step_id WHERE ws.workflow_id=$1 AND ws.seq=$2 AND a.seq=$3`, [sr.workflow_id, Number(m[1]), Number(m[2])])).rowCount;
        if (!ok) throw new BadRequestException('That action is not on this request\'s workflow.');
      }
      await c.query(`UPDATE property.job SET waits_for_action=$2 WHERE id=$1`, [jobId, key]);
      return { jobId, waitsForAction: key };
    });
  }

  private async goToStep(council: string, user: string | null, id: string, toSeq: number, why: string, detail: any, dto: any = {}) {
    const st = (await this.tenant.query<any>(council,
      `SELECT ws.status_id FROM property.sr_workflow_step ws JOIN property.service_request sr ON sr.workflow_id=ws.workflow_id WHERE sr.id=$1 AND ws.seq=$2`, [id, toSeq]))[0];
    if (!st) throw new BadRequestException('That stage is not in the workflow.');
    await this.changeStatus(council, user, id, { statusId: st.status_id, toSeq, auto: true, autoWhy: why, autoDetail: detail, comment: dto?.comment, commentPublic: dto?.commentPublic });
    return { toSeq, why };
  }

  async deleteWorkflow(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const used = (await c.query(`SELECT 1 FROM property.sr_request_type WHERE workflow_id=$1 UNION ALL SELECT 1 FROM property.service_request WHERE workflow_id=$1 LIMIT 1`, [id])).rowCount;
      if (used) throw new BadRequestException('This workflow is in use by a request type or request — deactivate it instead.');
      const isDefault = (await c.query(`SELECT is_default FROM property.sr_workflow WHERE id=$1`, [id])).rows[0]?.is_default;
      if (isDefault) throw new BadRequestException('You cannot delete the default workflow.');
      await c.query(`DELETE FROM property.sr_workflow WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  // ==========================================================================
  //  SLA override — the SLA is DEFAULTED from the request type, but a permitted
  //  user (route-gated with requests.sla) may adjust a request's due date. Who,
  //  when and why is recorded, and the change is written to the status history.
  // ==========================================================================
  async overrideSla(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const sr = (await c.query(
        `SELECT sr.received_date, sr.due_date, sr.status_id, t.sla_editable
           FROM property.service_request sr LEFT JOIN property.sr_request_type t ON t.id=sr.type_id
          WHERE sr.id=$1`, [id])).rows[0];
      if (!sr) throw new NotFoundException('Service request not found');
      if (sr.sla_editable === false) throw new BadRequestException('SLA adjustment is not permitted for this request type.');
      let due: string | null = null;
      if (dto.dueDate) {
        due = (await c.query(`SELECT $1::timestamptz AS d`, [dto.dueDate])).rows[0].d;
      } else if (dto.slaMinutes != null && dto.slaMinutes !== '') {
        const mins = Math.max(0, Math.round(Number(dto.slaMinutes)));
        due = (await c.query(`SELECT ($1::timestamptz + ($2 || ' minutes')::interval) AS d`, [sr.received_date, String(mins)])).rows[0].d;
      } else {
        throw new BadRequestException('Provide a new due date or SLA duration');
      }
      await c.query(
        `UPDATE property.service_request SET due_date=$2, sla_overridden=true, sla_override_reason=$3, sla_override_by=$4, sla_override_at=now(), updated_by=$4 WHERE id=$1`,
        [id, due, dto.reason || null, user]);
      await c.query(
        `INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by)
         VALUES ($1,$2,$2,$3,$4)`,
        [id, sr.status_id, `SLA adjusted — due ${String(due).slice(0, 16).replace('T', ' ')}${dto.reason ? ' (' + dto.reason + ')' : ''}`, user]);
      return { ok: true, dueDate: due };
    });
  }

  // ==========================================================================
  //  AI intake — turn a spoken/typed description into a categorised request
  //  with a matched location. The built-in matcher runs entirely on-device
  //  (request-type synonyms + the street/property register). If a council has
  //  configured an LLM it is used to refine the result, falling back to the
  //  built-in matcher on any error so an offline install always works.
  // ==========================================================================
  private static readonly STOP = new Set(['the', 'and', 'for', 'are', 'was', 'has', 'been', 'near', 'there', 'this', 'that', 'with', 'from', 'have', 'here', 'please', 'report', 'reporting', 'would', 'like', 'about', 'some', 'they', 'them', 'his', 'her', 'our', 'you', 'your', 'can', 'not', 'but', 'out', 'off', 'its', 'onto', 'into', 'over', 'under', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'is', 'it', 'my', 'i', 'we', 'be', 'by', 'up']);

  private stems(text: string): Set<string> {
    const set = new Set<string>();
    for (const raw of String(text || '').toLowerCase().split(/[^a-z0-9]+/)) {
      if (raw.length < 2 || SrService.STOP.has(raw)) continue;
      set.add(raw);
      if (raw.length > 3 && raw.endsWith('s')) set.add(raw.slice(0, -1));   // crude singular
      // …and the verb forms, so "attacked" reaches the synonym "Attack" and
      // "tagged" reaches "Tag". The plural was the whole of the stemming, which
      // left every inflected verb an officer dictates worth nothing.
      for (const v of verbStems(raw)) set.add(v);
    }
    return set;
  }
  private hasStem(set: Set<string>, word: string): boolean {
    const w = word.toLowerCase();
    if (set.has(w)) return true;
    if (w.length > 3 && w.endsWith('s') && set.has(w.slice(0, -1))) return true;
    return false;
  }

  /**
   * TEST THE AI (build 28). Three steps, each answered in words: are the
   * settings usable, does the model answer a sentence, and can the photo model
   * read an image. Sends a one-pixel image and a two-word prompt: nothing about
   * anybody.
   */
  async aiTest(council: string) {
    const d = await this.ai.diagnose(council);
    const steps: Array<{ step: string; ok: boolean; detail: string }> = [];
    steps.push({ step: 'Settings', ok: d.ok, detail: d.ok ? `Provider ${d.provider}, model ${d.model}${d.photoModel && d.photoModel !== d.model ? `, photos read with ${d.photoModel}` : ''}.` : String(d.reason) });
    const lastStep = async () => {
      const last = await this.ai.lastPhoto(council);
      if (last) steps.push({ step: 'The last photo a person sent', ok: !!last.ok, detail: `${new Date(last.readAt).toLocaleString('en-AU', { timeZone: process.env.COUNCIL_TZ || 'Australia/Sydney' })}: ${last.ok ? 'read' : `not read. ${last.detail || ''}`} (${last.model || 'model not known'}, ${Math.round(Number(last.bytes || 0) / 1024)} KB, ${last.seconds} seconds).` });
    };
    if (!d.ok) { await lastStep(); return { ok: false, steps }; }
    const text = await this.ai.complete(council, 'Reply with the single word OK.', 'Say OK.', { maxTokens: 10 });
    steps.push({ step: 'Reading a sentence', ok: !!text, detail: text ? `The model answered (${String(text).trim().slice(0, 40)}).` : `No answer: ${this.ai.lastFailure(council) || 'the AI service did not respond'}.` });
    const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const seen = await this.ai.complete(council, 'Reply with one word: the main colour of the image.', 'What colour is this image?', { maxTokens: 10, images: [{ mediaType: 'image/png', dataBase64: PIXEL }] });
    steps.push({ step: 'Reading a photo', ok: !!seen, detail: seen ? `The photo model (${d.photoModel}) read an image.` : `It could not: ${this.ai.lastFailure(council) || 'the AI service did not respond'}. Set a model that reads images under "Model for reading photos".` });
    /* Build 37: a photo the size the resident app sends. The one-pixel image above
       answers in a second; a real photo is uploaded and read, which is where a
       time limit or a size limit shows. */
    if (seen) {
      const big = testPhotoPng();
      const t0 = Date.now();
      const read = await this.ai.complete(council, 'Reply with one short sentence describing the image.', 'Describe this image in one sentence.', { maxTokens: 60, images: [{ mediaType: 'image/png', dataBase64: big }] });
      const secs = Math.round((Date.now() - t0) / 100) / 10;
      steps.push({ step: 'Reading a full-size photo', ok: !!read, detail: read ? `Read a ${Math.round(big.length * 3 / 4 / 1024)} KB photo in ${secs} seconds.` : `It could not, after ${secs} seconds: ${this.ai.lastFailure(council) || 'the AI service did not respond'}.` });
    }
    await lastStep();
    return { ok: steps.filter((x) => x.step !== 'The last photo a person sent').every((s) => s.ok), steps };
  }

  aiModels(council: string) { return this.ai.listModels(council); }

  async aiConfig(council: string) {
    const c = (await this.tenant.query<any>(council,
      `SELECT enabled, provider, endpoint, model, photo_model AS "photoModel", min_confidence AS "minConfidence", (api_key IS NOT NULL AND api_key<>'') AS "hasKey" FROM property.sr_ai_config WHERE id=1`))[0];
    /* Build 37: what happened to the last photo a person sent. */
    const lastPhoto = await this.ai.lastPhoto(council);
    return c ? { ...c, lastPhoto } : { enabled: false, provider: 'builtin', minConfidence: 0.35, hasKey: false, lastPhoto };
  }
  async saveAiConfig(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      /* The endpoint is where the council's DECRYPTED provider key is sent, as
         `x-api-key` or as a bearer token. It was stored unvalidated and needed
         only `requests.admin`, so it was a one-field way to have the key posted
         to a host of somebody's choosing the next time a resident used the
         natural-language intake. https only: the key is in a header. */
      if (dto.endpoint) await assertConfiguredUrl(String(dto.endpoint), 'AI provider', { requireHttps: true, when: 'saving' });
      const setKey = dto.apiKey != null && dto.apiKey !== '';   // only overwrite when a new key is supplied
      // Sealed before the statement — PostgreSQL has no access to the key, by
      // design. `hasKey` in the read path is still derived from the column being
      // non-empty, so the API shape over HTTP has not moved: the screen is told
      // whether a key is stored, never what it is.
      const keyParam = setKey
        ? await secrets.seal(this.tenant, council, SECRET.aiApiKey(council), String(dto.apiKey))
        : null;
      await c.query(
        `UPDATE property.sr_ai_config
            SET enabled=$1, provider=COALESCE($2,provider), endpoint=$3, model=$4, min_confidence=COALESCE($5,min_confidence),
                photo_model=${setKey ? '$7' : '$6'}
                ${setKey ? ', api_key=$6' : ''}
          WHERE id=1`,
        setKey
          ? [dto.enabled === true, dto.provider || 'builtin', dto.endpoint || null, dto.model || null, dto.minConfidence ?? null, keyParam, dto.photoModel || null]
          : [dto.enabled === true, dto.provider || 'builtin', dto.endpoint || null, dto.model || null, dto.minConfidence ?? null, dto.photoModel || null]);
      // The AI config is cached on the request path; tell every instance to
      // re-read it, so switching provider or key takes effect straight away
      // rather than at the end of some other node's TTL.
      await this.cache.bump(council, CACHE_NS.AI_CONFIG).catch(() => undefined);
      return this.aiConfig(council);
    });
  }

  /** Categorise a free-text/spoken request and match a likely location. */
  async interpret(council: string, dto: any) {
    const text = String(dto?.text || '').trim();
    if (!text) throw new BadRequestException('Say or type a description of the request');
    const textSet = this.stems(text);
    const lower = text.toLowerCase();

    // ---- categorise against the request catalogue (on-device) --------------
    const types = await this.tenant.query<any>(council,
      `SELECT t.id, t.code, t.name, t.synonyms, t.public_description AS "descr", t.icon, t.sla_minutes AS "slaMinutes",
              t.is_possible_hazard AS "isPossibleHazard", c.id AS "categoryId", c.name AS "category",
              ag.name AS "actionGroup"
         FROM property.sr_request_type t
         LEFT JOIN property.sr_category c ON c.id=t.category_id
         LEFT JOIN property.sr_action_group ag ON ag.id=t.action_group_id
        -- SERVICE types only. This drives the AI intake on the service-request
        -- create screen, which lodges a service request — proposing a councillor
        -- type there would produce a request nobody could file. It matters now
        -- that the councillor catalogue covers the same subjects as the service
        -- one ("Abandoned Vehicles" exists in both, deliberately: a resident
        -- reports one, a councillor refers one), so without this the matcher can
        -- score the wrong catalogue's entry highest on identical wording.
        WHERE ${SrService.SELECTABLE} AND t.kind = 'service'
        -- ORDERED, and it is not cosmetic. Two types finish level often (the
        -- ranking below breaks a tie on the total score, and two types matched on
        -- the same one word score the same), and with no ORDER BY the winner was
        -- whichever row PostgreSQL happened to hand back first. That is not a
        -- fixed order: it moves with the plan, with autovacuum, and with how the
        -- rows were last rewritten, so the same sentence could be interpreted two
        -- ways on two installs of the same product, and an officer who ran the
        -- same dictation twice could get two different shortlists. It is also how
        -- "a dog attacked my child" came to be reported as Dead Animal Removal
        -- and reproduced as Dog Barking. The resident engine has been ordered
        -- since that report (see PortalService.aiCreateRequest); this one was
        -- missed. Same sort, so the two engines agree about ties as well as
        -- about meaning.
        ORDER BY t.sort_order, t.name, t.id`);
    // The PLACE words of this council's catalogue — the seed lexicon of
    // public-place nouns plus every word the catalogue itself uses as a compound
    // modifier ("Park bin", "Bus stop", "Car park surface"). See sr-vocab.ts.
    const setting = settingTerms(types.flatMap((t) => [t.name, t.synonyms]));
    // …and the SUBJECT words several types share, which say which area of
    // council business a request belongs to and nothing about what is wrong
    // with it. Same rule, same file: the resident engine was answering "a dog
    // attacked my child" with Dead Animal Removal on the strength of "dog", and
    // this screen ranks the same catalogue with the same arithmetic.
    const shared = sharedSubjectTerms(types.map((t) => [t.name, t.synonyms]));
    /* How RARE each word is across the catalogue. This screen's raw `score` is a
     * flat count of weighted word hits and stays that way — `confidence`, and
     * the low-confidence prompt the officer sees, are derived from it and are
     * not what this change is about. But a flat count cannot rank: it makes the
     * word "car" worth exactly as much as the word "graffiti", so "graffiti in
     * the car park" was a carpark job. Rarity is the honest measure of how much
     * a word tells you, so the PROBLEM total below is weighted by it — a word
     * only one type uses says far more than one half the catalogue shares. */
    const dfc = new Map<string, number>();
    for (const t of types) {
      const seenT = new Set<string>();
      for (const f of [t.synonyms, t.name, t.category, t.descr]) {
        for (const w of String(f || '').toLowerCase().split(/[^a-z0-9]+/)) {
          if (w.length < 2 || SrService.STOP.has(w)) continue;
          const k = stemKey(w);
          if (seenT.has(k)) continue;
          seenT.add(k); dfc.set(k, (dfc.get(k) || 0) + 1);
        }
      }
    }
    const idf = (key: string) => Math.log(1 + Math.max(1, types.length) / (dfc.get(key) || 1));
    const scored = types.map((t) => {
      const seen = new Set<string>(); let score = 0; let problem = 0; const matched: string[] = [];
      // A SYNONYM IS A PHRASE. "Dead dog" is one thing a resident says, not a
      // licence for the word "dog" to argue for a dead-animal collection on its
      // own, which is how "a dog attacked my child" reached that type on the
      // resident side. The officer sees a ranked shortlist rather than a single
      // answer, so the same wrong reading is less costly here, but the two
      // engines have to agree about what the catalogue MEANS or the screen and
      // the app will disagree about the same sentence. See sr-vocab.ts.
      const matchedPhrases = identityPhrases(t.synonyms, SrService.STOP)
        .filter((phrase) => phrase.requires.every((w) => this.hasStem(textSet, w)));
      const vouched = new Set<string>();
      for (const phrase of matchedPhrases) for (const w of phrase.grants) vouched.add(w);
      const add = (field: string, weight: number, isIdentity: boolean, byPhrase = false) => {
        for (const w of String(field || '').toLowerCase().split(/[^a-z0-9]+/)) {
          // Keyed on the stem, so one idea scores once: "Park" the synonym and
          // "Parks & Reserves" the category are the same word said twice, and
          // used to be worth 4 to a sentence that contained "park" once.
          const key = stemKey(w);
          if (w.length < 2 || SrService.STOP.has(w) || seen.has(key)) continue;
          if (!this.hasStem(textSet, w)) continue;
          seen.add(key); score += weight; matched.push(w);
          // Does the word that matched name the PROBLEM, or only the PLACE it is
          // at? Only a type's own name or synonyms count (a description is
          // prose), and a bare fault word never counts — "graffiti on the skate
          // park wall" is a graffiti job that happens to be in a park.
          if (isIdentity && !GENERIC_TERMS.has(w) && !setting.has(key) && !shared.has(key) && (!byPhrase || vouched.has(w))) problem += weight * idf(key);
        }
      };
      add(t.synonyms, 3, true, true); add(t.name, 2, true); add(t.category, 1, false); add(t.descr, 1, false);
      /*
       * A PHRASE THE OFFICER DICTATED IN FULL IS ITSELF THE PROBLEM NAMED, which
       * is the same rule the resident engine applies and for the same reason. The
       * loop above reads a synonym one word at a time, so "Dangerous dog" is
       * emptied ("dangerous" is stripped as a generic fault word and "dog" is
       * demoted as a subject four types share), and the type the phrase exists to
       * identify ends with no problem evidence at all. Inside a phrase the
       * speaker used whole, the generic word is what names the problem: a
       * dangerous dog is not a kind of dog. Counted once, at synonym weight and
       * at the rarity of the phrase's rarest word, and only where every word the
       * phrase grants was demoted and a generic word was taken out of it, so it
       * adds nothing to "Dog attack", which has a problem word of its own, and
       * nothing to "Dumped rubbish", which really is only naming a subject area.
       * See identityPhrases() in sr-vocab.ts.
       */
      for (const phrase of matchedPhrases) {
        if (phrase.requires.length < 2 || !phrase.generic.length) continue;
        if (phrase.grants.some((w) => !shared.has(stemKey(w)) && !setting.has(stemKey(w)))) continue;
        problem += 3 * Math.max(...phrase.requires.map((w) => idf(stemKey(w))));
      }
      const confidence = score > 0 ? Math.round((1 - Math.exp(-score / 4)) * 100) / 100 : 0;
      return { typeId: t.id, code: t.code, name: t.name, category: t.category, categoryId: t.categoryId,
               icon: t.icon, slaMinutes: t.slaMinutes, actionGroup: t.actionGroup, isPossibleHazard: t.isPossibleHazard,
               score, confidence, matched, problem };
    }).filter((x) => x.score > 0)
      // THE PROBLEM OUTRANKS THE PLACE — the same rule the resident engine
      // applies, stated in full in sr-vocab.ts. Rank on the weight of the words
      // naming what is WRONG, and only where that is equal (including where both
      // are nil) on the total score. A place word locates the request but never
      // argues for a KIND of request, so "graffiti in the car park" cannot be a
      // carpark job on the strength of "car" and "park" — while a sentence that
      // names only a place still gets that place's own type, because nothing
      // outranks it.
      // …and a STABLE tiebreak on the type's own code where even the totals are
      // level, so a tie is settled by something written in the catalogue rather
      // than by the order rows came back in. See the ORDER BY on the query above.
      .sort((a, b) => b.problem - a.problem || b.score - a.score
        || String(a.code || '').localeCompare(String(b.code || ''))).slice(0, 5);

    // ---- locate against the street / property register (on-device) ---------
    const locations: any[] = []; const seenLoc = new Set<string>();
    const pushLoc = (l: any) => { const k = l.kind + ':' + l.id; if (!seenLoc.has(k)) { seenLoc.add(k); locations.push(l); } };
    // named places (parks, reserves, ovals…) by property name
    const named = await this.tenant.query<any>(council,
      `SELECT id, property_name AS "name", formatted_address AS "addr" FROM property.property
        WHERE property_name IS NOT NULL AND char_length(property_name)>=4 AND position(lower(property_name) in $1) > 0 LIMIT 5`, [lower]);
    for (const n of named) {
      const isPark = /park|reserve|oval|garden|sportsground|recreation/i.test(n.name);
      pushLoc({ kind: isPark ? 'park' : 'property', id: n.id, label: n.name + (n.addr ? ` — ${n.addr}` : ''), score: 0.9 });
    }
    // streets whose name appears in the text
    const streets = await this.tenant.query<any>(council,
      `SELECT id, full_name AS "label", name FROM property.street
        WHERE is_active AND char_length(name)>=3 AND position(lower(name) in $1) > 0
        ORDER BY char_length(name) DESC LIMIT 5`, [lower]);
    // property at a house number on a matched street (precise)
    const numTok = (lower.match(/\b(\d{1,5})\b/) || [])[1];
    for (const s of streets) {
      if (numTok) {
        const props = await this.tenant.query<any>(council,
          `SELECT id, formatted_address AS "label" FROM property.property
            WHERE street_id=$1 AND (house_number_from=$2 OR house_number_to=$2) LIMIT 3`, [s.id, numTok]);
        for (const p of props) pushLoc({ kind: 'property', id: p.id, label: p.label, score: 0.95 });
      }
      pushLoc({ kind: 'street', id: s.id, label: s.label, score: 0.6 });
    }
    locations.sort((a, b) => b.score - a.score);
    const top = locations.slice(0, 6);

    // ---- priority / hazard hints -------------------------------------------
    const hazardRe = /\b(danger|dangerous|hazard|urgent|emergency|injur|injured|blocking|fire|flood|leak|attack|bite|unsafe|fallen|collaps|exposed|asbestos|live wire|gas)\b/i;
    const isHazard = hazardRe.test(lower) || scored[0]?.isPossibleHazard === true;
    const suggestedPriority = /\b(emergency|urgent|immediately|danger|injur|fire|attack)\b/i.test(lower) ? 'urgent' : (isHazard ? 'high' : 'normal');

    const cfg = await this.aiConfig(council);
    const result: any = {
      transcript: text,
      engine: 'builtin',
      candidates: scored,
      best: scored[0] || null,
      locations: top,
      locationText: top[0]?.label || null,
      suggestedPriority,
      isPossibleHazard: isHazard,
      lowConfidence: !scored.length || (scored[0].confidence < Number(cfg.minConfidence || 0.35)),
    };

    // ---- optional LLM refinement (config-gated, best-effort) ----------------
    if (cfg.enabled && cfg.provider && cfg.provider !== 'builtin' && (cfg as any).hasKey) {
      try {
        const llm = await this.refineWithLlm(council, text, scored);
        if (llm?.typeCode) {
          const match = types.find((t) => t.code === llm.typeCode);
          if (match) {
            result.engine = 'llm';
            result.best = { typeId: match.id, code: match.code, name: match.name, category: match.category, categoryId: match.categoryId,
              icon: match.icon, slaMinutes: match.slaMinutes, actionGroup: match.actionGroup, isPossibleHazard: match.isPossibleHazard,
              confidence: llm.confidence ?? result.best?.confidence ?? 0.6, score: result.best?.score ?? 0, matched: [] };
            // float the LLM pick to the front of the candidate list
            result.candidates = [result.best, ...scored.filter((s) => s.typeId !== match.id)].slice(0, 5);
            if (llm.priority) result.suggestedPriority = llm.priority;
            if (typeof llm.isHazard === 'boolean') result.isPossibleHazard = llm.isHazard;
            result.lowConfidence = (result.best.confidence || 0) < Number(cfg.minConfidence || 0.35);
          }
        }
      } catch { /* fall back to the built-in result */ }
    }
    return result;
  }

  /** Best-effort call to the configured language model. Returns null on any
   *  problem so the caller falls back to the on-device matcher. Never throws. */
  private async refineWithLlm(council: string, text: string, candidates: any[]): Promise<any | null> {
    const list = candidates.map((c) => `${c.code}: ${c.name} (${c.category})`).join('\n');
    const sys = 'You classify Australian local-government service requests. Choose the single best request type CODE from the provided list, or "NONE". Reply ONLY with compact JSON: {"typeCode":"...","confidence":0-1,"priority":"low|normal|high|urgent","isHazard":true|false}.';
    const usr = `Request: "${text}"\n\nAvailable types:\n${list}`;
    const content = await this.llmComplete(council, sys, usr);
    if (!content) return null;
    try {
      const json = JSON.parse(String(content).replace(/```json|```/g, '').trim());
      if (!json?.typeCode || json.typeCode === 'NONE') return null;
      return json;
    } catch { return null; }
  }

  /**
   * A single best-effort chat completion against the council's configured
   * language model.
   *
   * The implementation moved to AiService, which is @Global - see the note at
   * the top of that file for why. This stays because the intake paths in this
   * service and the resident portal call it by this name, and renaming a working
   * call site to prove a point is churn, not a refactor.
   */
  llmComplete(council: string, system: string, user: string, opts: { maxTokens?: number } = {}): Promise<string | null> {
    return this.ai.complete(council, system, user, opts);
  }

  /**
   * A report read from a photo (build 27): what it shows, how urgent it looks
   * and where it was taken. See photo-read.ts. `publicOnly` is the resident's
   * case: only the request types a resident may lodge are offered to the model.
   */
  async photoRead(council: string, dto: any, opts: { publicOnly: boolean }): Promise<PhotoReading> {
    try {
      return await readPhoto({
        ai: this.ai,
        reverseGeocode: (c, lat, lng) => this.reverseGeocode(c, lat, lng),
        types: (c) => this.tenant.query<any>(c,
          `SELECT t.id, t.code, t.name, c.name AS category
             FROM property.sr_request_type t LEFT JOIN property.sr_category c ON c.id=t.category_id
            WHERE t.is_active AND COALESCE(t.kind,'service')='service' ${opts.publicOnly ? 'AND t.is_public' : ''}
            ORDER BY t.name`),
      }, council, { ...dto, staff: !opts.publicOnly });
    } catch (e: any) {
      if (e?.status === 400) throw new BadRequestException(e.message);
      throw e;
    }
  }
}

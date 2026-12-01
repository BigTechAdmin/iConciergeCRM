import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';

/* =============================================================================
 * THE ORGANISATION STRUCTURE: LEVELS, THE WHOLE TREE, HISTORY AND
 * RESTRUCTURES (build 35, Changes for Claude version 5).
 *
 *   Levels   The council names each level of its structure (Executive,
 *            Directorate, Department, Section, Team, Unit, Sub-unit, Group),
 *            eight deep. The internal keys never change, so nothing that reads
 *            org_unit.kind behaves differently; only the words do. Branch is
 *            now called Department unless the council says otherwise.
 *   Tree     Every unit at every level with its positions, filled count and
 *            people, not only the first three levels.
 *   History  Every change to a unit, and every move of a position between
 *            units, is kept with the date it took effect (org_unit_history and
 *            position_unit_history, maintained by the database). The structure
 *            can be seen as it was on any date.
 *   Restructures
 *            A restructure is a list of changes (add, rename, move, change level,
 *            retire a unit, move a position) with the date it takes effect. It
 *            is drafted, checked against a preview of the result, scheduled,
 *            and applied on its date in one transaction, so the history says the
 *            new shape began on the day the council chose. It can be applied by
 *            hand on or after its date, and a draft or scheduled one cancelled.
 * ===========================================================================*/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const LEVEL_KINDS = ['executive', 'directorate', 'branch', 'section', 'team', 'unit', 'subunit', 'group'];
const ACTIONS = ['add', 'rename', 'move', 'relevel', 'retire', 'move_position'];
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

type Node = { id: string; name: string; kind: string; levelName: string; parentId: string | null; costCentre: string | null; managerName: string | null;
  positions: any[]; positionCount: number; filled: number; vacant: number; headcount: number; children: Node[] };

@Injectable()
export class OrgRestructureService implements OnApplicationBootstrap {
  private readonly log = new Logger('Restructure');
  constructor(private readonly tenant: TenantService, private readonly maintenance: MaintenanceService) {}

  onApplicationBootstrap() {
    /* A scheduled restructure is applied on its date by the maintenance tick. */
    this.maintenance.onCouncilTick('org.restructures', async (council) => {
      const due = await this.tenant.query<any>(council,
        `SELECT id FROM property.org_restructure WHERE status='scheduled' AND effective_date <= current_date ORDER BY effective_date LIMIT 5`).catch(() => [] as any[]);
      for (const d of due) await this.apply(council, null, d.id, { system: true }).catch((e) => this.log.warn(`${council}: restructure ${d.id}: ${e?.message || e}`));
    });
  }

  // ===========================================================================
  //  LEVELS
  // ===========================================================================
  /** Build 58 (Changes v18): each structure has its own level names. With no
   *  structure named, the operational structure's. */
  async levels(council: string, structureId?: string | null) {
    const sid = await this.structureId(council, structureId).catch(() => null);
    if (sid) {
      /* The operational structure's names are the council's own (org_level). */
      const rows = await this.tenant.query<any>(council,
        `SELECT l.kind, l.level_no AS "level", CASE WHEN s.is_operational THEN l.name ELSE COALESCE(sl.name, l.name) END AS name
           FROM property.org_level l JOIN property.org_structure s ON s.id=$1
           LEFT JOIN property.org_structure_level sl ON sl.structure_id=$1 AND sl.kind=l.kind ORDER BY l.level_no`, [sid]).catch(() => null);
      if (rows && rows.length) return rows;
    }
    return this.tenant.query<any>(council, `SELECT kind, level_no AS "level", name FROM property.org_level ORDER BY level_no`);
  }

  async saveLevels(council: string, user: string | null, b: any) {
    const rows: Array<{ kind: string; name: string }> = Array.isArray(b?.levels) ? b.levels : [];
    if (!rows.length) throw new BadRequestException('Name at least one level.');
    for (const r of rows) {
      if (!LEVEL_KINDS.includes(r?.kind)) throw new BadRequestException('That is not one of the levels.');
      const name = String(r?.name || '').trim();
      if (!name || name.length > 40) throw new BadRequestException('Each level needs a name of up to 40 characters.');
    }
    const sid = await this.structureId(council, b?.structureId);
    const [st] = sid ? await this.tenant.query<any>(council, `SELECT id, name, is_operational FROM property.org_structure WHERE id=$1`, [sid]) : [];
    if (b?.structureId && !st) throw new BadRequestException('There is no such structure.');
    /* The names asked for, laid over the structure's current names, must be unique within the structure. */
    const current = await this.levels(council, sid);
    const merged = current.map((l: any) => ({ ...l, name: String(rows.find((r) => r.kind === l.kind)?.name ?? l.name).trim() }));
    const names = merged.map((r: any) => r.name.toLowerCase());
    if (new Set(names).size !== names.length) throw new BadRequestException(`Two levels${st ? ` of ${st.name}` : ''} have the same name. Give each its own.`);
    await this.tenant.withUser(council, user, async (c) => {
      for (const r of merged) {
        if (sid && st && !st.is_operational) await c.query(
          `INSERT INTO property.org_structure_level (structure_id, kind, level_no, name, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,now())
           ON CONFLICT (structure_id, kind) DO UPDATE SET name=EXCLUDED.name, updated_by=EXCLUDED.updated_by, updated_at=now()`, [sid, r.kind, r.level, r.name, user]);
        /* The operational structure's names are the council's names, which Service
           Requests and older screens read. */
        if (!st || st.is_operational) await c.query(`UPDATE property.org_level SET name=$2, updated_by=$3, updated_at=now() WHERE kind=$1`, [r.kind, r.name, user]);
      }
    });
    return this.levels(council, sid);
  }

  private async levelNames(council: string, structureId?: string | null): Promise<Map<string, string>> {
    const rows = await this.levels(council, structureId).catch(() => [] as any[]);
    const m = new Map<string, string>(rows.map((r: any) => [r.kind, r.name]));
    for (const k of LEVEL_KINDS) if (!m.has(k)) m.set(k, k[0].toUpperCase() + k.slice(1));
    return m;
  }

  // ===========================================================================
  //  THE WHOLE TREE (now, as it was, or as it will be)
  // ===========================================================================
  /** Units and positions built into nodes, each with its deep counts. */
  private build(units: any[], positions: any[], names: Map<string, string>): Node[] {
    const byParent = new Map<string, any[]>();
    for (const u of units) { const k = u.parentId || 'ROOT'; if (!byParent.has(k)) byParent.set(k, []); byParent.get(k)!.push(u); }
    const known = new Set(units.map((u) => u.id));
    const posBy = new Map<string, any[]>();
    for (const p of positions) { if (!posBy.has(p.orgUnitId)) posBy.set(p.orgUnitId, []); posBy.get(p.orgUnitId)!.push(p); }
    const manager = (pid: string | null) => (pid ? positions.find((p) => p.id === pid)?.incumbentName || null : null);
    const node = (u: any, seen: Set<string>): Node => {
      seen.add(u.id);
      const children = (byParent.get(u.id) || []).filter((c) => !seen.has(c.id)).map((c) => node(c, seen));
      const own = posBy.get(u.id) || [];
      const positionCount = own.length + children.reduce((t, c) => t + c.positionCount, 0);
      const filled = own.filter((p) => !p.vacant).length + children.reduce((t, c) => t + c.filled, 0);
      return { id: u.id, name: u.name, kind: u.kind, levelName: names.get(u.kind) || u.kind, parentId: u.parentId || null, costCentre: u.costCentre || null,
        managerName: manager(u.managerPositionId), positions: own, positionCount, filled, vacant: positionCount - filled, headcount: filled, children };
    };
    const roots = units.filter((u) => !u.parentId || !known.has(u.parentId));
    const seen = new Set<string>();
    return roots.map((r) => node(r, seen));
  }

  private async currentPositions(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT p.id, p.position_number AS "positionNumber", p.title, p.org_unit_id AS "orgUnitId", p.grade, p.step, p.purchase_limit AS "purchaseLimit",
              p.is_manager AS "isManager", e.id AS "incumbentId", NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "incumbentName"
         FROM property.position p LEFT JOIN property.employee e ON e.position_id = p.id AND e.status <> 'terminated'
        WHERE p.is_active ORDER BY p.is_manager DESC, p.position_number`);
    for (const r of rows) r.vacant = !r.incumbentId;
    return rows;
  }

  private async structureId(council: string, structureId?: string | null) {
    if (structureId && UUID.test(structureId)) return structureId;
    return (await this.tenant.query<any>(council, `SELECT id FROM property.org_structure WHERE is_operational LIMIT 1`))[0]?.id || null;
  }

  /** The whole tree of a structure today. */
  async nodes(council: string, structureId?: string | null) {
    const sid = await this.structureId(council, structureId);
    const names = await this.levelNames(council, sid);
    const units = await this.tenant.query<any>(council,
      `SELECT id, name, kind, parent_id AS "parentId", cost_centre AS "costCentre", manager_position_id AS "managerPositionId"
         FROM property.org_unit WHERE is_active AND ($1::uuid IS NULL OR structure_id = $1) ORDER BY sort_order, name`, [sid]);
    const positions = await this.currentPositions(council);
    return { asAt: ymd(new Date()), structureId: sid, levels: await this.levels(council, sid), nodes: this.build(units, positions, names) };
  }

  /** The tree as it was at the end of a date: units and where positions sat. Filled counts are today's. */
  async asAt(council: string, date: string, structureId?: string | null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw new BadRequestException('Give the date as YYYY-MM-DD.');
    const sid = await this.structureId(council, structureId);
    const names = await this.levelNames(council, sid);
    const end = `${date} 23:59:59.999`;
    const units = await this.tenant.query<any>(council,
      `SELECT DISTINCT ON (h.unit_id) h.unit_id AS id, h.name, h.kind, h.parent_id AS "parentId", h.cost_centre AS "costCentre", NULL::uuid AS "managerPositionId", h.is_active
         FROM property.org_unit_history h
        WHERE h.valid_from <= $1::timestamptz AND (h.valid_to IS NULL OR h.valid_to > $1::timestamptz) AND ($2::uuid IS NULL OR h.structure_id = $2)
        ORDER BY h.unit_id, h.valid_from DESC`, [end, sid]);
    const live = units.filter((u) => u.is_active);
    const placed = await this.tenant.query<any>(council,
      `SELECT DISTINCT ON (h.position_id) h.position_id AS id, h.org_unit_id AS "orgUnitId", h.title, h.is_active
         FROM property.position_unit_history h
        WHERE h.valid_from <= $1::timestamptz AND (h.valid_to IS NULL OR h.valid_to > $1::timestamptz)
        ORDER BY h.position_id, h.valid_from DESC`, [end]);
    const now = new Map((await this.currentPositions(council)).map((p) => [p.id, p]));
    const positions = placed.filter((p) => p.is_active).map((p) => {
      const cur = now.get(p.id);
      return { id: p.id, title: p.title, orgUnitId: p.orgUnitId, positionNumber: cur?.positionNumber || null, incumbentName: cur?.incumbentName || null, vacant: !cur?.incumbentId };
    });
    return { asAt: date, structureId: sid, levels: await this.levels(council, sid), nodes: this.build(live, positions, names),
      note: 'Units and where each position sat are as they were on that date. Who fills each position is shown as it is today.' };
  }

  /** A unit's history: every shape it has had, with dates. */
  async unitHistory(council: string, unitId: string) {
    if (!UUID.test(unitId)) throw new BadRequestException('That is not a unit.');
    const names = await this.levelNames(council, (await this.tenant.query<any>(council, `SELECT structure_id FROM property.org_unit WHERE id::text=$1`, [unitId]).catch(() => [] as any[]))[0]?.structure_id || null);
    const rows = await this.tenant.query<any>(council,
      `SELECT h.name, h.kind, h.cost_centre AS "costCentre", h.is_active AS "isActive", h.valid_from AS "validFrom", h.valid_to AS "validTo",
              pu.name AS "parentName", r.name AS "restructure", u.display_name AS "changedBy"
         FROM property.org_unit_history h
         LEFT JOIN property.org_unit pu ON pu.id = h.parent_id
         LEFT JOIN property.org_restructure r ON r.id = h.restructure_id
         LEFT JOIN platform.app_user u ON u.id = h.changed_by
        WHERE h.unit_id = $1 ORDER BY h.valid_from`, [unitId]);
    return rows.map((r) => ({ ...r, levelName: names.get(r.kind) || r.kind }));
  }

  /** Drag and drop: move a unit under another one (or to the top). */
  async move(council: string, user: string | null, unitId: string, b: any) {
    if (!UUID.test(unitId)) throw new BadRequestException('That is not a unit.');
    const parentId = b?.parentId && UUID.test(b.parentId) ? b.parentId : null;
    return this.tenant.withUser(council, user, async (c) => {
      const u = (await c.query(`SELECT id, structure_id FROM property.org_unit WHERE id=$1`, [unitId])).rows[0];
      if (!u) throw new NotFoundException('That unit could not be found.');
      if (parentId) {
        if (parentId === unitId) throw new BadRequestException('A unit cannot sit under itself.');
        const p = (await c.query(`SELECT structure_id FROM property.org_unit WHERE id=$1`, [parentId])).rows[0];
        if (!p) throw new NotFoundException('The unit it was dropped on could not be found.');
        if (p.structure_id !== u.structure_id) throw new BadRequestException('A unit can only be moved within its own structure.');
        const loop = await c.query(`SELECT 1 FROM property.org_unit_descendants($1) d WHERE d.id=$2`, [unitId, parentId]);
        if (loop.rowCount) throw new BadRequestException('A unit cannot be moved underneath one of its own sub-units.');
      }
      await c.query(`UPDATE property.org_unit SET parent_id=$2, updated_at=now() WHERE id=$1`, [unitId, parentId]);
      return { id: unitId, parentId };
    });
  }

  // ===========================================================================
  //  RESTRUCTURES
  // ===========================================================================
  async list(council: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.name, r.effective_date AS "effectiveDate", r.status, r.notes, s.name AS "structure", r.structure_id AS "structureId",
              (SELECT count(*)::int FROM property.org_restructure_change x WHERE x.restructure_id=r.id) AS changes,
              cu.display_name AS "createdBy", r.created_at AS "createdAt", au.display_name AS "appliedBy", r.applied_at AS "appliedAt", r.apply_error AS "applyError"
         FROM property.org_restructure r LEFT JOIN property.org_structure s ON s.id=r.structure_id
         LEFT JOIN platform.app_user cu ON cu.id=r.created_by LEFT JOIN platform.app_user au ON au.id=r.applied_by
        ORDER BY (r.status IN ('draft','scheduled')) DESC, r.effective_date DESC, r.created_at DESC`);
  }

  async get(council: string, id: string) {
    if (!UUID.test(id)) throw new BadRequestException('That is not a restructure.');
    const [r] = await this.tenant.query<any>(council,
      `SELECT r.id, r.name, r.effective_date AS "effectiveDate", r.status, r.notes, r.structure_id AS "structureId", r.apply_error AS "applyError", r.applied_at AS "appliedAt"
         FROM property.org_restructure r WHERE r.id=$1`, [id]);
    if (!r) throw new NotFoundException('That restructure could not be found.');
    const names = await this.levelNames(council);
    const changes = await this.tenant.query<any>(council,
      `SELECT x.id, x.seq, x.action, x.unit_id AS "unitId", u.name AS "unitName", x.temp_key AS "tempKey", x.parent_unit_id AS "parentUnitId",
              pu.name AS "parentName", x.parent_temp_key AS "parentTempKey", x.name, x.kind, x.cost_centre AS "costCentre",
              x.position_id AS "positionId", p.title AS "positionTitle", x.note
         FROM property.org_restructure_change x
         LEFT JOIN property.org_unit u ON u.id=x.unit_id LEFT JOIN property.org_unit pu ON pu.id=x.parent_unit_id
         LEFT JOIN property.position p ON p.id=x.position_id
        WHERE x.restructure_id=$1 ORDER BY x.seq, x.created_at`, [id]);
    return { ...r, changes: changes.map((c) => ({ ...c, levelName: c.kind ? names.get(c.kind) || c.kind : null, summary: this.describe(c, changes, names) })) };
  }

  private describe(c: any, all: any[], names: Map<string, string>) {
    const tempName = (k: string | null) => (k ? all.find((x) => x.action === 'add' && x.tempKey === k)?.name || 'a new unit' : null);
    const under = c.parentName || tempName(c.parentTempKey) || 'the top of the structure';
    switch (c.action) {
      case 'add': return `Add ${c.name} (${names.get(c.kind) || c.kind}) under ${under}`;
      case 'rename': return `Rename ${c.unitName} to ${c.name}`;
      case 'move': return `Move ${c.unitName} under ${under}`;
      case 'relevel': return `Make ${c.unitName} a ${names.get(c.kind) || c.kind}`;
      case 'retire': return `Retire ${c.unitName}`;
      case 'move_position': return `Move the position ${c.positionTitle} to ${under}`;
      default: return c.action;
    }
  }

  async save(council: string, user: string | null, b: any) {
    const name = String(b?.name || '').trim().slice(0, 120);
    if (!name) throw new BadRequestException('Name the restructure, for example "Customer and community restructure 2027".');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b?.effectiveDate || ''))) throw new BadRequestException('Choose the date the new structure takes effect.');
    const sid = await this.structureId(council, b?.structureId);
    return this.tenant.withUser(council, user, async (c) => {
      if (b?.id) {
        const cur = (await c.query(`SELECT status FROM property.org_restructure WHERE id=$1`, [b.id])).rows[0];
        if (!cur) throw new NotFoundException('That restructure could not be found.');
        if (cur.status !== 'draft') throw new BadRequestException('Only a draft can be changed. Put a scheduled restructure back to draft first.');
        await c.query(`UPDATE property.org_restructure SET name=$2, effective_date=$3, notes=$4 WHERE id=$1`, [b.id, name, b.effectiveDate, b?.notes || null]);
        return { id: b.id };
      }
      const r = await c.query(`INSERT INTO property.org_restructure (name, structure_id, effective_date, notes, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [name, sid, b.effectiveDate, b?.notes || null, user]);
      return { id: r.rows[0].id };
    });
  }

  async addChange(council: string, user: string | null, id: string, b: any) {
    const r = await this.get(council, id);
    if (r.status !== 'draft') throw new BadRequestException('Changes are added to a draft. Put the restructure back to draft first.');
    const action = String(b?.action || '');
    if (!ACTIONS.includes(action)) throw new BadRequestException('Choose what changes: add, rename, move, change the level, retire a unit, or move a position.');
    const unitId = b?.unitId && UUID.test(b.unitId) ? b.unitId : null;
    const parentUnitId = b?.parentUnitId && UUID.test(b.parentUnitId) ? b.parentUnitId : null;
    const parentTempKey = b?.parentTempKey ? String(b.parentTempKey).slice(0, 40) : null;
    const name = String(b?.name || '').trim().slice(0, 120) || null;
    const kind = b?.kind && LEVEL_KINDS.includes(b.kind) ? b.kind : null;
    const positionId = b?.positionId && UUID.test(b.positionId) ? b.positionId : null;
    if (action === 'add' && (!name || !kind)) throw new BadRequestException('A new unit needs a name and a level.');
    if (['rename', 'move', 'relevel', 'retire'].includes(action) && !unitId) throw new BadRequestException('Choose the unit that changes.');
    if (action === 'rename' && !name) throw new BadRequestException('Enter the new name.');
    if (action === 'relevel' && !kind) throw new BadRequestException('Choose the new level.');
    if (action === 'move_position' && !positionId) throw new BadRequestException('Choose the position that moves.');
    if (action === 'move_position' && !parentUnitId && !parentTempKey) throw new BadRequestException('Choose the unit the position moves to.');
    if (parentTempKey && !r.changes.some((x: any) => x.action === 'add' && x.tempKey === parentTempKey)) throw new BadRequestException('That new unit is not part of this restructure.');
    const tempKey = action === 'add' ? `N${r.changes.filter((x: any) => x.action === 'add').length + 1}` : null;
    const seq = (r.changes.reduce((m: number, x: any) => Math.max(m, x.seq), 0) || 0) + 10;
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.org_restructure_change (restructure_id, seq, action, unit_id, temp_key, parent_unit_id, parent_temp_key, name, kind, cost_centre, position_id, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [id, seq, action, unitId, tempKey, parentUnitId, parentTempKey, name, kind, b?.costCentre || null, positionId, b?.note || null, user]));
    return this.get(council, id);
  }

  async removeChange(council: string, user: string | null, id: string, changeId: string) {
    const r = await this.get(council, id);
    if (r.status !== 'draft') throw new BadRequestException('Changes are taken out of a draft only.');
    if (!UUID.test(changeId)) throw new BadRequestException('That is not a change.');
    const ch = r.changes.find((x: any) => x.id === changeId);
    if (ch?.tempKey && r.changes.some((x: any) => x.parentTempKey === ch.tempKey)) throw new BadRequestException('Other changes use this new unit. Take those out first.');
    await this.tenant.withUser(council, user, (c) => c.query(`DELETE FROM property.org_restructure_change WHERE id=$1 AND restructure_id=$2`, [changeId, id]));
    return this.get(council, id);
  }

  /** What the structure will look like once the changes are made, without making them. */
  async preview(council: string, id: string) {
    const r = await this.get(council, id);
    const names = await this.levelNames(council);
    const units = await this.tenant.query<any>(council,
      `SELECT id, name, kind, parent_id AS "parentId", cost_centre AS "costCentre", manager_position_id AS "managerPositionId"
         FROM property.org_unit WHERE is_active AND ($1::uuid IS NULL OR structure_id = $1) ORDER BY sort_order, name`, [r.structureId]);
    const positions = await this.currentPositions(council);
    const problems: string[] = [];
    const byId = new Map(units.map((u) => [u.id, u]));
    const temp = new Map<string, any>();
    const moved = new Set<string>();
    const parentOf = (c: any) => (c.parentUnitId ? c.parentUnitId : c.parentTempKey ? temp.get(c.parentTempKey)?.id || null : null);
    for (const c of r.changes) {
      const u = c.unitId ? byId.get(c.unitId) : null;
      if (['rename', 'move', 'relevel', 'retire'].includes(c.action) && !u) { problems.push(`${c.summary}: that unit is no longer in the structure.`); continue; }
      if (c.action === 'add') { const n = { id: `new:${c.tempKey}`, name: c.name, kind: c.kind, parentId: parentOf(c), costCentre: c.costCentre, isNew: true }; temp.set(c.tempKey, n); units.push(n); byId.set(n.id, n); }
      if (c.action === 'rename') u.name = c.name;
      if (c.action === 'relevel') u.kind = c.kind;
      if (c.action === 'move') { u.parentId = parentOf(c); moved.add(u.id); }
      if (c.action === 'retire') u.retired = true;
      if (c.action === 'move_position') { const p = positions.find((x) => x.id === c.positionId); if (p) p.orgUnitId = parentOf(c); else problems.push(`${c.summary}: that position is no longer active.`); }
    }
    for (const u of units.filter((x) => x.retired)) {
      const kids = units.filter((x) => x.parentId === u.id && !x.retired);
      const ps = positions.filter((p) => p.orgUnitId === u.id);
      if (kids.length || ps.length) problems.push(`${u.name} is retired but still has ${kids.length ? `${kids.length} sub-unit(s)` : ''}${kids.length && ps.length ? ' and ' : ''}${ps.length ? `${ps.length} position(s)` : ''}. Move them in this restructure first.`);
    }
    const live = units.filter((u) => !u.retired);
    /* A unit moved under one of its own sub-units would vanish from the tree; name it instead. */
    for (const u of live.filter((x) => moved.has(x.id))) {
      const seen = new Set<string>(); let p = u.parentId;
      while (p) {
        if (p === u.id) { problems.push(`${u.name} would end up under one of its own sub-units. Move it somewhere else.`); break; }
        if (seen.has(p)) break; seen.add(p); p = byId.get(p)?.parentId || null;
      }
    }
    return { id, effectiveDate: r.effectiveDate, problems, nodes: this.build(live, positions, names) };
  }

  async schedule(council: string, user: string | null, id: string) {
    const p = await this.preview(council, id);
    const r = await this.get(council, id);
    if (r.status !== 'draft') throw new BadRequestException('Only a draft can be scheduled.');
    if (!r.changes.length) throw new BadRequestException('Add the changes before scheduling the restructure.');
    if (p.problems.length) throw new BadRequestException(`Sort these out first: ${p.problems.join(' ')}`);
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.org_restructure SET status='scheduled', scheduled_by=$2, scheduled_at=now(), apply_error=NULL WHERE id=$1`, [id, user]));
    const today = ymd(new Date());
    return { id, status: 'scheduled', message: String(r.effectiveDate).slice(0, 10) <= today
      ? 'Scheduled. Its date has arrived, so it will be applied at the next maintenance run, or press Apply now.'
      : `Scheduled. It will be applied on ${String(r.effectiveDate).slice(0, 10)}.` };
  }

  async unschedule(council: string, user: string | null, id: string) {
    const r = await this.get(council, id);
    if (r.status !== 'scheduled') throw new BadRequestException('Only a scheduled restructure can be put back to draft.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.org_restructure SET status='draft' WHERE id=$1`, [id]));
    return { id, status: 'draft' };
  }

  async cancel(council: string, user: string | null, id: string) {
    const r = await this.get(council, id);
    if (!['draft', 'scheduled'].includes(r.status)) throw new BadRequestException('An applied restructure stays in the history. Plan another to change the structure again.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.org_restructure SET status='cancelled' WHERE id=$1`, [id]));
    return { id, status: 'cancelled' };
  }

  /** Make every change at once, dated to the restructure's effective date. */
  async apply(council: string, user: string | null, id: string, opts: { system?: boolean } = {}) {
    const r = await this.get(council, id);
    if (r.status !== 'scheduled') throw new BadRequestException('Schedule the restructure before applying it.');
    const date = String(r.effectiveDate instanceof Date ? ymd(r.effectiveDate) : r.effectiveDate).slice(0, 10);
    if (date > ymd(new Date())) throw new BadRequestException(`This restructure takes effect on ${date}. It is applied on that date.`);
    const p = await this.preview(council, id);
    if (p.problems.length) {
      await this.tenant.query(council, `UPDATE property.org_restructure SET apply_error=$2 WHERE id=$1`, [id, p.problems.join(' ')]);
      throw new BadRequestException(`It could not be applied: ${p.problems.join(' ')}`);
    }
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`SELECT set_config('app.org_effective', $1, true), set_config('app.org_restructure', $2, true)`, [date, id]);
      const created = new Map<string, string>();
      const parentOf = (x: any) => (x.parentUnitId ? x.parentUnitId : x.parentTempKey ? created.get(x.parentTempKey) || null : null);
      for (const x of r.changes) {
        if (x.action === 'add') {
          const code = (await c.query(`SELECT meta.next_ref('seq_org_unit','U-',6) AS ref`)).rows[0].ref;
          const nid = (await c.query(`INSERT INTO property.org_unit (code, name, kind, parent_id, cost_centre, created_by, structure_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
            [code, x.name, x.kind, parentOf(x), x.costCentre || null, user, r.structureId])).rows[0].id;
          created.set(x.tempKey, nid);
        } else if (x.action === 'rename') await c.query(`UPDATE property.org_unit SET name=$2, updated_at=now() WHERE id=$1`, [x.unitId, x.name]);
        else if (x.action === 'relevel') await c.query(`UPDATE property.org_unit SET kind=$2, updated_at=now() WHERE id=$1`, [x.unitId, x.kind]);
        else if (x.action === 'move') await c.query(`UPDATE property.org_unit SET parent_id=$2, updated_at=now() WHERE id=$1`, [x.unitId, parentOf(x)]);
        else if (x.action === 'retire') await c.query(`UPDATE property.org_unit SET is_active=false, updated_at=now() WHERE id=$1`, [x.unitId]);
        else if (x.action === 'move_position') await c.query(`UPDATE property.position SET org_unit_id=$2 WHERE id=$1`, [x.positionId, parentOf(x)]);
      }
      await c.query(`UPDATE property.org_restructure SET status='applied', applied_by=$2, applied_at=now(), apply_error=NULL WHERE id=$1`, [id, user]);
    });
    if (opts.system) this.log.log(`${council}: restructure ${r.name} applied on its date.`);
    return { id, status: 'applied' };
  }
}

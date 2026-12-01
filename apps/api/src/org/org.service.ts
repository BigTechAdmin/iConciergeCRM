import { Injectable, BadRequestException, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PoolClient } from 'pg';
import { ApprovalsService } from './approvals.service';
import { ApprovalAuthorityService } from './approval-authority.service';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService, BlobDelivery } from '../storage/attachment-storage.service';
import { RecordMetadataService } from '../records/record-metadata.service';
import { randomUUID } from 'node:crypto';
import { ordinaryAttachmentType } from '../common/upload-types';

/**
 * OrganisationService — the org hierarchy (units → positions → incumbents),
 * position detail with delegations, and the document store shared by the
 * People & Payroll modules. A position with no active incumbent is a vacancy.
 */
@Injectable()
export class OrgService implements OnModuleInit {
  constructor(private readonly tenant: TenantService, private readonly storage: AttachmentStorageService,
              private readonly records: RecordMetadataService,
              private readonly approvals: ApprovalsService,
              private readonly authority: ApprovalAuthorityService) {}

  /* Changes held for approval (migration 0329): how this module applies the
     two it holds, when their request is approved. */
  onModuleInit() {
    this.approvals.registerApplier('payroll_change', (c, h) => this.applyPayChange(c, h.record_id, h.after || {}));
    this.approvals.registerApplier('position_change', (c, h) => this.writePositionUpdate(c, { ...(h.after || {}), id: h.record_id }));
  }

  /** The payroll master data an approved change sets, by the same rules as a save. */
  private async applyPayChange(c: PoolClient, id: string, after: any) {
    const cur = (await c.query(`SELECT pay_basis AS b, annual_salary AS s FROM property.employee WHERE id=$1`, [id])).rows[0];
    if (!cur) throw new BadRequestException('The employee this change was for no longer exists, so it cannot be applied. Decline it.');
    const has = (k: string) => Object.prototype.hasOwnProperty.call(after, k);
    const effBasis = has('payBasis') ? after.payBasis : cur.b;
    const effSalary = has('annualSalary') ? after.annualSalary : cur.s;
    if (effBasis === 'salary' && !(Number(effSalary) > 0)) {
      throw new BadRequestException('Applied now, this change would leave a salaried employee with no salary, so they would not be paid. Decline it and make the change again with the salary.');
    }
    await c.query(
      `UPDATE property.employee SET
         super_fund           = CASE WHEN $2::boolean  THEN $3::text     ELSE super_fund END,
         pay_basis            = CASE WHEN $4::boolean  THEN $5::text     ELSE pay_basis END,
         annual_salary        = CASE WHEN $6::boolean  THEN $7::numeric  ELSE annual_salary END,
         bank_bsb             = CASE WHEN $8::boolean  THEN $9::text     ELSE bank_bsb END,
         bank_account_number  = CASE WHEN $10::boolean THEN $11::text    ELSE bank_account_number END,
         bank_account_name    = CASE WHEN $12::boolean THEN $13::text    ELSE bank_account_name END
       WHERE id=$1`,
      [id, has('superFund'), after.superFund ?? null, has('payBasis'), after.payBasis ?? null,
       has('annualSalary'), after.annualSalary ?? null, has('bankBsb'), after.bankBsb ?? null,
       has('bankAccountNumber'), after.bankAccountNumber ?? null, has('bankAccountName'), after.bankAccountName ?? null]);
  }

  /** Field labels for a held position change, so the approver reads words. */
  private static readonly POSITION_FIELDS: Array<[string, string, string]> = [
    ['title', 'title', 'Title'], ['grade', 'grade', 'Grade'], ['step', 'step', 'Step'], ['costCentre', 'cost_centre', 'Cost centre'],
    ['orgUnitId', 'org_unit_id', 'Organisation unit'], ['reportsToId', 'reports_to_id', 'Reports to'],
    ['purchaseLimit', 'purchase_limit', 'Financial delegation'], ['approvesLeave', 'approves_leave', 'Approves leave'],
    ['approvesTimesheets', 'approves_timesheets', 'Approves timesheets'], ['employmentType', 'employment_type', 'Employment type'],
    ['fte', 'fte', 'FTE'], ['isFunded', 'is_funded', 'Funded'], ['fundedFte', 'funded_fte', 'Funded FTE'],
    ['fundedFrom', 'funded_from', 'Funded from'], ['fundedTo', 'funded_to', 'Funded to'],
  ];

  private async writePositionUpdate(c: PoolClient, dto: any) {
    const fte = dto.fte === '' || dto.fte == null ? null : Number(dto.fte);
    const fundedFte = dto.fundedFte === '' || dto.fundedFte == null ? null : Number(dto.fundedFte);
    const r = await c.query(
      `UPDATE property.position SET title=$2, grade=$3, step=$4, cost_centre=$5,
         org_unit_id=$6, reports_to_id=$7, purchase_limit=$8, approves_leave=$9, approves_timesheets=$10,
         employment_type=COALESCE($11, employment_type),
         fte=COALESCE($12::numeric, fte),
         is_funded=COALESCE($13::boolean, is_funded),
         funded_fte=CASE WHEN $14 THEN $15::numeric ELSE funded_fte END,
         funded_from=CASE WHEN $16 THEN $17::date ELSE funded_from END,
         funded_to=CASE WHEN $18 THEN $19::date ELSE funded_to END,
         updated_at=now()
       WHERE id=$1`,
      [dto.id, dto.title, dto.grade || null, dto.step ?? null, dto.costCentre || null,
       dto.orgUnitId || null, dto.reportsToId || null, Number(dto.purchaseLimit || 0),
       dto.approvesLeave === true, dto.approvesTimesheets === true, dto.employmentType || null,
       fte, typeof dto.isFunded === 'boolean' ? dto.isFunded : null,
       'fundedFte' in dto, fundedFte,
       'fundedFrom' in dto, dto.fundedFrom || null,
       'fundedTo' in dto, dto.fundedTo || null]);
    if (!r.rowCount) throw new BadRequestException('The position this change was for no longer exists, so it cannot be applied. Decline it.');
  }

  // ---- org chart -----------------------------------------------------------
  async tree(council: string) {
    const units = await this.tenant.query<any>(council,
      `SELECT id, code, name, kind, parent_id AS "parentId", manager_position_id AS "managerPositionId",
              cost_centre AS "costCentre", sort_order AS "sortOrder"
         FROM property.org_unit WHERE is_active ORDER BY sort_order, name`);
    const positions = await this.tenant.query<any>(council,
      `SELECT p.id, p.position_number AS "positionNumber", p.title, p.org_unit_id AS "orgUnitId",
              p.grade, p.step, p.cost_centre AS "costCentre", p.purchase_limit AS "purchaseLimit",
              p.fte, p.is_funded AS "isFunded",
              property.position_funded_fte(p.id) AS "fundedFte",
              e.id AS "incumbentId", NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "incumbentName",
              e.status AS "incumbentStatus"
         FROM property.position p
         LEFT JOIN property.employee e ON e.position_id = p.id AND e.status <> 'terminated'
        WHERE p.is_active ORDER BY p.is_manager DESC, p.position_number`);

    for (const p of positions) p.vacant = !p.incumbentId;
    const posByUnit = new Map<string, any[]>();
    for (const p of positions) {
      if (!posByUnit.has(p.orgUnitId)) posByUnit.set(p.orgUnitId, []);
      posByUnit.get(p.orgUnitId)!.push(p);
    }
    const childrenOf = new Map<string, any[]>();
    for (const u of units) {
      if (!u.parentId) continue;
      if (!childrenOf.has(u.parentId)) childrenOf.set(u.parentId, []);
      childrenOf.get(u.parentId)!.push(u);
    }
    const managerName = (positionId: string | null) => {
      if (!positionId) return null;
      const p = positions.find((x) => x.id === positionId);
      return p?.incumbentName || null;
    };
    const unitPositions = (unitId: string) => posByUnit.get(unitId) || [];

    const exec = units.find((u) => u.kind === 'executive');
    const gmPos = exec ? unitPositions(exec.id).find((p) => p.isManager) || unitPositions(exec.id)[0] : null;

    /* EVERY POSITION BENEATH A UNIT, TO ANY DEPTH.
     *
     * This recursed exactly ONE level: a directorate's branches, and nothing
     * under them. `org_unit.kind` allows executive, directorate, branch,
     * section and team, and saveUnit supports any depth — so on any council
     * with sections or teams, a position in one was counted in
     * `totalPositions` (a flat query) and in NO directorate's figures. The
     * header said 460 positions and the directorates beneath it added up to
     * 390, on the same screen, and nothing explained the seventy.
     *
     * It walks the tree now, and the two numbers reconcile by construction
     * because they are built from the same walk. */
    const deepPositions = (unitId: string): any[] => {
      const out = [...unitPositions(unitId)];
      for (const child of childrenOf.get(unitId) || []) out.push(...deepPositions(child.id));
      return out;
    };

    const directorates = units.filter((u) => u.kind === 'directorate').map((d) => {
      const branches = (childrenOf.get(d.id) || []).map((b) => {
        const ps = deepPositions(b.id);
        return {
          id: b.id, name: b.name, costCentre: b.costCentre,
          managerName: managerName(b.managerPositionId),
          headcount: ps.filter((p) => !p.vacant).length,
          positionCount: ps.length,
          positions: ps,
        };
      });
      const own = unitPositions(d.id);
      const all = deepPositions(d.id);
      const filled = all.filter((p) => !p.vacant).length;
      /* ESTABLISHMENT IS FTE, NOT ROWS. A 0.5 FTE seat and a full-time one both
         counted as 1, so a council's reported establishment was its number of
         CHAIRS, which is not a figure anybody budgets from. */
      const fteOf = (ps: any[]) => Math.round(ps.reduce((t, p) => t + Number(p.fte ?? 1), 0) * 100) / 100;
      const fundedOf = (ps: any[]) => Math.round(ps.reduce((t, p) => t + Number(p.fundedFte ?? 0), 0) * 100) / 100;
      return {
        id: d.id, name: d.name, costCentre: d.costCentre,
        managerName: managerName(d.managerPositionId),
        positions: all.length, filled, vacant: all.length - filled,
        fte: fteOf(all), filledFte: fteOf(all.filter((p) => !p.vacant)), fundedFte: fundedOf(all),
        directPositions: own, branches,
      };
    });

    const totalFte = Math.round(positions.reduce((t, p) => t + Number(p.fte ?? 1), 0) * 100) / 100;
    const filledFte = Math.round(positions.filter((p) => !p.vacant).reduce((t, p) => t + Number(p.fte ?? 1), 0) * 100) / 100;
    const fundedFte = Math.round(positions.reduce((t, p) => t + Number(p.fundedFte ?? 0), 0) * 100) / 100;
    /* The sum of what the directorates show, so the screen can say whether the
       two agree instead of leaving a reader to add them up. After the fix they
       always do, unless a position sits in no unit at all — which is a real
       thing a council's data does, and is worth naming rather than hiding. */
    const inDirectorates = directorates.reduce((t, d) => t + d.positions, 0);
    return {
      gm: gmPos ? { positionId: gmPos.id, title: gmPos.title, incumbentName: gmPos.incumbentName } : null,
      totalPositions: positions.length,
      totalFilled: positions.filter((p) => !p.vacant).length,
      totalFte, filledFte, fundedFte,
      vacantFte: Math.round((totalFte - filledFte) * 100) / 100,
      unplacedPositions: positions.length - inDirectorates,
      directorates,
    };
  }

  /** Flat position register (for the Positions list grid). */
  positions(council: string, opts: { q?: string; unitId?: string } = {}) {
    const params: any[] = []; const where: string[] = ['p.is_active'];
    if (opts.q) { params.push('%' + opts.q + '%'); where.push(`(p.title ILIKE $${params.length} OR p.position_number ILIKE $${params.length})`); }
    if (opts.unitId) { params.push(opts.unitId); where.push(`p.org_unit_id = $${params.length}`); }
    return this.tenant.query(council,
      `SELECT p.id, p.position_number AS "positionNumber", p.title, ou.name AS "unit",
              p.grade, p.step, p.employment_type AS "employmentType", p.cost_centre AS "costCentre",
              p.purchase_limit AS "purchaseLimit",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "incumbentName",
              (e.id IS NULL) AS "vacant"
         FROM property.position p
         LEFT JOIN property.org_unit ou ON ou.id = p.org_unit_id
         LEFT JOIN property.employee e ON e.position_id = p.id AND e.status <> 'terminated'
        WHERE ${where.join(' AND ')}
        ORDER BY p.position_number`, params);
  }

  /** Position detail — incumbent, reporting line, delegations, documents. */
  async position(council: string, id: string) {
    const p = (await this.tenant.query<any>(council,
      `SELECT p.id, p.position_number AS "positionNumber", p.title, p.award, p.grade, p.step,
              p.cost_centre AS "costCentre", p.fte, p.employment_type AS "employmentType",
              p.purchase_limit AS "purchaseLimit", p.approves_leave AS "approvesLeave",
              p.approves_timesheets AS "approvesTimesheets",
              ou.id AS "orgUnitId", ou.name AS "unit", dir.name AS "directorate",
              rt.title AS "reportsToTitle",
              act.title AS "actingDelegateTitle",
              e.id AS "incumbentId", NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "incumbentName",
              e.email AS "incumbentEmail", e.status AS "incumbentStatus",
              (SELECT count(*) FROM property.position dr WHERE dr.reports_to_id = p.id AND dr.is_active) AS "directReports"
         FROM property.position p
         LEFT JOIN property.org_unit ou  ON ou.id = p.org_unit_id
         LEFT JOIN property.org_unit dir ON dir.id = ou.parent_id
         LEFT JOIN property.position rt  ON rt.id = p.reports_to_id
         LEFT JOIN property.position act ON act.id = p.acting_delegate_position_id
         LEFT JOIN property.employee e   ON e.position_id = p.id AND e.status <> 'terminated'
        WHERE p.id = $1`, [id]))[0];
    if (!p) throw new NotFoundException('Position not found');
    p.vacant = !p.incumbentId;
    p.directReports = Number(p.directReports);
    p.documents = await this.listDocuments(council, 'position', id);
    return p;
  }

  async savePosition(council: string, user: string | null, dto: any) {
    let mail: any[] = [];
    const out = await this.tenant.withUser(council, user, async (c) => {
      if (!dto?.title) throw new BadRequestException('A position title is required.');
      /* FTE AND THE FUNDING ARE SAVED HERE NOW, and they were not.
       *
       * `fte` has been a column on property.position since migration 0158 and
       * this method wrote it on neither the insert nor the update. So a
       * position created in the app sat at the database default of 1.0 for
       * ever, and — the sharper half — an FTE loaded correctly from a council's
       * own CSV was OVERWRITTEN BACK TO 1.0 the first time anybody edited that
       * position for an unrelated reason. A council whose establishment is 412
       * FTE across 460 seats would have watched it drift to 460 as people
       * tidied titles.
       *
       * COALESCE on every one of them: a caller that does not mention FTE is
       * not saying "make it one", it is saying nothing, and that distinction is
       * what the defect above was made of. */
      const fte = dto.fte === '' || dto.fte == null ? null : Number(dto.fte);
      if (fte !== null && (!Number.isFinite(fte) || fte <= 0 || fte > 2)) {
        throw new BadRequestException(`An FTE of ${dto.fte} is not a fraction of a full-time position. Write 1 for full time, 0.5 for half.`);
      }
      const fundedFte = dto.fundedFte === '' || dto.fundedFte == null ? null : Number(dto.fundedFte);
      if (fundedFte !== null && (!Number.isFinite(fundedFte) || fundedFte < 0 || fundedFte > 2)) {
        throw new BadRequestException(`A funded FTE of ${dto.fundedFte} is not a fraction of a position.`);
      }
      if (dto.id) {
        /* A CONTROLLED CHANGE (WP04.09). Where the council holds position
           changes for approval, a save that changes anything is kept, with
           what the position says now beside what it would say, and applied
           only when it is approved. A save that changes nothing is a save. */
        const settings = await this.authority.settings(council, c);
        if (settings.hold.positionChange) {
          const cur = (await c.query(`SELECT * FROM property.position WHERE id=$1`, [dto.id])).rows[0];
          if (!cur) throw new NotFoundException('Position not found');
          const norm = (v: any) => (v === '' || v === undefined ? null : v instanceof Date ? v.toISOString().slice(0, 10) : v);
          const same = (a: any, b: any) => {
            const x = norm(a), y = norm(b);
            if (x === null || y === null) return x === y;
            if (typeof x === 'boolean' || typeof y === 'boolean') return Boolean(x) === Boolean(y);
            if (!Number.isNaN(Number(x)) && !Number.isNaN(Number(y)) && String(x).trim() !== '' && String(y).trim() !== '') return Number(x) === Number(y);
            return String(x) === String(y);
          };
          const before: any = {}; const after: any = {}; const changed: string[] = [];
          for (const [k, col, label] of OrgService.POSITION_FIELDS) {
            if (!(k in dto)) continue;
            // COALESCE'd fields sent empty mean "keep", not "clear".
            if (['employmentType', 'fte', 'isFunded'].includes(k) && (dto[k] === '' || dto[k] == null)) continue;
            if (!same(cur[col], dto[k])) { before[label] = norm(cur[col]); after[label] = norm(dto[k]); changed.push(label); }
          }
          if (changed.length) {
            const held = await this.approvals.holdChange(c, council, user, {
              kind: 'position_change', recordId: dto.id, recordLabel: `${cur.position_number} ${cur.title}`,
              summary: `Change to position ${cur.position_number} ${cur.title}: ${changed.join(', ')}.`,
              before: { ...before, _fields: changed }, after: { ...this.positionDto(dto), _display: after },
              title: `Position change: ${cur.position_number} ${cur.title}`,
            });
            mail = held.mail;
            return { id: dto.id, held: { approvalId: held.result.approvalId, reference: held.result.reference, changed } };
          }
        }
        await this.writePositionUpdate(c, dto);
        return { id: dto.id };
      }
      // P###### from a sequence. The last six digits of Date.now() are the
      // milliseconds within a ~16-minute window, so two positions created in the
      // same millisecond (a bulk structure import) got the same number, and the
      // window wraps — a number issued today is re-offered 16 minutes later.
      // Still P + six digits, just no longer clock-derived.
      const num = dto.positionNumber || (await c.query(`SELECT meta.next_ref('seq_position_number','P',6) AS ref`)).rows[0].ref;
      const r = await c.query(
        `INSERT INTO property.position (position_number, title, org_unit_id, reports_to_id, grade, step,
            cost_centre, employment_type, purchase_limit, approves_leave, approves_timesheets, created_by,
            fte, is_funded, funded_fte, funded_from, funded_to)
         VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8,'permanent'),$9,$10,$11,$12,
                 COALESCE($13::numeric, 1.0), COALESCE($14::boolean, true), $15::numeric, $16::date, $17::date) RETURNING id`,
        [num, dto.title, dto.orgUnitId || null, dto.reportsToId || null, dto.grade || null, dto.step ?? null,
         dto.costCentre || null, dto.employmentType || null, Number(dto.purchaseLimit || 0),
         dto.approvesLeave === true, dto.approvesTimesheets === true, user,
         fte, typeof dto.isFunded === 'boolean' ? dto.isFunded : null, fundedFte,
         dto.fundedFrom || null, dto.fundedTo || null]);
      return { id: r.rows[0].id };
    });
    if (mail.length) await this.approvals.sendRaised(council, mail);
    return out;
  }

  /** The position fields a held change carries, and nothing else from the request. */
  private positionDto(dto: any) {
    const o: any = {};
    for (const [k] of OrgService.POSITION_FIELDS) if (k in dto) o[k] = dto[k];
    return o;
  }

  // ---- org units + people pickers (for editing drawers) --------------------
  /** Flat list of org units for the reports-to / unit pickers. */
  units(council: string) {
    return this.tenant.query(council,
      `SELECT u.id, u.name, u.kind AS "unitType", u.parent_id AS "parentId", u.cost_centre AS "costCentre",
              u.sort_order AS "sortOrder", u.manager_position_id AS "managerPositionId",
              u.structure_id AS "structureId", s.name AS "structureName", s.is_operational AS "isOperational",
              property.org_level_name(u.structure_id, u.kind) AS "levelName", l.level_no AS "level",
              (SELECT count(*)::int FROM property.org_unit c WHERE c.parent_id=u.id AND c.is_active) AS "childCount",
              (SELECT count(*)::int FROM property.position p WHERE p.org_unit_id=u.id AND p.is_active) AS "positionCount"
         FROM property.org_unit u LEFT JOIN property.org_structure s ON s.id=u.structure_id LEFT JOIN property.org_level l ON l.kind=u.kind
        WHERE u.is_active
        ORDER BY l.level_no NULLS LAST, u.sort_order, u.name`);
  }

  /* Build 35: eight levels, named by the council (property.org_level). */
  private static readonly UNIT_KINDS = ['executive', 'directorate', 'branch', 'section', 'team', 'unit', 'subunit', 'group'];
  /** Create or rename/move an org unit — supports any depth (4, 5, 6+ levels). */
  async saveUnit(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.name?.trim()) throw new BadRequestException('A unit name is required.');
      const kind = OrgService.UNIT_KINDS.includes(dto.kind) ? dto.kind : 'branch';
      if (dto.id && dto.parentId === dto.id) throw new BadRequestException('A unit cannot report to itself.');
      // guard against cycles when moving a unit under one of its own descendants
      if (dto.id && dto.parentId) {
        const descendants = await c.query(
          `WITH RECURSIVE d AS (SELECT id FROM property.org_unit WHERE id=$1
             UNION ALL SELECT u.id FROM property.org_unit u JOIN d ON u.parent_id=d.id)
           SELECT 1 FROM d WHERE id=$2`, [dto.id, dto.parentId]);
        if (descendants.rowCount) throw new BadRequestException('You cannot move a unit underneath one of its own sub-units.');
      }
      if (dto.id) {
        await c.query(
          `UPDATE property.org_unit SET name=$2, kind=$3, parent_id=$4, cost_centre=$5, sort_order=COALESCE($6, sort_order) WHERE id=$1`,
          [dto.id, dto.name.trim(), kind, dto.parentId || null, dto.costCentre || null, dto.sortOrder ?? null]);
        return { id: dto.id };
      }
      // U-###### from a sequence, for the same reason as position numbers: the
      // millisecond suffix collides on a bulk import and repeats every ~16
      // minutes, against a unique column. Format is unchanged.
      const code = dto.code || (await c.query(`SELECT meta.next_ref('seq_org_unit','U-',6) AS ref`)).rows[0].ref;
      /* WHICH STRUCTURE IT BELONGS TO. Migration 0290 backfilled every unit
         that existed into the operational structure, and a unit created
         afterwards belonged to NONE — so it was in the org chart (which does
         not filter) and in no structure's tree, which is the shape of absence
         this product keeps removing.
         A unit under a parent inherits the parent's structure, because a
         sub-unit of a cost centre is part of the cost-centre structure and
         asking somebody to say so twice is how they end up disagreeing. */
      const structureId = dto.structureId
        || (dto.parentId
          ? (await c.query(`SELECT structure_id FROM property.org_unit WHERE id=$1`, [dto.parentId])).rows[0]?.structure_id
          : null)
        || (await c.query(`SELECT id FROM property.org_structure WHERE is_operational LIMIT 1`)).rows[0]?.id;
      const r = await c.query(
        `INSERT INTO property.org_unit (code, name, kind, parent_id, cost_centre, sort_order, created_by, structure_id)
         VALUES ($1,$2,$3,$4,$5,COALESCE($6,0),$7,$8) RETURNING id`,
        [code, dto.name.trim(), kind, dto.parentId || null, dto.costCentre || null, dto.sortOrder ?? 0, user, structureId]);
      return { id: r.rows[0].id };
    });
  }

  /** Delete an org unit — only when it has no sub-units and no positions. */
  async deleteUnit(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const kids = (await c.query(`SELECT count(*)::int n FROM property.org_unit WHERE parent_id=$1`, [id])).rows[0].n;
      if (kids > 0) throw new BadRequestException('Move or remove the sub-units first — this unit still has ' + kids + ' below it.');
      const pos = (await c.query(`SELECT count(*)::int n FROM property.position WHERE org_unit_id=$1`, [id])).rows[0].n;
      if (pos > 0) throw new BadRequestException('Reassign the ' + pos + ' position(s) in this unit first.');
      const r = await c.query(`DELETE FROM property.org_unit WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Unit not found');
      return { ok: true };
    });
  }
  /** Positions as a lightweight picker (reports-to selection). */
  positionPicker(council: string) {
    return this.tenant.query(council,
      `SELECT id, position_number AS "positionNumber", title FROM property.position ORDER BY title`);
  }
  /**
   * People who could be assigned to a position (active, incl. currently unplaced).
   *
   * The two halves of the name are returned as well as the joined-up one. The
   * employee editor has to send first_name and last_name back separately, and
   * with only the concatenation to work from it had to guess where the split
   * was (last word is the family name), which is wrong for any family name
   * containing a space. The register knows; it should just say.
   *
   * is_first_aider is returned because it drives the first-aid allowance on
   * every pay run, and a screen that can set the flag but cannot read it has to
   * offer "leave it as it is" as a third choice or risk cancelling somebody's
   * allowance. It is also not a private fact: who the nominated first-aiders
   * are is posted on the wall of every workplace that has any.
   *
   * super_fund is deliberately NOT returned here, even though the same editor
   * writes it. This route is @PermModule('people') and a GET therefore needs
   * only people.view, which the read_only, finance_officer, governance_officer,
   * report_authoriser and general_manager roles all hold, several of them purely
   * so their staff PICKER works. Six screens load this list, most of them
   * unfiltered on mount. Adding the fund would hand every one of those officers
   * the destination of every employee's compulsory contributions, which is
   * nobody's business but payroll's. Reading a fund back needs its own route at
   * its own permission, not a wider picker: see `employee` below, which is that
   * route.
   */
  people(council: string, q?: string) {
    const like = q ? `%${q}%` : null;
    return this.tenant.query(council,
      `SELECT e.id, e.employee_number AS "employeeNumber",
              e.first_name AS "firstName", e.last_name AS "lastName",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "name",
              e.email, e.status, e.is_first_aider AS "isFirstAider",
              e.position_id AS "positionId", p.title AS "positionTitle"
         FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id
        WHERE e.status <> 'terminated'
          AND ($1::text IS NULL OR e.first_name ILIKE $1 OR e.last_name ILIKE $1 OR e.employee_number ILIKE $1)
        ORDER BY e.last_name, e.first_name`, [like]);
  }

  /**
   * One employee's whole record, including the superannuation fund.
   *
   * This is the only route anywhere in the system that discloses super_fund,
   * payroll included, and the only reason it can is the explicit
   * @RequirePermission('people.edit') on the controller method. Without it the
   * @PermModule('people') default would derive people.view for a GET, which is
   * exactly the permission the fund must not travel under: read_only,
   * finance_officer, governance_officer, report_authoriser and general_manager
   * all hold it, several of them only so a staff picker works. One record,
   * fetched by id by somebody already entitled to CHANGE it, is a far smaller
   * disclosure than a register that six screens load unfiltered.
   *
   * The tax file number is not returned. Nothing on the editing screen needs it
   * and there is no reason to widen this route past the field it exists for.
   *
   * A malformed id is answered 'Employee not found' rather than being handed to
   * Postgres, where it would come back as an invalid-uuid 500. A 500 and a 404
   * are different answers, and the difference would tell a caller something
   * about the id they tried; the refusal an unauthorised caller gets is decided
   * by the guard before this runs, so it is identical either way.
   */
  private static readonly UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  async employee(council: string, id: string) {
    if (!OrgService.UUID.test(String(id || ''))) throw new NotFoundException('Employee not found');
    const e = (await this.tenant.query<any>(council,
      `SELECT e.id, e.employee_number AS "employeeNumber",
              e.first_name AS "firstName", e.last_name AS "lastName",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "name",
              e.email, e.phone, e.status, e.is_first_aider AS "isFirstAider",
              e.super_fund AS "superFund",
              e.start_date AS "startDate", e.termination_date AS "terminationDate",
              e.position_id AS "positionId", p.title AS "positionTitle",
              /* ---- HOW THIS PERSON IS PAID (migration 0291) ----------------
                 Until this was returned there was no screen anywhere in the
                 product that could set a salary or a bank account, so the two
                 things migration 0291 added — salaried staff and a bank file —
                 could only ever be reached by loading demonstration data. A
                 council could not pay its own director.
                 THE ACCOUNT NUMBER IS NOT RETURNED, only its last three digits.
                 The file the bank reads is built on the server from the stored
                 value; the full number has no reason to travel to a browser,
                 and migration 0291 says so where the column is defined. */
              e.pay_basis AS "payBasis", e.annual_salary AS "annualSalary",
              e.bank_bsb AS "bankBsb", e.bank_account_name AS "bankAccountName",
              CASE WHEN e.bank_account_number IS NULL OR e.bank_account_number = '' THEN NULL
                   ELSE '•••' || right(e.bank_account_number, 3) END AS "bankAccountMasked"
         FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id
        WHERE e.id=$1`, [id]))[0];
    if (!e) throw new NotFoundException('Employee not found');
    return e;
  }

  /* =========================================================================
   * HOW SOMEBODY IS PAID, VALIDATED IN ONE PLACE.
   *
   * Every field here is one a payroll officer types once and nobody checks
   * again until pay day, so each refusal names the consequence rather than the
   * rule. A BSB of five digits is not "invalid format": it is a bank file the
   * bank rejects, which is everybody unpaid, not one person.
   *
   * UNDEFINED MEANS KEEP, EMPTY STRING MEANS CLEAR, on all five — the same
   * contract super_fund already used above, for the same reason: a screen that
   * does not know about a field must not be able to wipe it.
   * ======================================================================= */
  private static payDetails(dto: any) {
    const out: any = {};

    if (dto.payBasis !== undefined) {
      const b = String(dto.payBasis || '').trim();
      if (b !== 'timesheet' && b !== 'salary') {
        throw new BadRequestException(
          'Pay basis is either "timesheet" — the hours come off a timesheet each period — or "salary", '
          + 'an annual figure spread over the period. It is not a kind of employee: a salaried officer who '
          + 'works a public holiday still gets the award penalty from the same engine.');
      }
      out.payBasis = b;
    }

    if (dto.annualSalary !== undefined) {
      const raw = dto.annualSalary;
      if (raw === null || String(raw).trim() === '') out.annualSalary = null;
      else {
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) throw new BadRequestException('An annual salary has to be a positive amount, or empty if this person is paid from a timesheet.');
        /* Not a format rule. A salary keyed with a stray digit is a pay run
           nobody queries until it has been approved and the bank file is gone. */
        if (n > 1000000) throw new BadRequestException(`$${Number(n).toLocaleString('en-AU')} looks like a typing slip rather than a salary. Check the figure — the highest paid officer in NSW local government is well under a million.`);
        out.annualSalary = Math.round(n * 100) / 100;
      }
    }

    if (dto.bankBsb !== undefined) {
      const s = String(dto.bankBsb ?? '').trim();
      if (!s) out.bankBsb = null;
      else {
        const d = s.replace(/[\s-]/g, '');
        if (!/^\d{6}$/.test(d)) {
          throw new BadRequestException(
            `A BSB is six digits — "${s}" is ${d.replace(/\D/g, '').length}. The bank rejects a direct-entry file `
            + 'whose BSB is the wrong length, and it rejects the whole file rather than the one line, so nobody in the run is paid.');
        }
        out.bankBsb = `${d.slice(0, 3)}-${d.slice(3)}`;
      }
    }

    if (dto.bankAccountNumber !== undefined) {
      const s = String(dto.bankAccountNumber ?? '').trim();
      if (!s) out.bankAccountNumber = null;
      else if (/[•*]/.test(s)) {
        /* THE MASKED VALUE COMING BACK. The screen is shown •••418 because the
           full number has no reason to reach a browser, and a save that wrote
           that back would destroy the account it was hiding. */
        throw new BadRequestException(
          'That is the hidden form of the account already on file, not an account number. '
          + 'Only the last three digits are ever shown here. Leave the box alone to keep the stored number, '
          + 'or type the whole new number to replace it.');
      } else {
        const d = s.replace(/[\s-]/g, '');
        if (!/^\d{5,9}$/.test(d)) throw new BadRequestException(`An account number is between five and nine digits — "${s}" is not one the bank will take.`);
        out.bankAccountNumber = d;
      }
    }

    if (dto.bankAccountName !== undefined) {
      const s = String(dto.bankAccountName ?? '').trim();
      out.bankAccountName = s ? s.slice(0, 32) : null;
    }
    return out;
  }

  /** Create or update an employee record. */
  async saveEmployee(council: string, user: string | null, dto: any) {
    let mail: any[] = [];
    const out = await this.tenant.withUser(council, user, async (c) => {
      if (!dto?.firstName || !dto?.lastName) throw new BadRequestException('First and last name are required.');
      const pay = OrgService.payDetails(dto || {});
      if (dto.id) {
        // The superannuation fund is the one field here that can be CLEARED, and
        // clearing it has to be a different act from not mentioning it. A
        // COALESCE cannot say "set this to nothing": every empty value collapsed
        // to null and null meant "keep what is stored", so a fund could be
        // replaced but never removed, and a person whose fund was recorded in
        // error was stuck with it.
        //
        // `setsFund` carries that difference and nothing else changes: leave
        // superFund out of the payload and the CASE keeps the stored value,
        // which is the contract the rest of this DTO depends on. Send it, empty
        // or not, and the column is written, including to null. The screen only
        // sends it once it has actually read the stored value back, so a blank
        // box is somebody clearing a fund rather than a screen that never knew
        // there was one.
        const setsFund = dto.superFund !== undefined;
        const fund = setsFund ? (String(dto.superFund ?? '').trim() || null) : null;
        /* A SALARIED OFFICER WITH NO SALARY PRODUCES NO PAYSLIP, silently —
           computeRun selects on `annual_salary > 0`, so the person simply does
           not appear in the run and nothing anywhere says why. The effective
           pair is checked against what is STORED as well as what was sent,
           because switching somebody to salary and setting the figure are two
           keystrokes and they can arrive in either order. */
        const cur = (await c.query(`SELECT pay_basis AS b, annual_salary AS s FROM property.employee WHERE id=$1`, [dto.id])).rows[0];
        if (!cur) throw new NotFoundException('Employee not found');
        const effBasis = pay.payBasis !== undefined ? pay.payBasis : cur.b;
        const effSalary = pay.annualSalary !== undefined ? pay.annualSalary : (cur.s == null ? null : Number(cur.s));
        if (effBasis === 'salary' && !(Number(effSalary) > 0)) {
          throw new BadRequestException(
            'This person is paid on a salary, so they need an annual salary figure. Without one they would not '
            + 'appear in a pay run at all and nothing on the screen would say why — they would simply not be paid.');
        }
        /* PAYROLL MASTER DATA HELD FOR APPROVAL (WP04.08). Where the council
           holds payroll changes, a change to the bank details, salary, pay
           basis or super fund is not written: it is kept with what is stored
           now, and applied when somebody else approves it. The rest of the
           save (name, email, first aider) is written as usual. */
        const settings = await this.authority.settings(council, c);
        let heldResult: any = null;
        if (settings.hold.payrollChange) {
          const stored = (await c.query(
            `SELECT employee_number, first_name, last_name, super_fund, pay_basis, annual_salary, bank_bsb, bank_account_number, bank_account_name
               FROM property.employee WHERE id=$1`, [dto.id])).rows[0];
          const cand: Array<[string, any, any, boolean]> = [
            ['superFund', stored.super_fund, fund, setsFund],
            ['payBasis', stored.pay_basis, pay.payBasis ?? null, pay.payBasis !== undefined],
            ['annualSalary', stored.annual_salary == null ? null : Number(stored.annual_salary), pay.annualSalary ?? null, pay.annualSalary !== undefined],
            ['bankBsb', stored.bank_bsb, pay.bankBsb ?? null, pay.bankBsb !== undefined],
            ['bankAccountNumber', stored.bank_account_number, pay.bankAccountNumber ?? null, pay.bankAccountNumber !== undefined],
            ['bankAccountName', stored.bank_account_name, pay.bankAccountName ?? null, pay.bankAccountName !== undefined],
          ];
          const before: any = {}; const after: any = {};
          for (const [k, was, now, sent] of cand) {
            if (!sent) continue;
            const a1 = was == null ? null : (typeof now === 'number' ? Number(was) : String(was));
            if (a1 !== (now == null ? null : now)) { before[k] = a1; after[k] = now; }
          }
          const keys = Object.keys(after);
          if (keys.length) {
            const words: Record<string, string> = { superFund: 'super fund', payBasis: 'pay basis', annualSalary: 'salary', bankBsb: 'BSB', bankAccountNumber: 'bank account number', bankAccountName: 'bank account name' };
            const who = `${stored.employee_number} ${stored.first_name} ${stored.last_name}`;
            const held = await this.approvals.holdChange(c, council, user, {
              kind: 'payroll_change', recordId: dto.id, recordLabel: who,
              summary: `Change to the payroll details of ${who}: ${keys.map((k) => words[k]).join(', ')}.`,
              before, after, amount: after.annualSalary != null ? Number(after.annualSalary) : null,
              title: `Payroll details change: ${who}`,
            });
            mail = held.mail;
            heldResult = { approvalId: held.result.approvalId, reference: held.result.reference, changed: keys };
            // Nothing in the pay set is written now; it waits for approval.
            for (const k of ['payBasis', 'annualSalary', 'bankBsb', 'bankAccountNumber', 'bankAccountName'] as const) (pay as any)[k] = undefined;
          }
          if (heldResult) {
            await c.query(
              `UPDATE property.employee SET first_name=$2, last_name=$3, email=$4, is_first_aider=COALESCE($5, is_first_aider) WHERE id=$1`,
              [dto.id, dto.firstName, dto.lastName, dto.email || null, dto.isFirstAider === undefined ? null : dto.isFirstAider === true]);
            return { id: dto.id, held: heldResult };
          }
        }
        await c.query(
          `UPDATE property.employee SET first_name=$2, last_name=$3, email=$4,
             is_first_aider=COALESCE($5, is_first_aider),
             super_fund = CASE WHEN $6::boolean THEN $7::text ELSE super_fund END,
             pay_basis            = CASE WHEN $8::boolean  THEN $9::text     ELSE pay_basis END,
             annual_salary        = CASE WHEN $10::boolean THEN $11::numeric ELSE annual_salary END,
             bank_bsb             = CASE WHEN $12::boolean THEN $13::text    ELSE bank_bsb END,
             bank_account_number  = CASE WHEN $14::boolean THEN $15::text    ELSE bank_account_number END,
             bank_account_name    = CASE WHEN $16::boolean THEN $17::text    ELSE bank_account_name END
           WHERE id=$1`,
          [dto.id, dto.firstName, dto.lastName, dto.email || null,
           dto.isFirstAider === undefined ? null : dto.isFirstAider === true, setsFund, fund,
           pay.payBasis !== undefined, pay.payBasis ?? null,
           pay.annualSalary !== undefined, pay.annualSalary ?? null,
           pay.bankBsb !== undefined, pay.bankBsb ?? null,
           pay.bankAccountNumber !== undefined, pay.bankAccountNumber ?? null,
           pay.bankAccountName !== undefined, pay.bankAccountName ?? null]);
        return { id: dto.id };
      }
      // E###### from a sequence. employee_number is unique, and the millisecond
      // suffix both collides when two records are created in the same tick and
      // wraps around to re-offer a number roughly every 16 minutes. Format is
      // unchanged.
      const num = dto.employeeNumber || (await c.query(`SELECT meta.next_ref('seq_employee_number','E',6) AS ref`)).rows[0].ref;
      if (pay.payBasis === 'salary' && !(Number(pay.annualSalary) > 0)) {
        throw new BadRequestException(
          'This person is paid on a salary, so they need an annual salary figure. Without one they would not '
          + 'appear in a pay run at all and nothing on the screen would say why — they would simply not be paid.');
      }
      const r = await c.query(
        `INSERT INTO property.employee (employee_number, first_name, last_name, email, position_id, status, is_first_aider, super_fund,
                                        pay_basis, annual_salary, bank_bsb, bank_account_number, bank_account_name, created_by)
         VALUES ($1,$2,$3,$4,$5,'active',$6,$7,COALESCE($8,'timesheet'),$9,$10,$11,$12,$13) RETURNING id`,
        [num, dto.firstName, dto.lastName, dto.email || null, dto.positionId || null,
         dto.isFirstAider === true, dto.superFund || null,
         pay.payBasis ?? null, pay.annualSalary ?? null, pay.bankBsb ?? null,
         pay.bankAccountNumber ?? null, pay.bankAccountName ?? null, user]);
      return { id: r.rows[0].id };
    });
    if (mail.length) await this.approvals.sendRaised(council, mail);
    return out;
  }

  /** Assign a person to a position (fills the vacancy; moves them if needed). */
  async assignIncumbent(council: string, user: string | null, positionId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const pos = (await c.query(`SELECT id FROM property.position WHERE id=$1`, [positionId])).rows[0];
      if (!pos) throw new NotFoundException('Position not found');
      let employeeId = dto?.employeeId;
      if (!employeeId) {
        if (!dto?.firstName || !dto?.lastName) throw new BadRequestException('Choose a person or enter a name to appoint.');
        // Same sequence as saveEmployee — appointing a brand-new person here has
        // to draw from the one series, or two clock-derived numbers issued in the
        // same millisecond breach the unique employee_number. Format unchanged.
        const num = dto.employeeNumber || (await c.query(`SELECT meta.next_ref('seq_employee_number','E',6) AS ref`)).rows[0].ref;
        employeeId = (await c.query(
          `INSERT INTO property.employee (employee_number, first_name, last_name, email, position_id, status, is_first_aider, super_fund, created_by)
           VALUES ($1,$2,$3,$4,$5,'active',$6,$7,$8) RETURNING id`,
          [num, dto.firstName, dto.lastName, dto.email || null, positionId,
           dto.isFirstAider === true, dto.superFund || null, user])).rows[0].id;
        return { id: employeeId };
      }
      // Existing person: check the seat is free, then move them in.
      const busy = (await c.query(
        `SELECT id FROM property.employee WHERE position_id=$1 AND status <> 'terminated' AND id <> $2`, [positionId, employeeId])).rows[0];
      if (busy) throw new BadRequestException('That position already has an active incumbent — vacate it first.');
      await c.query(`UPDATE property.employee SET position_id=$2, status='active' WHERE id=$1`, [employeeId, positionId]);
      return { id: employeeId };
    });
  }

  /** Vacate a position — unplace its incumbent (optionally terminate them). */
  async vacatePosition(council: string, user: string | null, positionId: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const inc = (await c.query(
        `SELECT id FROM property.employee WHERE position_id=$1 AND status <> 'terminated'`, [positionId])).rows[0];
      if (!inc) throw new BadRequestException('This position is already vacant.');
      if (dto?.terminate === true) await c.query(`UPDATE property.employee SET status='terminated', position_id=NULL WHERE id=$1`, [inc.id]);
      else await c.query(`UPDATE property.employee SET position_id=NULL WHERE id=$1`, [inc.id]);
      return { ok: true, vacatedEmployeeId: inc.id };
    });
  }

  // ---- offboarding (employee separation) -----------------------------------
  private static readonly OFFBOARD_TASKS: [string, string][] = [
    ['Confirm last day worked and notice period', 'People'],
    ['Return laptop, phone and equipment', 'Assets'],
    ['Revoke system access and email', 'IT'],
    ['Recover keys, passes and uniforms', 'Facilities'],
    ['Calculate final pay and leave payout', 'Payroll'],
    ['Hold an exit interview', 'People'],
    ['Update the org chart and payroll records', 'People'],
  ];
  /** Offboard an employee: terminate them and raise a standard exit checklist. */
  async offboard(council: string, user: string | null, employeeId: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const e = (await c.query(`SELECT id, status FROM property.employee WHERE id=$1`, [employeeId])).rows[0];
      if (!e) throw new NotFoundException('Employee not found');
      if (e.status === 'terminated') throw new BadRequestException('That employee has already been offboarded.');
      await c.query(`UPDATE property.employee SET status='terminated', position_id=NULL, termination_date=$2, termination_reason=$3 WHERE id=$1`,
        [employeeId, dto.lastDay || null, dto.reason || null]);
      const kase = (await c.query(
        `INSERT INTO property.offboarding_case (employee_id, last_day, reason, status, created_by) VALUES ($1,$2,$3,'in_progress',$4) RETURNING id`,
        [employeeId, dto.lastDay || null, dto.reason || null, user])).rows[0];
      let i = 0;
      for (const [label, category] of OrgService.OFFBOARD_TASKS) {
        await c.query(`INSERT INTO property.offboarding_task (case_id, label, category, sort_order) VALUES ($1,$2,$3,$4)`, [kase.id, label, category, i++]);
      }
      return { id: kase.id };
    });
  }
  offboardingCases(council: string) {
    return this.tenant.query(council,
      `SELECT oc.id, oc.last_day AS "lastDay", oc.reason, oc.status, oc.created_at AS "createdAt",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName", e.employee_number AS "employeeNumber",
              (SELECT count(*)::int FROM property.offboarding_task t WHERE t.case_id=oc.id) AS "taskCount",
              (SELECT count(*)::int FROM property.offboarding_task t WHERE t.case_id=oc.id AND t.is_done) AS "doneCount"
         FROM property.offboarding_case oc LEFT JOIN property.employee e ON e.id=oc.employee_id
        ORDER BY oc.created_at DESC`);
  }
  async offboardingCase(council: string, id: string) {
    const oc = (await this.tenant.query<any>(council,
      `SELECT oc.id, oc.last_day AS "lastDay", oc.reason, oc.status,
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName", e.employee_number AS "employeeNumber", p.title AS "positionTitle"
         FROM property.offboarding_case oc LEFT JOIN property.employee e ON e.id=oc.employee_id
         LEFT JOIN property.position p ON p.id=e.position_id WHERE oc.id=$1`, [id]))[0];
    if (!oc) throw new NotFoundException('Offboarding case not found');
    oc.tasks = await this.tenant.query(council,
      `SELECT id, label, category, is_done AS "isDone", sort_order AS "sortOrder" FROM property.offboarding_task WHERE case_id=$1 ORDER BY sort_order`, [id]);
    return oc;
  }
  async setOffboardTask(council: string, user: string | null, taskId: string, done: boolean) {
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`UPDATE property.offboarding_task SET is_done=$2 WHERE id=$1 RETURNING case_id`, [taskId, done === true])).rows[0];
      if (!t) throw new NotFoundException('Task not found');
      const rem = (await c.query(`SELECT count(*)::int n FROM property.offboarding_task WHERE case_id=$1 AND NOT is_done`, [t.case_id])).rows[0].n;
      await c.query(`UPDATE property.offboarding_case SET status=$2 WHERE id=$1`, [t.case_id, rem === 0 ? 'complete' : 'in_progress']);
      return { ok: true, complete: rem === 0 };
    });
  }

  // ---- documents (shared: positions, employees, approvals) -----------------
  private static readonly DOC_MAX = 12 * 1024 * 1024;
  /* Same defect and same fix as the service-request attachments: this accepted
     image/svg+xml and text/html, on the table that holds employment contracts,
     medical certificates, disciplinary records and WHS incident reports, and the
     controller served them inline. */
  private docAllowed(ct: string): boolean {
    return ordinaryAttachmentType(ct);
  }
  listDocuments(council: string, entityCode: string, recordId: string) {
    return this.tenant.query(council,
      `SELECT id, doc_type AS "docType", filename, content_type AS "contentType", byte_size AS "byteSize",
              is_verified AS "isVerified", uploaded_name AS "uploadedBy", created_at AS "createdAt",
              -- "is there actually a file on this row?" stopped being the same
              -- question as "is the data column populated?" the moment bytes
              -- could live on a share. A row whose file is on the share has a
              -- NULL column and a file, and the screen must not offer a download
              -- link for one and withhold it for the other.
              (data IS NOT NULL OR storage_key IS NOT NULL) AS "hasFile", ('/api/org/documents/' || id) AS "url"
         FROM property.hr_document WHERE entity_code=$1 AND record_id=$2 ORDER BY created_at`,
      [entityCode, recordId]);
  }
  async addDocument(council: string, user: string | null, entityCode: string, recordId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!['position', 'employee', 'approval'].includes(entityCode)) throw new BadRequestException('Unknown document target');
      /* ---- THE OWNING RECORD HAS TO EXIST ---------------------------------
       *
       * It did not have to before, and a document filed against an id that was
       * not there was accepted and stored. Nothing would ever show it: every
       * screen reads this table THROUGH a record, so the file was invisible on
       * every screen, could not be deleted through the product, and was outside
       * the reach of an erasure, which reaches a document through the record
       * that owns it. On the most sensitive pile of files in this system after
       * the resident photographs.
       *
       * Found by covering this route: it was reachable and nothing drove it.
       */
      const owner = ({ position: 'property.position', employee: 'property.employee', approval: 'property.approval_request' } as Record<string, string>)[entityCode];
      const found = await c.query(`SELECT 1 FROM ${owner} WHERE id = $1`, [recordId]);
      if (!found.rowCount) {
        throw new NotFoundException(
          `That ${entityCode} no longer exists, so there is nothing to file this document against. Nothing has been stored.`);
      }
      const b64 = String(dto?.dataBase64 || dto?.data || '').replace(/^data:[^;]+;base64,/, '');
      const buf = b64 ? Buffer.from(b64, 'base64') : null;
      if (buf && buf.length > OrgService.DOC_MAX) throw new BadRequestException('That file is larger than the 12 MB limit');
      const ct = dto.contentType || 'application/octet-stream';
      if (buf && !this.docAllowed(ct)) throw new BadRequestException(`Files of type ${ct} are not accepted`);
      const me = user ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0] : null;
      // Employment contracts, medical certificates, disciplinary records and WHS
      // incident reports all land in this one table, which makes it the most
      // sensitive pile of files in the system after the resident photographs.
      // The id is minted here so the ciphertext can be bound to its row — see
      // storage/blob-crypto.ts. `byte_size` stays the PLAINTEXT length, because
      // it is what the screen shows a user and what the size limit was checked
      // against; the 45 bytes of envelope are storage's business, not theirs.
      //
      // It goes through AttachmentStorageService now rather than sealing
      // straight into the column, so ATTACHMENT_STORAGE actually applies to it.
      // A row with no file at all is legitimate here (a document record created
      // before the scan arrives), and a null buffer must not be handed to the
      // store — hence the branch rather than a null-tolerant `put`.
      const id = randomUUID();
      const placed = buf
        ? await this.storage.put({ council, table: 'property.hr_document', column: 'data', rowKey: id }, 'hr', buf, ct)
        : { storage: 'database' as const, key: null, inline: null, sealedKeyId: null };
      const r = await c.query(
        `INSERT INTO property.hr_document (id, entity_code, record_id, doc_type, filename, content_type, byte_size, data, storage, storage_key, storage_sealed, uploaded_by, uploaded_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [id, entityCode, recordId, dto.docType || null, String(dto.filename || 'file').slice(0, 200), ct,
         buf ? buf.length : null,
         placed.inline, placed.storage, placed.key, placed.sealedKeyId,
         user, me?.display_name || dto.uploadedName || null]);
      // Describe it as a RECORD. The register comes from `entity_code` — this
      // table is polymorphic and 'position', 'employee' and 'approval' are three
      // different registers with three different retention answers, which is
      // exactly why the register is read from the row rather than hard-coded.
      //
      // Nothing to describe while there is no file: a document row created
      // before the scan arrives is not yet a record. The backfill picks it up
      // once the bytes are there.
      if (buf) {
        await this.records.capture(council, {
          blobTable: 'property.hr_document', blobColumn: 'data', rowId: id,
          documentType: dto.docType || null, registeredBy: user, metadataSource: 'captured', client: c,
        });
      }
      return { id: r.rows[0].id };
    });
  }
  /**
   * The one download route for everything in `property.hr_document` — the org
   * chart's own documents, WHS incident evidence and timesheet attachments all
   * come back through here, which is why decryption only needs to exist once —
   * opened for delivery, WITHOUT the bytes.
   *
   * This table is the most sensitive of the five: employment contracts, medical
   * certificates, disciplinary records and WHS incident evidence. A scanned WHS
   * investigation file with photographs runs to tens of megabytes, and reading one
   * whole before sending it put all of it in the heap for the length of the
   * response — the same arithmetic as everywhere else, against the documents most
   * likely to be large.
   *
   * `(data IS NOT NULL)` rather than `data`: PostgreSQL answers that from the
   * tuple's null bitmap without detoasting the value, so the question "is there a
   * file here at all?" can be asked without loading one. It has to be asked,
   * because a document ROW with no file is legitimate — a record created before the
   * scan arrived — and must keep coming back as an empty response rather than
   * raising "the attachment has no stored content". `body()` returns null for
   * exactly that row and nothing else.
   */
  async openDocument(council: string, id: string): Promise<{
    filename: string; contentType: string | null; byteSize: number; body: () => Promise<BlobDelivery | null>;
  }> {
    const d = (await this.tenant.query<any>(council,
      `SELECT filename, content_type AS "contentType", byte_size AS "byteSize",
              (data IS NOT NULL) AS "hasInline", storage, storage_key AS "storageKey"
         FROM property.hr_document WHERE id=$1`, [id]))[0];
    if (!d) throw new NotFoundException('Document not found');
    const empty = d.hasInline !== true && d.storageKey == null;
    const ref = { council, table: 'property.hr_document', column: 'data', rowKey: id };
    return {
      filename: d.filename, contentType: d.contentType, byteSize: Number(d.byteSize || 0),
      body: () => (empty ? Promise.resolve(null) : this.storage.openStored(
        ref, d.storage, d.storageKey, Number(d.byteSize || 0),
        async () => (await this.tenant.query<any>(council,
          `SELECT data FROM property.hr_document WHERE id=$1`, [id]))[0]?.data ?? null)),
    };
  }
  async deleteDocument(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      // Where the bytes live, read before the row that points at them goes.
      const a = (await c.query(`SELECT storage, storage_key FROM property.hr_document WHERE id=$1`, [id])).rows[0];
      const r = await c.query(`DELETE FROM property.hr_document WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Document not found');
      await this.storage.remove(a?.storage, a?.storage_key);
      return { ok: true };
    });
  }
}

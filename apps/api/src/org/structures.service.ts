import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * MORE THAN ONE ORGANISATION STRUCTURE, OVER THE SAME PEOPLE.
 *
 * A council runs several at once, for genuinely different purposes:
 *
 *   OPERATIONAL   who reports to whom. Approvals, payroll and positions route
 *                 through this one.
 *   COST CENTRE   how the money is cut. It rarely matches the operational one:
 *                 a depot team charged across three programs is one team and
 *                 three cost centres.
 *   WHS           zones, wardens and first-aiders. It follows BUILDINGS, so
 *                 everybody in the depot is in one zone whoever they report to.
 *   REPORTING     how the annual report and the Office of Local Government
 *                 return group things, which follows neither of the above.
 *   PROGRAM       for the life of a program, with people in it part-time.
 *
 * ===================== WHY THE OPERATIONAL ONE IS SPECIAL ====================
 *
 * Everything that already exists reads property.org_unit, and the cost of being
 * wrong about that is an approval reaching the wrong person or a pay run
 * costing the wrong cost centre. So the existing tree stays exactly what it is
 * and becomes the OPERATIONAL structure; the others are added beside it.
 * Migration 0290 backfilled every existing unit into it, so nothing that read
 * org_unit before reads anything different now.
 *
 * ================ WHY A SECONDARY STRUCTURE PLACES THE PERSON ================
 *
 * Not the position. A position belongs to the operational structure and is what
 * approvals route through; placing a position in two structures would make "who
 * is this person's manager" a question with two answers, and the day those two
 * disagree is the day a purchase order is approved by somebody with no
 * delegation. A secondary structure places the EMPLOYEE, for reporting, and
 * nothing routes through it.
 *
 * It also means a person can be SPLIT — 0.6 of them in one cost centre and 0.4
 * in another — which is the thing a cost-centre structure exists to express and
 * which a single parent per position could never say.
 * ===========================================================================*/
@Injectable()
export class StructuresService {
  constructor(private readonly tenant: TenantService) {}

  list(council: string) {
    return this.tenant.query(council,
      `SELECT s.id, s.code, s.name, s.purpose, s.is_operational AS "isOperational", s.is_active AS "isActive",
              s.effective_from AS "effectiveFrom", s.effective_to AS "effectiveTo", s.notes,
              (SELECT count(*)::int FROM property.org_unit u WHERE u.structure_id = s.id AND u.is_active) AS "units",
              (SELECT count(DISTINCT pl.employee_id)::int FROM property.org_placement pl WHERE pl.structure_id = s.id
                AND (pl.end_date IS NULL OR pl.end_date >= CURRENT_DATE)) AS "placedEmployees",
              /* Build 58: the level names this structure's units use, top down, in its own names. */
              (SELECT array_agg(x.n ORDER BY x.lv) FROM (SELECT DISTINCT l.level_no AS lv, property.org_level_name(s.id, u.kind) AS n
                 FROM property.org_unit u JOIN property.org_level l ON l.kind = u.kind WHERE u.structure_id = s.id AND u.is_active) x) AS "levelsInUse"
         FROM property.org_structure s
        ORDER BY s.is_operational DESC, s.name`);
  }

  /**
   * One structure's tree, with who is in each unit.
   *
   * The operational structure reports its people through POSITIONS, because
   * that is where they are; every other structure reports them through
   * placements. One route, two sources, because to a reader they are the same
   * question and making them ask it two ways would be an implementation detail
   * leaking onto a screen.
   */
  async tree(council: string, structureId: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT id, code, name, purpose, is_operational AS "isOperational" FROM property.org_structure WHERE id=$1`, [structureId]);
    if (!s) throw new NotFoundException('That organisation structure could not be found.');

    const units = await this.tenant.query<any>(council,
      `SELECT u.id, u.code, u.name, u.kind, u.parent_id AS "parentId", u.cost_centre AS "costCentre", u.sort_order AS "sortOrder",
              CASE WHEN $2 THEN
                (SELECT count(*)::int FROM property.position p
                   JOIN property.employee e ON e.position_id = p.id AND e.status <> 'terminated'
                  WHERE p.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d))
              ELSE
                (SELECT count(DISTINCT pl.employee_id)::int FROM property.org_placement pl
                  WHERE pl.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)
                    AND (pl.end_date IS NULL OR pl.end_date >= CURRENT_DATE))
              END AS "people",
              CASE WHEN $2 THEN
                (SELECT COALESCE(sum(COALESCE(p.fte,1.0)),0)::numeric FROM property.position p
                   JOIN property.employee e ON e.position_id = p.id AND e.status <> 'terminated'
                  WHERE p.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d))
              ELSE
                (SELECT COALESCE(sum(pl.portion),0)::numeric FROM property.org_placement pl
                  WHERE pl.org_unit_id IN (SELECT d.id FROM property.org_unit_descendants(u.id) d)
                    AND (pl.end_date IS NULL OR pl.end_date >= CURRENT_DATE))
              END AS "fte"
         FROM property.org_unit u
        WHERE u.structure_id = $1 AND u.is_active
        ORDER BY u.sort_order, u.name`, [structureId, s.isOperational]);
    for (const u of units) u.fte = Math.round(Number(u.fte) * 100) / 100;

    /* WHO IS IN NO UNIT OF THIS STRUCTURE. On a secondary structure this is the
       number that matters most while it is being built: a cost-centre structure
       that covers 180 of 240 staff is not finished, and the only honest way to
       say so is to count the ones who are not in it. */
    const [gap] = await this.tenant.query<any>(council,
      s.isOperational
        ? `SELECT count(*)::int AS unplaced FROM property.employee e
            WHERE e.status <> 'terminated' AND (e.position_id IS NULL
              OR NOT EXISTS (SELECT 1 FROM property.position p WHERE p.id=e.position_id AND p.org_unit_id IS NOT NULL))`
        : `SELECT count(*)::int AS unplaced FROM property.employee e
            WHERE e.status <> 'terminated'
              AND NOT EXISTS (SELECT 1 FROM property.org_placement pl
                               WHERE pl.employee_id = e.id AND pl.structure_id = $1
                                 AND (pl.end_date IS NULL OR pl.end_date >= CURRENT_DATE))`,
      s.isOperational ? [] : [structureId]);

    return { structure: s, units, unplaced: Number(gap?.unplaced || 0) };
  }

  async save(council: string, user: string | null, dto: any) {
    if (!dto?.name) throw new BadRequestException('A structure needs a name.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const cur = (await c.query(`SELECT is_operational FROM property.org_structure WHERE id=$1`, [dto.id])).rows[0];
        if (!cur) throw new NotFoundException('That structure could not be found.');
        /* THE OPERATIONAL ONE CANNOT BE DEMOTED HERE. Approvals, payroll and
           every position read it, so moving the flag is not a rename, it is a
           re-pointing of the whole product. It would need its own deliberate
           act with its own confirmation, and this is not it. */
        if (cur.is_operational && dto.isOperational === false) {
          throw new BadRequestException(
            'This is the operational structure — approvals, payroll and every position route through it. '
            + 'It cannot stop being the operational one from here, because nothing would be routing through anything.');
        }
        await c.query(
          `UPDATE property.org_structure SET name=$2, purpose=COALESCE($3, purpose), notes=COALESCE($4, notes),
                  is_active=COALESCE($5::boolean, is_active), effective_from=COALESCE($6::date, effective_from),
                  effective_to=COALESCE($7::date, effective_to), updated_at=now()
            WHERE id=$1`,
          [dto.id, dto.name, dto.purpose || null, dto.notes || null,
           typeof dto.isActive === 'boolean' ? dto.isActive : null, dto.effectiveFrom || null, dto.effectiveTo || null]);
        return { id: dto.id };
      }
      const code = String(dto.code || dto.name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40);
      const dup = (await c.query(`SELECT id FROM property.org_structure WHERE code=$1`, [code])).rows[0];
      if (dup) throw new BadRequestException(`A structure with the code ${code} already exists. Give this one a different name.`);
      const r = await c.query(
        `INSERT INTO property.org_structure (code, name, purpose, notes, effective_from, effective_to, created_by)
         VALUES ($1,$2,$3,$4,$5::date,$6::date,$7) RETURNING id`,
        [code, dto.name, dto.purpose || null, dto.notes || null, dto.effectiveFrom || null, dto.effectiveTo || null, user]);
      return { id: r.rows[0].id, code };
    });
  }

  /** Put somebody in a unit of a secondary structure. */
  async place(council: string, user: string | null, dto: any) {
    if (!dto?.employeeId || !dto?.orgUnitId) throw new BadRequestException('An employee and a unit are both needed.');
    const portion = dto.portion == null || dto.portion === '' ? 1 : Number(dto.portion);
    if (!Number.isFinite(portion) || portion <= 0 || portion > 1.0001) {
      throw new BadRequestException(`A portion of ${dto.portion} is not a share of one person. Write 1 for all of them, 0.6 for most of them.`);
    }
    return this.tenant.withUser(council, user, async (c) => {
      const unit = (await c.query(
        `SELECT u.id, u.structure_id, s.is_operational FROM property.org_unit u
           JOIN property.org_structure s ON s.id = u.structure_id WHERE u.id=$1`, [dto.orgUnitId])).rows[0];
      if (!unit) throw new NotFoundException('That unit could not be found.');
      /* THE OPERATIONAL STRUCTURE IS NOT PLACED INTO. Somebody's operational
         unit comes from their POSITION, and a second way of saying it is a
         second answer to "who approves this", which is how a delegation gets
         bypassed. The refusal names the screen that does it properly. */
      if (unit.is_operational) {
        throw new BadRequestException(
          'This unit is part of the operational structure, where somebody\'s place comes from their POSITION — '
          + 'that is what approvals and payroll route through. Move them on the Positions screen instead. '
          + 'Placements are for the other structures: cost centres, WHS zones, reporting.');
      }
      const r = await c.query(
        `INSERT INTO property.org_placement (structure_id, org_unit_id, employee_id, portion, start_date, end_date, note, created_by)
         VALUES ($1,$2,$3,$4,COALESCE($5::date, CURRENT_DATE),$6::date,$7,$8) RETURNING id`,
        [unit.structure_id, dto.orgUnitId, dto.employeeId, portion, dto.startDate || null, dto.endDate || null, dto.note || null, user]);

      /* HOW MUCH OF THIS PERSON IS NOW PLACED IN THIS STRUCTURE. Reported, not
         refused: a council mid-restructure genuinely has somebody at 1.4 for a
         fortnight, and refusing the row would make them record nothing rather
         than something slightly wrong. */
      const [sum] = (await c.query(
        `SELECT COALESCE(sum(portion),0)::numeric AS total FROM property.org_placement
          WHERE structure_id=$1 AND employee_id=$2 AND (end_date IS NULL OR end_date >= CURRENT_DATE)`,
        [unit.structure_id, dto.employeeId])).rows;
      const total = Math.round(Number(sum.total) * 100) / 100;
      return {
        id: r.rows[0].id, placedPortion: total,
        warning: total > 1.0001
          ? `This person is now placed at ${total} of one person across this structure, which is more than all of them. That is allowed — a restructure genuinely looks like this for a fortnight — but it will overstate this structure's numbers until it is tidied.`
          : total < 0.9999
            ? `This person is placed at ${total} of one person in this structure, so ${Math.round((1 - total) * 100)}% of them sits in no unit of it.`
            : null,
      };
    });
  }

  async unplace(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.org_placement WHERE id=$1 RETURNING id`, [id]);
      if (!r.rowCount) throw new NotFoundException('That placement is not there — it may already have been removed.');
      return { ok: true };
    });
  }

  /** Everybody in one structure, so a reporting officer can check it. */
  placements(council: string, structureId: string) {
    return this.tenant.query(council,
      `SELECT pl.id, pl.employee_id AS "employeeId",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName",
              e.employee_number AS "employeeNumber",
              pl.org_unit_id AS "orgUnitId", u.name AS "orgUnitName", u.code AS "orgUnitCode",
              pl.portion::numeric, pl.start_date AS "startDate", pl.end_date AS "endDate", pl.note
         FROM property.org_placement pl
         JOIN property.employee e ON e.id = pl.employee_id
         JOIN property.org_unit u ON u.id = pl.org_unit_id
        WHERE pl.structure_id = $1
        ORDER BY u.sort_order, u.name, e.last_name, e.first_name`, [structureId]);
  }

  /* ---- Build 53 (Changes v16): which structure each workflow follows -------------
     Service Requests (routing, escalation and visibility) and every kind of
     approval (requisitions, purchase orders, leave, budget reviews and the rest).
     Not chosen means the operational structure. */
  async usage(council: string) {
    const op = (await this.tenant.query<any>(council, `SELECT property.operational_structure() AS id`))[0]?.id || null;
    const sr = (await this.tenant.query<any>(council, `SELECT structure_id AS id FROM property.workflow_structure WHERE area='service_requests'`).catch(() => [] as any[]))[0]?.id || null;
    const kinds = await this.tenant.query<any>(council, `SELECT code, label, structure_id AS "structureId", is_active AS "isActive" FROM property.approval_kind ORDER BY is_system DESC, label`);
    return {
      operationalId: op,
      areas: [
        { key: 'service_requests', label: 'Service Requests', detail: 'Which unit a request type belongs to (from its Responsible Officer or team), escalation to that unit\'s manager and above, and who sees which requests when visibility follows the structure.', structureId: sr },
        ...kinds.filter((k: any) => k.isActive !== false).map((k: any) => ({ key: `approval:${k.code}`, label: `Approvals: ${k.label}`, detail: 'Who approves: the requester\'s manager in this structure, then up it, by purchase limit where the kind uses one.', structureId: k.structureId || null })),
      ],
    };
  }
  async saveUsage(council: string, user: string | null, dto: any) {
    const key = String(dto?.key || '');
    const sid = dto?.structureId ? String(dto.structureId) : null;
    await this.tenant.withUser(council, user, async (c) => {
      if (sid && !(await c.query(`SELECT 1 FROM property.org_structure WHERE id::text=$1 AND is_active`, [sid])).rowCount) throw new BadRequestException('Choose a structure that is in use.');
      if (key === 'service_requests') {
        await c.query(`INSERT INTO property.workflow_structure (area, structure_id, updated_by, updated_at) VALUES ('service_requests', $1, $2, now())
                       ON CONFLICT (area) DO UPDATE SET structure_id=EXCLUDED.structure_id, updated_by=EXCLUDED.updated_by, updated_at=now()`, [sid, user]);
        await c.query(`SELECT property.sr_refresh_structure_units()`);
      } else if (key.startsWith('approval:')) {
        const r = await c.query(`UPDATE property.approval_kind SET structure_id=$2, updated_by=$3, updated_at=now() WHERE code=$1`, [key.slice(9), sid, user]);
        if (!r.rowCount) throw new BadRequestException('There is no such kind of approval.');
      } else throw new BadRequestException('Choose a workflow.');
    });
    return this.usage(council);
  }
}

import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * INTEGRATED PLANNING AND REPORTING (the Market Leadership Requirements, ML-26;
 * migration 0470)
 *
 * The Community Strategic Plan says what the community wants (outcomes) and
 * how the council will contribute (strategies). The Delivery Program, for the
 * council's term, says what the council will do (principal activities), each
 * serving a strategy. The Operational Plan, each year, says the actions, each
 * under a principal activity, with an owner, a due date, a budget and measures.
 *
 * The chain is enforced: an action can only sit under a principal activity, an
 * activity under a strategy, a strategy under an outcome, so every action in
 * the year can be traced up to the outcome it serves, which is the question the
 * six-monthly progress report and the annual report have to answer.
 *
 * Progress is written per reporting period. A closed period is the record that
 * went to the council, and nothing in it changes afterwards.
 *
 * In Victoria the same tree holds the Council Plan (strategic objectives and
 * strategies) and a measure can carry its LGPRF indicator code.
 * ===========================================================================*/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const D = /^\d{4}-\d{2}-\d{2}$/;
const ABOVE: Record<string, string | null> = { outcome: null, strategy: 'outcome', activity: 'strategy', action: 'activity' };
const LEVEL_NAME: Record<string, string> = { outcome: 'an outcome', strategy: 'a strategy', activity: 'a principal activity', action: 'an action' };
const PLAN_LEVELS: Record<string, string[]> = { csp: ['outcome', 'strategy'], council_plan: ['outcome', 'strategy'], delivery: ['activity'], operational: ['action'] };
const STATUS = ['not_started', 'on_track', 'at_risk', 'behind', 'completed', 'deferred', 'discontinued'];
const STATUS_LABEL: Record<string, string> = { not_started: 'Not started', on_track: 'On track', at_risk: 'At risk', behind: 'Behind', completed: 'Completed', deferred: 'Deferred', discontinued: 'Discontinued' };
const txt = (v: any, n = 500) => String(v ?? '').trim().slice(0, n) || null;
const num = (v: any): number | null => { if (v == null || String(v).trim() === '') return null; const n = Number(String(v).replace(/[$,\s%]/g, '')); return Number.isFinite(n) ? n : null; };
const cell = (v: any) => { const t = v == null ? '' : String(v); return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

@Injectable()
export class IprService {
  constructor(private readonly tenant: TenantService) {}

  private id(v: string, what: string) { if (!UUID.test(String(v || ''))) throw new BadRequestException(`That is not ${what} id.`); return v; }

  // ---- Plans --------------------------------------------------------------
  plans(council: string) {
    return this.tenant.query(council,
      `SELECT p.id, p.kind, p.title, p.starts_year AS "startsYear", p.ends_year AS "endsYear", p.status, p.adopted_on::text AS "adoptedOn", p.adopted_resolution AS "adoptedResolution",
              (SELECT count(*)::int FROM property.ipr_item i WHERE i.plan_id = p.id) AS items
         FROM property.ipr_plan p ORDER BY array_position(ARRAY['csp','council_plan','delivery','operational'], p.kind), p.starts_year DESC`);
  }

  async savePlan(council: string, user: string | null, b: any) {
    const kind = String(b?.kind || '');
    if (!PLAN_LEVELS[kind]) throw new BadRequestException('Choose the kind of plan: Community Strategic Plan, Council Plan, Delivery Program or Operational Plan.');
    const title = txt(b?.title, 200);
    if (!title) throw new BadRequestException('Give the plan a title.');
    const sy = Math.floor(Number(b?.startsYear)), ey = Math.floor(Number(b?.endsYear ?? b?.startsYear));
    if (!(sy >= 2000 && sy <= 2100) || !(ey >= sy && ey <= 2100)) throw new BadRequestException('Give the first and last financial years the plan covers, for example 2025 to 2035.');
    const status = ['draft', 'exhibited', 'adopted', 'superseded'].includes(b?.status) ? b.status : 'draft';
    if (status === 'adopted' && !D.test(String(b?.adoptedOn || ''))) throw new BadRequestException('An adopted plan needs the date the council adopted it.');
    return this.tenant.withUser(council, user, async (c) => {
      if (b?.id) {
        this.id(b.id, 'a plan');
        const r = await c.query(`UPDATE property.ipr_plan SET kind=$2, title=$3, starts_year=$4, ends_year=$5, status=$6, adopted_on=$7, adopted_resolution=$8, updated_at=now() WHERE id=$1`,
          [b.id, kind, title, sy, ey, status, D.test(String(b?.adoptedOn || '')) ? b.adoptedOn : null, txt(b?.adoptedResolution, 120)]);
        if (!r.rowCount) throw new NotFoundException('There is no such plan.');
        return { id: b.id };
      }
      const r = await c.query(`INSERT INTO property.ipr_plan (kind, title, starts_year, ends_year, status, adopted_on, adopted_resolution, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [kind, title, sy, ey, status, D.test(String(b?.adoptedOn || '')) ? b.adoptedOn : null, txt(b?.adoptedResolution, 120), user]);
      return { id: r.rows[0].id };
    });
  }

  /** A plan with its whole tree, each item's measures and its latest progress. */
  async plan(council: string, id: string) {
    this.id(id, 'a plan');
    const [p] = await this.tenant.query<any>(council, `SELECT id, kind, title, starts_year AS "startsYear", ends_year AS "endsYear", status, adopted_on::text AS "adoptedOn", adopted_resolution AS "adoptedResolution" FROM property.ipr_plan WHERE id=$1`, [id]);
    if (!p) throw new NotFoundException('There is no such plan.');
    const items = await this.tenant.query<any>(council,
      `SELECT i.id, i.parent_id AS "parentId", i.level, i.code, i.title, i.description, i.responsible_position AS "responsiblePosition", i.due_on::text AS "dueOn", i.budget,
              par.code AS "parentCode", par.title AS "parentTitle",
              (SELECT row_to_json(x) FROM (SELECT g.status, g.percent_complete AS "percentComplete", g.comment, pe.label AS period FROM property.ipr_progress g JOIN property.ipr_period pe ON pe.id = g.period_id
                 WHERE g.item_id = i.id ORDER BY pe.ends_on DESC LIMIT 1) x) AS latest
         FROM property.ipr_item i LEFT JOIN property.ipr_item par ON par.id = i.parent_id WHERE i.plan_id=$1 ORDER BY i.sort_order, i.code`, [id]);
    const measures = await this.tenant.query<any>(council,
      `SELECT m.id, m.item_id AS "itemId", m.name, m.unit, m.target, m.direction, m.lgprf_code AS "lgprfCode" FROM property.ipr_measure m JOIN property.ipr_item i ON i.id = m.item_id WHERE i.plan_id=$1 ORDER BY m.created_at`, [id]);
    const periods = await this.tenant.query<any>(council,
      `SELECT id, label, kind, starts_on::text AS "startsOn", ends_on::text AS "endsOn", closed_at AS "closedAt" FROM property.ipr_period WHERE plan_id=$1 ORDER BY starts_on`, [id]);
    return { ...p, levels: PLAN_LEVELS[p.kind], items: items.map((i) => ({ ...i, budget: i.budget == null ? null : r2(i.budget), measures: measures.filter((m) => m.itemId === i.id).map((m) => ({ ...m, target: m.target == null ? null : r2(m.target) })) })), periods };
  }

  /** What an item at a level may sit under: the level above, in any plan. */
  async parentChoices(council: string, level: string) {
    const above = ABOVE[level];
    if (above === undefined) throw new BadRequestException('There is no such level.');
    if (!above) return [];
    return this.tenant.query(council,
      `SELECT i.id, i.code, i.title, p.title AS plan FROM property.ipr_item i JOIN property.ipr_plan p ON p.id = i.plan_id WHERE i.level=$1 AND p.status <> 'superseded' ORDER BY p.starts_year DESC, i.code`, [above]);
  }

  // ---- Items --------------------------------------------------------------
  async saveItem(council: string, user: string | null, planId: string, b: any) {
    this.id(planId, 'a plan');
    const [p] = await this.tenant.query<any>(council, `SELECT kind, status FROM property.ipr_plan WHERE id=$1`, [planId]);
    if (!p) throw new NotFoundException('There is no such plan.');
    const level = String(b?.level || '');
    if (!PLAN_LEVELS[p.kind].includes(level)) {
      throw new BadRequestException(`A ${p.kind === 'operational' ? 'Operational Plan holds actions' : p.kind === 'delivery' ? 'Delivery Program holds principal activities' : 'strategic plan holds outcomes and strategies'}, not ${LEVEL_NAME[level] || 'that'}.`);
    }
    const code = txt(b?.code, 20), title = txt(b?.title, 300);
    if (!code || !title) throw new BadRequestException('Give it a code (for example 1.2.3) and a title.');
    const above = ABOVE[level];
    let parentId: string | null = null;
    if (above) {
      if (!b?.parentId) throw new BadRequestException(`${LEVEL_NAME[level].charAt(0).toUpperCase()}${LEVEL_NAME[level].slice(1)} sits under ${LEVEL_NAME[above]}. Choose it, so the ${level} can be traced to the outcome it serves.`);
      this.id(b.parentId, 'a parent');
      const [par] = await this.tenant.query<any>(council, `SELECT level FROM property.ipr_item WHERE id=$1`, [b.parentId]);
      if (!par) throw new NotFoundException('The item it sits under does not exist.');
      if (par.level !== above) throw new BadRequestException(`${LEVEL_NAME[level].charAt(0).toUpperCase()}${LEVEL_NAME[level].slice(1)} sits under ${LEVEL_NAME[above]}, not under ${LEVEL_NAME[par.level]}.`);
      parentId = b.parentId;
    }
    const due = D.test(String(b?.dueOn || '')) ? b.dueOn : null;
    const budget = num(b?.budget);
    if (budget != null && budget < 0) throw new BadRequestException('A budget cannot be negative.');
    return this.tenant.withUser(council, user, async (c) => {
      try {
        if (b?.id) {
          this.id(b.id, 'an item');
          if (parentId === b.id) throw new BadRequestException('An item cannot sit under itself.');
          const r = await c.query(`UPDATE property.ipr_item SET parent_id=$3, level=$4, code=$5, title=$6, description=$7, responsible_position=$8, due_on=$9, budget=$10, sort_order=COALESCE($11, sort_order), updated_at=now() WHERE id=$1 AND plan_id=$2`,
            [b.id, planId, parentId, level, code, title, txt(b?.description, 4000), txt(b?.responsiblePosition, 120), due, budget, num(b?.sortOrder)]);
          if (!r.rowCount) throw new NotFoundException('That item is not in this plan.');
          return { id: b.id };
        }
        const r = await c.query(`INSERT INTO property.ipr_item (plan_id, parent_id, level, code, title, description, responsible_position, due_on, budget, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10,0)) RETURNING id`,
          [planId, parentId, level, code, title, txt(b?.description, 4000), txt(b?.responsiblePosition, 120), due, budget, num(b?.sortOrder)]);
        return { id: r.rows[0].id };
      } catch (e: any) {
        if (e?.code === '23505') throw new ConflictException(`Code ${code} is already used in this plan.`);
        throw e;
      }
    });
  }

  async deleteItem(council: string, user: string | null, id: string) {
    this.id(id, 'an item');
    const [kids] = await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.ipr_item WHERE parent_id=$1`, [id]);
    if (kids?.n) throw new ConflictException(`${kids.n} item(s) sit under this one. Move or remove them first.`);
    const [rep] = await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.ipr_progress WHERE item_id=$1`, [id]);
    if (rep?.n) throw new ConflictException('Progress has been reported against this item, so it is kept. Report it as discontinued instead.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(`DELETE FROM property.ipr_item WHERE id=$1`, [id]));
    if (!r.rowCount) throw new NotFoundException('There is no such item.');
    return { id, deleted: true };
  }

  // ---- Measures -----------------------------------------------------------
  async saveMeasure(council: string, user: string | null, itemId: string, b: any) {
    this.id(itemId, 'an item');
    const name = txt(b?.name, 200);
    if (!name) throw new BadRequestException('Name the measure.');
    const direction = ['at_least', 'at_most', 'exactly'].includes(b?.direction) ? b.direction : 'at_least';
    return this.tenant.withUser(council, user, async (c) => {
      if (!(await c.query(`SELECT 1 FROM property.ipr_item WHERE id=$1`, [itemId])).rowCount) throw new NotFoundException('There is no such item.');
      if (b?.id) {
        const r = await c.query(`UPDATE property.ipr_measure SET name=$3, unit=$4, target=$5, direction=$6, lgprf_code=$7 WHERE id=$1 AND item_id=$2`, [b.id, itemId, name, txt(b?.unit, 30), num(b?.target), direction, txt(b?.lgprfCode, 20)]);
        if (!r.rowCount) throw new NotFoundException('That measure is not on this item.');
        return { id: b.id };
      }
      return { id: (await c.query(`INSERT INTO property.ipr_measure (item_id, name, unit, target, direction, lgprf_code) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [itemId, name, txt(b?.unit, 30), num(b?.target), direction, txt(b?.lgprfCode, 20)])).rows[0].id };
    });
  }

  // ---- Periods and progress -------------------------------------------------
  async savePeriod(council: string, user: string | null, planId: string, b: any) {
    this.id(planId, 'a plan');
    const label = txt(b?.label, 80);
    if (!label) throw new BadRequestException('Name the period, for example "July to December 2026".');
    if (!D.test(String(b?.startsOn || '')) || !D.test(String(b?.endsOn || '')) || b.endsOn < b.startsOn) throw new BadRequestException('Give the first and last day of the period.');
    const kind = ['quarterly', 'six_monthly', 'annual'].includes(b?.kind) ? b.kind : 'six_monthly';
    try {
      return await this.tenant.withUser(council, user, async (c) => ({ id: (await c.query(`INSERT INTO property.ipr_period (plan_id, label, kind, starts_on, ends_on) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [planId, label, kind, b.startsOn, b.endsOn])).rows[0].id }));
    } catch (e: any) {
      if (e?.code === '23505') throw new ConflictException(`There is already a period called "${label}".`);
      if (e?.code === '23503') throw new NotFoundException('There is no such plan.');
      throw e;
    }
  }

  private async openPeriod(c: any, periodId: string) {
    this.id(periodId, 'a period');
    const pe = (await c.query(`SELECT id, plan_id, label, closed_at FROM property.ipr_period WHERE id=$1 FOR UPDATE`, [periodId])).rows[0];
    if (!pe) throw new NotFoundException('There is no such period.');
    if (pe.closed_at) throw new ConflictException(`${pe.label} is closed: it is the record that went to the council, so it does not change.`);
    return pe;
  }

  async saveProgress(council: string, user: string | null, periodId: string, itemId: string, b: any) {
    this.id(itemId, 'an item');
    const status = String(b?.status || '');
    if (!STATUS.includes(status)) throw new BadRequestException(`Choose a status: ${STATUS.map((s) => STATUS_LABEL[s]).join(', ')}.`);
    let pct = num(b?.percentComplete);
    if (status === 'completed') pct = 100;
    if (pct != null && !(pct >= 0 && pct <= 100)) throw new BadRequestException('Per cent complete is between 0 and 100.');
    const comment = txt(b?.comment, 4000);
    if (['at_risk', 'behind', 'deferred', 'discontinued'].includes(status) && !comment) throw new BadRequestException(`Say why it is ${STATUS_LABEL[status].toLowerCase()}: the council reads the reason, not just the colour.`);
    return this.tenant.withUser(council, user, async (c) => {
      const pe = await this.openPeriod(c, periodId);
      if (!(await c.query(`SELECT 1 FROM property.ipr_item WHERE id=$1`, [itemId])).rowCount) throw new NotFoundException('There is no such item.');
      await c.query(`INSERT INTO property.ipr_progress (period_id, item_id, status, percent_complete, comment, updated_by) VALUES ($1,$2,$3,$4,$5,$6)
                     ON CONFLICT (period_id, item_id) DO UPDATE SET status=EXCLUDED.status, percent_complete=EXCLUDED.percent_complete, comment=EXCLUDED.comment, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [pe.id, itemId, status, pct == null ? null : Math.round(pct), comment, user]);
      return { periodId, itemId, status, percentComplete: pct == null ? null : Math.round(pct) };
    });
  }

  async saveActual(council: string, user: string | null, periodId: string, measureId: string, b: any) {
    this.id(measureId, 'a measure');
    const actual = num(b?.actual);
    if (actual == null) throw new BadRequestException('Enter the result for the period.');
    return this.tenant.withUser(council, user, async (c) => {
      const pe = await this.openPeriod(c, periodId);
      if (!(await c.query(`SELECT 1 FROM property.ipr_measure WHERE id=$1`, [measureId])).rowCount) throw new NotFoundException('There is no such measure.');
      await c.query(`INSERT INTO property.ipr_measure_actual (period_id, measure_id, actual, comment, updated_by) VALUES ($1,$2,$3,$4,$5)
                     ON CONFLICT (period_id, measure_id) DO UPDATE SET actual=EXCLUDED.actual, comment=EXCLUDED.comment, updated_by=EXCLUDED.updated_by, updated_at=now()`, [pe.id, measureId, actual, txt(b?.comment, 2000), user]);
      return { periodId, measureId, actual };
    });
  }

  async closePeriod(council: string, user: string | null, periodId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const pe = await this.openPeriod(c, periodId);
      const missing = (await c.query(
        `SELECT count(*)::int AS n FROM property.ipr_item i WHERE i.plan_id=$1 AND i.level IN ('action','activity')
            AND NOT EXISTS (SELECT 1 FROM property.ipr_progress g WHERE g.item_id=i.id AND g.period_id=$2)`, [pe.plan_id, pe.id])).rows[0].n;
      if (missing) throw new ConflictException(`${missing} action(s) have no progress for ${pe.label}. Report each one (Not started is a status) before closing the period.`);
      await c.query(`UPDATE property.ipr_period SET closed_at=now(), closed_by=$2 WHERE id=$1`, [pe.id, user]);
      return { id: pe.id, closed: true };
    });
  }

  /**
   * The progress report for a period: every action and principal activity,
   * traced to its strategy and outcome, with its status, per cent complete, the
   * officer's comment and each measure's target and result. `format=csv` gives
   * the same rows as a spreadsheet for the business paper.
   */
  async report(council: string, planId: string, periodId: string, format?: string) {
    this.id(planId, 'a plan'); this.id(periodId, 'a period');
    const [pe] = await this.tenant.query<any>(council, `SELECT p.title, pe.label, pe.kind, pe.starts_on::text AS "startsOn", pe.ends_on::text AS "endsOn", pe.closed_at AS "closedAt" FROM property.ipr_period pe JOIN property.ipr_plan p ON p.id=pe.plan_id WHERE pe.id=$1 AND pe.plan_id=$2`, [periodId, planId]);
    if (!pe) throw new NotFoundException('That period is not in this plan.');
    const rows = await this.tenant.query<any>(council,
      `WITH RECURSIVE up AS (
         SELECT i.id AS item_id, i.id, i.parent_id, i.level, i.code, i.title FROM property.ipr_item i WHERE i.plan_id=$1 AND i.level IN ('action','activity')
         UNION ALL SELECT up.item_id, p.id, p.parent_id, p.level, p.code, p.title FROM up JOIN property.ipr_item p ON p.id = up.parent_id)
       SELECT i.id, i.level, i.code, i.title, i.responsible_position AS owner, i.due_on::text AS "dueOn", i.budget,
              (SELECT code || ' ' || title FROM up WHERE up.item_id=i.id AND up.level='outcome' LIMIT 1) AS outcome,
              (SELECT code || ' ' || title FROM up WHERE up.item_id=i.id AND up.level='strategy' LIMIT 1) AS strategy,
              (SELECT code || ' ' || title FROM up WHERE up.item_id=i.id AND up.level='activity' AND up.id <> i.id LIMIT 1) AS activity,
              g.status, g.percent_complete AS "percentComplete", g.comment
         FROM property.ipr_item i LEFT JOIN property.ipr_progress g ON g.item_id=i.id AND g.period_id=$2
        WHERE i.plan_id=$1 AND i.level IN ('action','activity') ORDER BY i.sort_order, i.code`, [planId, periodId]);
    const ms = await this.tenant.query<any>(council,
      `SELECT m.id, m.item_id AS "itemId", m.name, m.unit, m.target, m.direction, m.lgprf_code AS "lgprfCode", a.actual
         FROM property.ipr_measure m JOIN property.ipr_item i ON i.id=m.item_id LEFT JOIN property.ipr_measure_actual a ON a.measure_id=m.id AND a.period_id=$2
        WHERE i.plan_id=$1 ORDER BY m.created_at`, [planId, periodId]);
    const met = (m: any) => (m.actual == null || m.target == null ? null : m.direction === 'at_most' ? Number(m.actual) <= Number(m.target) : m.direction === 'exactly' ? Number(m.actual) === Number(m.target) : Number(m.actual) >= Number(m.target));
    const out = rows.map((r) => ({ ...r, budget: r.budget == null ? null : r2(r.budget), statusLabel: r.status ? STATUS_LABEL[r.status] : 'Not reported',
      measures: ms.filter((m) => m.itemId === r.id).map((m) => ({ ...m, target: m.target == null ? null : r2(m.target), actual: m.actual == null ? null : r2(m.actual), met: met(m) })) }));
    const summary: Record<string, number> = { not_reported: 0 };
    for (const s of STATUS) summary[s] = 0;
    for (const r of out) summary[r.status || 'not_reported']++;
    const allM = out.flatMap((r) => r.measures);
    const result = { plan: pe.title, period: pe.label, kind: pe.kind, startsOn: pe.startsOn, endsOn: pe.endsOn, closed: !!pe.closedAt, summary,
      measuresMet: allM.filter((m) => m.met === true).length, measuresNotMet: allM.filter((m) => m.met === false).length, measuresNotReported: allM.filter((m) => m.met === null).length, rows: out };
    if (format !== 'csv') return result;
    const head = ['Outcome', 'Strategy', 'Principal activity', 'Code', 'Action', 'Responsible', 'Due', 'Budget', 'Status', 'Per cent complete', 'Comment', 'Measure', 'Target', 'Result', 'Met'];
    const lines = [head.map(cell).join(',')];
    for (const r of out) {
      const base = [r.outcome, r.strategy, r.level === 'action' ? r.activity : '', r.code, r.title, r.owner, r.dueOn, r.budget, r.statusLabel, r.percentComplete, r.comment];
      if (!r.measures.length) lines.push([...base, '', '', '', ''].map(cell).join(','));
      for (const m of r.measures) lines.push([...base, `${m.name}${m.unit ? ` (${m.unit})` : ''}`, m.target, m.actual, m.met == null ? '' : m.met ? 'Yes' : 'No'].map(cell).join(','));
    }
    return { fileName: `progress-${pe.label.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}.csv`, csv: lines.join('\r\n') + '\r\n', rows: out.length };
  }
}

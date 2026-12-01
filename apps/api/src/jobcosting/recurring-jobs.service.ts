import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { JobCostingService } from './jobcosting.service';

/* =============================================================================
 * RECURRING AND ROUTINE WORK (WP12.11, WP12.12; migration 0421)
 *
 * A schedule raises each occurrence of routine work as its own job, or as a
 * work order under a standing job, the given number of days before it falls
 * due, through the same saveJob every other job goes through (so the job
 * type's coding and the capital-only rule apply). An occurrence is raised once:
 * the (schedule, due date) pair is the key. Raised on the nightly pass and on
 * demand.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const FREQ = ['weekly', 'fortnightly', 'monthly', 'quarterly', 'half_yearly', 'annually', 'days'];
const day = (v: any) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);

export function nextDue(from: string, frequency: string, intervalDays?: number | null): string {
  const d = new Date(from + 'T00:00:00Z');
  const addMonths = (m: number) => { const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + m, 1)); const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); t.setUTCDate(Math.min(d.getUTCDate(), last)); return t; };
  const addDays = (n: number) => new Date(d.getTime() + n * 86400000);
  const out = frequency === 'weekly' ? addDays(7) : frequency === 'fortnightly' ? addDays(14) : frequency === 'monthly' ? addMonths(1)
    : frequency === 'quarterly' ? addMonths(3) : frequency === 'half_yearly' ? addMonths(6) : frequency === 'annually' ? addMonths(12) : addDays(Number(intervalDays || 1));
  return out.toISOString().slice(0, 10);
}

@Injectable()
export class RecurringJobsService implements OnApplicationBootstrap {
  private readonly log = new Logger(RecurringJobsService.name);
  private readonly swept = new Map<string, string>();
  constructor(private readonly tenant: TenantService, private readonly jobs: JobCostingService, private readonly maintenance: MaintenanceService) {}

  onApplicationBootstrap(): void {
    this.maintenance.onCouncilTick('jobs.recurring', async (council) => {
      const today = new Date().toISOString().slice(0, 10);
      if (this.swept.get(council) === today) return;
      this.swept.set(council, today);
      await this.generate(council, null).catch((e) => this.log.warn(`Recurring jobs for ${council}: ${e?.message || e}`));
    });
  }

  async list(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT s.id, s.name, s.description, s.parent_job_id AS "parentJobId", pj.job_number AS "parentJobNumber", s.job_type_id AS "jobTypeId", jt.name AS "jobType",
              s.cost_centre_id AS "costCentreId", s.asset_id AS "assetId", s.property_id AS "propertyId", s.frequency, s.interval_days AS "intervalDays",
              s.next_due AS "nextDue", s.lead_days AS "leadDays", s.duration_days AS "durationDays", s.assigned_to AS "assignedTo", s.ends_on AS "endsOn", s.is_active AS "isActive",
              (SELECT count(*)::int FROM property.job_schedule_occurrence o WHERE o.schedule_id=s.id) AS raised,
              (SELECT max(o.due_date) FROM property.job_schedule_occurrence o WHERE o.schedule_id=s.id) AS "lastRaisedFor"
         FROM property.job_schedule s LEFT JOIN property.job pj ON pj.id=s.parent_job_id LEFT JOIN property.job_type jt ON jt.id=s.job_type_id
        ORDER BY s.is_active DESC, s.next_due, s.name`);
    return rows.map((r) => ({ ...r, nextDue: day(r.nextDue), endsOn: day(r.endsOn), lastRaisedFor: day(r.lastRaisedFor) }));
  }

  async occurrences(council: string, id: string) {
    return (await this.tenant.query<any>(council,
      `SELECT o.due_date AS "dueDate", o.raised_at AS "raisedAt", j.id AS "jobId", j.job_number AS "jobNumber", j.name, j.status
         FROM property.job_schedule_occurrence o LEFT JOIN property.job j ON j.id=o.job_id WHERE o.schedule_id=$1 ORDER BY o.due_date DESC`, [id]))
      .map((r: any) => ({ ...r, dueDate: day(r.dueDate) }));
  }

  async save(council: string, user: string | null, dto: any) {
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('Give the routine work a name, for example "Mowing, Memorial Park".');
    if (!FREQ.includes(dto?.frequency)) throw new BadRequestException('Say how often it falls due: weekly, fortnightly, monthly, quarterly, half yearly, annually, or every so many days.');
    if (dto.frequency === 'days' && !(Number(dto.intervalDays) >= 1)) throw new BadRequestException('Say every how many days.');
    if (!D.test(dto?.nextDue || '')) throw new BadRequestException('Give the date the next occurrence falls due.');
    if (dto.endsOn && !D.test(dto.endsOn)) throw new BadRequestException('The end is a date.');
    const lead = dto.leadDays == null || dto.leadDays === '' ? 7 : Number(dto.leadDays);
    const dur = dto.durationDays == null || dto.durationDays === '' ? 0 : Number(dto.durationDays);
    if (!(lead >= 0 && lead <= 365) || !(dur >= 0 && dur <= 365)) throw new BadRequestException('Days ahead and days to complete are between 0 and 365.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.parentJobId) {
        const [p] = (await c.query(`SELECT level, status FROM property.job WHERE id=$1`, [dto.parentJobId])).rows;
        if (!p) throw new NotFoundException('That standing job is not there.');
        if (p.level !== 'job') throw new BadRequestException('Occurrences are raised as work orders under a job; choose a job, not a work order.');
      }
      const p = [name, dto.description || null, dto.parentJobId || null, dto.jobTypeId || null, dto.costCentreId || null, dto.accountId || null, dto.assetId || null, dto.propertyId || null,
        dto.frequency, dto.frequency === 'days' ? Number(dto.intervalDays) : null, dto.nextDue, lead, dur, dto.assignedTo || null, dto.endsOn || null, dto.isActive !== false];
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.job_schedule SET name=$2, description=$3, parent_job_id=$4, job_type_id=$5, cost_centre_id=$6, account_id=$7, asset_id=$8, property_id=$9,
                  frequency=$10, interval_days=$11, next_due=$12, lead_days=$13, duration_days=$14, assigned_to=$15, ends_on=$16, is_active=$17, updated_at=now() WHERE id=$1 RETURNING id`, [dto.id, ...p]);
        if (!r.rowCount) throw new NotFoundException('That schedule is not there.');
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.job_schedule (name, description, parent_job_id, job_type_id, cost_centre_id, account_id, asset_id, property_id, frequency, interval_days, next_due, lead_days, duration_days, assigned_to, ends_on, is_active, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`, [...p, user]);
      return { id: r.rows[0].id };
    });
  }

  async setActive(council: string, user: string | null, id: string, active: boolean) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.job_schedule SET is_active=$2, updated_at=now() WHERE id=$1 RETURNING id`, [id, active]);
      if (!r.rowCount) throw new NotFoundException('That schedule is not there.');
      return { id, isActive: active };
    });
  }

  /** Raise every occurrence now within its lead time, for every active
   *  schedule (or one), catching up at most 24 per schedule in a pass. */
  async generate(council: string, user: string | null, scheduleId: string | null = null, asAt: string | null = null) {
    const today = asAt && D.test(asAt) ? asAt : new Date().toISOString().slice(0, 10);
    const due = await this.tenant.query<any>(council,
      `SELECT * FROM property.job_schedule WHERE is_active AND ($1::uuid IS NULL OR id=$1::uuid)
          AND next_due - lead_days <= $2::date AND (ends_on IS NULL OR next_due <= ends_on) ORDER BY next_due`, [scheduleId, today]);
    const raised: any[] = [];
    for (const s of due) {
      let next = day(s.next_due)!;
      for (let i = 0; i < 24; i++) {
        const leadStart = new Date(Date.parse(next) - Number(s.lead_days) * 86400000).toISOString().slice(0, 10);
        if (leadStart > today) break;
        if (s.ends_on && next > day(s.ends_on)!) break;
        const exists = (await this.tenant.query<any>(council, `SELECT 1 FROM property.job_schedule_occurrence WHERE schedule_id=$1 AND due_date=$2`, [s.id, next])).length;
        if (!exists) {
          const target = new Date(Date.parse(next) + Number(s.duration_days) * 86400000).toISOString().slice(0, 10);
          const job: any = await this.jobs.saveJob(council, user, {
            name: `${s.name}, due ${next}`, description: [s.description, s.assigned_to ? `Assigned to ${s.assigned_to}.` : null, 'Raised from a recurring schedule.'].filter(Boolean).join(' '),
            level: s.parent_job_id ? 'work_order' : 'job', parentId: s.parent_job_id || null, jobTypeId: s.job_type_id || null, costCentreId: s.cost_centre_id || null,
            accountId: s.account_id || null, assetId: s.asset_id || null, propertyId: s.property_id || null, startDate: next, targetDate: target,
          });
          await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.job_schedule_occurrence (schedule_id, due_date, job_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [s.id, next, job.id]));
          raised.push({ scheduleId: s.id, schedule: s.name, dueDate: next, jobId: job.id, jobNumber: job.jobNumber || null });
        }
        next = nextDue(next, s.frequency, s.interval_days);
      }
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.job_schedule SET next_due=$2, updated_at=now() WHERE id=$1`, [s.id, next]));
    }
    return { asAt: today, raised };
  }
}

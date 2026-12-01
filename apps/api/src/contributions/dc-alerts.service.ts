import { BadRequestException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { EmailService } from '../email/email.service';
import { DcInsightService } from './dc-insight.service';
import { round2, ymd, todayYmd, isUuid, fyBounds, money, esc } from './dc-common';

/* =============================================================================
 * COMPLIANCE ALERTS AND THE WORKLIST (BTC-SPEC-DC-01: DC-14).
 *
 * Six things in contributions fall due without anybody being told:
 *
 *   obligation_due      a planning agreement obligation is due or overdue
 *   security_expiring   a bank guarantee or bond is about to expire
 *   funds_held          money has been held longer than the plan expected
 *   works_behind        a work is behind the year its plan programmed it for
 *   levy_overdue        a levy is unpaid past the date its trigger set
 *   statement_due       the Annual Statement of Contributions is due
 *
 * Each is a setting the council owns: on or off, how many days ahead it appears,
 * whether it emails, and who it goes to when the record names nobody. The
 * worklist is computed when it is read, so an item appears on the day its lead
 * time is reached and disappears when the thing is dealt with.
 *
 * ONE EMAIL, ONCE. The daily sweep writes a row for every email per alert, per
 * record, per due date, behind a unique key, so the same officer is not told the
 * same thing every morning. A message the council's email settings withheld is
 * tried again the next day; one that was sent is never sent again. Email stays
 * off for every alert until the council turns it on.
 * ===========================================================================*/

export const ALERTS: Record<string, { label: string; what: string }> = {
  obligation_due: { label: 'Agreement obligation due', what: 'A planning agreement obligation falls due within the lead time, or is overdue.' },
  security_expiring: { label: 'Security expiring', what: 'A bank guarantee, bond or insurance bond expires within the lead time.' },
  funds_held: { label: 'Contributions held beyond the plan timeframe', what: 'A plan holds money received longer ago than its expected spend period.' },
  works_behind: { label: 'Works behind schedule', what: 'An open work is programmed for a year that has already started or passed.' },
  levy_overdue: { label: 'Levy overdue past its trigger', what: 'A levy is unpaid the lead time after the date its trigger set.' },
  statement_due: { label: 'Annual statement due', what: 'The Annual Statement of Contributions is due within the lead time.' },
};

@Injectable()
export class DcAlertsService implements OnApplicationBootstrap {
  private readonly log = new Logger(DcAlertsService.name);
  private readonly swept = new Map<string, string>();
  constructor(
    private readonly tenant: TenantService,
    private readonly maintenance: MaintenanceService,
    private readonly email: EmailService,
    private readonly insight: DcInsightService,
  ) {}

  onApplicationBootstrap(): void {
    this.maintenance.onCouncilTick('contributions.alerts', async (council) => {
      const day = todayYmd();
      if (this.swept.get(council) === day) return;
      this.swept.set(council, day);
      await this.sweep(council).catch((e) => this.log.warn(`Contributions alerts for ${council}: ${e?.message || e}`));
    });
  }

  private q<T = any>(council: string, sql: string, p: any[] = []) { return this.tenant.query<T>(council, sql, p); }

  async settings(council: string) {
    const rows = await this.q<any>(council,
      `SELECT s.alert_key AS key, s.is_enabled AS "isEnabled", s.lead_days AS "leadDays", s.send_email AS "sendEmail",
              s.default_officer_id AS "defaultOfficerId", u.display_name AS "defaultOfficer"
         FROM property.contribution_alert_setting s LEFT JOIN platform.app_user u ON u.id=s.default_officer_id`);
    return Object.keys(ALERTS).map((k) => {
      const r = rows.find((x) => x.key === k) || { key: k, isEnabled: true, leadDays: 30, sendEmail: false };
      return { ...r, ...ALERTS[k] };
    });
  }

  async saveSetting(council: string, user: string | null, dto: any) {
    const key = String(dto?.key || '');
    if (!ALERTS[key]) throw new BadRequestException('There is no contributions alert by that name.');
    const lead = Number(dto?.leadDays);
    if (!(lead >= 0 && lead <= 365)) throw new BadRequestException('The lead time is 0 to 365 days.');
    const officer = isUuid(dto?.defaultOfficerId) ? dto.defaultOfficerId : null;
    if (dto?.sendEmail === true && !officer && !['obligation_due', 'security_expiring', 'levy_overdue'].includes(key)) {
      throw new BadRequestException(`"${ALERTS[key].label}" is not about a record with an officer of its own, so it needs an officer to send to. Choose one and switch email on again.`);
    }
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.contribution_alert_setting (alert_key, is_enabled, lead_days, send_email, default_officer_id, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,now())
       ON CONFLICT (alert_key) DO UPDATE SET is_enabled=EXCLUDED.is_enabled, lead_days=EXCLUDED.lead_days, send_email=EXCLUDED.send_email,
         default_officer_id=EXCLUDED.default_officer_id, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [key, dto?.isEnabled !== false, Math.round(lead), dto?.sendEmail === true, officer, user]));
    return this.settings(council);
  }

  /** Everything on the worklist today, grouped by alert. */
  async worklist(council: string) {
    const settings = await this.settings(council);
    const today = todayYmd();
    const out: any[] = [];
    for (const s of settings) {
      if (!s.isEnabled) continue;
      const lead = Number(s.leadDays);
      let items: any[] = [];
      if (s.key === 'obligation_due') {
        items = (await this.q<any>(council,
          `SELECT o.id AS "recordId", o.reference, a.reference AS "agreementReference", o.description, o.due_date AS due,
                  GREATEST(o.value - o.received_amount, 0) AS amount, COALESCE(o.responsible_officer_id, a.responsible_officer_id) AS "officerId", a.id AS "agreementId"
             FROM property.planning_agreement_obligation o JOIN property.planning_agreement a ON a.id=o.agreement_id
            WHERE o.status IN ('not_triggered','due','overdue') AND o.due_date IS NOT NULL AND o.due_date <= current_date + $1::int
              AND a.status NOT IN ('terminated','discharged') ORDER BY o.due_date`, [lead]))
          .map((r) => ({ ...r, title: `${r.reference}: ${r.description}`, detail: `Agreement ${r.agreementReference}`, link: { tab: 'agreements', id: r.agreementId } }));
      } else if (s.key === 'security_expiring') {
        items = (await this.q<any>(council,
          `SELECT s.id AS "recordId", s.security_number AS reference, s.issuer, s.expiry_date AS due, s.held_amount AS amount,
                  COALESCE(s.responsible_officer_id, a.responsible_officer_id) AS "officerId", a.reference AS "agreementReference"
             FROM property.contribution_security s LEFT JOIN property.planning_agreement a ON a.id=s.agreement_id
            WHERE s.status IN ('held','partly_released') AND s.expiry_date IS NOT NULL AND s.expiry_date <= current_date + $1::int ORDER BY s.expiry_date`, [lead]))
          .map((r) => ({ ...r, title: `${r.reference} ${r.issuer || ''}`.trim(), detail: r.agreementReference ? `Agreement ${r.agreementReference}` : 'Works in kind', link: { tab: 'securities', id: r.recordId } }));
      } else if (s.key === 'funds_held') {
        const d = await this.insight.drill(council, 'held_beyond', {});
        items = d.rows.map((r: any) => ({ recordId: r.planId, reference: r.planCode, title: `${r.planCode} ${r.planName}`, detail: `Held longer than ${r.years} years`, due: fyBounds().label, amount: r.heldBeyond, officerId: null, link: { tab: 'funding', id: r.planId } }));
      } else if (s.key === 'works_behind') {
        const d = await this.insight.drill(council, 'works_behind', {});
        items = d.rows.map((r: any) => ({ recordId: r.id, reference: r.workRef || r.planCode, title: r.description, detail: `${r.planCode}, programmed for ${r.plannedYear}`, due: r.plannedYear, amount: r.contributionFunded, officerId: null, link: { tab: 'schedule', id: r.id } }));
      } else if (s.key === 'levy_overdue') {
        const o = await this.insight.outstanding(council, {});
        const officers = new Map((await this.q<any>(council, `SELECT id, assessing_officer_id FROM property.da_application WHERE assessing_officer_id IS NOT NULL`)).map((r) => [r.id, r.assessing_officer_id]));
        items = o.rows.filter((r: any) => r.effectiveDue && r.daysPastDue > lead)
          .map((r: any) => ({ recordId: r.id, reference: r.levyNumber, title: `${r.levyNumber} ${r.applicationNumber || ''}`.trim(), detail: `${r.daysPastDue} days past due, ${money(r.payableToday)} payable today`, due: r.effectiveDue, amount: r.payableToday, officerId: officers.get(r.applicationId) || null, link: { tab: 'outstanding', id: r.id } }));
      } else if (s.key === 'statement_due') {
        const fy = fyBounds();
        const prev = fyBounds(`${fy.startYear - 1}/${String(fy.startYear % 100).padStart(2, '0')}`);
        const mmdd = String((await this.q<any>(council, `SELECT statement_due_mmdd FROM property.contribution_settings WHERE id=1`))[0]?.statement_due_mmdd || '11-30');
        const due = `${fy.startYear}-${mmdd}`;
        const daysTo = Math.round((new Date(due + 'T00:00:00Z').getTime() - new Date(today + 'T00:00:00Z').getTime()) / 86400000);
        if (daysTo >= 0 && daysTo <= lead) items = [{ recordId: prev.label, reference: prev.label, title: `Annual Statement of Contributions ${prev.label}`, detail: `Due ${due}`, due, amount: null, officerId: null, link: { tab: 'statement', id: prev.label } }];
      }
      for (const it of items) { it.due = it.due ? (String(it.due).length > 10 ? ymd(it.due) : String(it.due)) : null; it.amount = it.amount == null ? null : round2(it.amount); it.officerId = it.officerId || s.defaultOfficerId || null; }
      out.push({ key: s.key, label: s.label, what: s.what, leadDays: lead, sendEmail: s.sendEmail, count: items.length, items });
    }
    const ids = [...new Set(out.flatMap((g) => g.items.map((i: any) => i.officerId)).filter(Boolean))];
    const names = ids.length ? new Map((await this.q<any>(council, `SELECT id, display_name FROM platform.app_user WHERE id = ANY($1)`, [ids])).map((r) => [r.id, r.display_name])) : new Map();
    for (const g of out) for (const i of g.items) i.officer = i.officerId ? names.get(i.officerId) || null : null;
    return { asAt: today, groups: out, total: out.reduce((t, g) => t + g.count, 0) };
  }

  /** Send the emails the worklist calls for, once each. */
  async sweep(council: string) {
    const w = await this.worklist(council);
    const result = { sent: 0, withheld: 0, noEmail: 0, failed: 0, already: 0 };
    for (const g of w.groups) {
      if (!g.sendEmail) continue;
      for (const i of g.items) {
        const recordId = String(i.recordId); const dueKey = String(i.due || 'none');
        const [prior] = await this.q<any>(council, `SELECT status FROM property.contribution_alert_sent WHERE alert_key=$1 AND record_id=$2 AND due_key=$3`, [g.key, recordId, dueKey]);
        if (prior?.status === 'sent') { result.already++; continue; }
        const [u] = i.officerId ? await this.q<any>(council, `SELECT email, display_name FROM platform.app_user WHERE id=$1 AND is_active`, [i.officerId]) : [null];
        let status = 'no_email'; let reason: string | null = 'The responsible officer has no email address on their account.';
        if (u?.email) {
          const sent: any = await this.email.send(council, {
            to: u.email, subject: `Developer contributions: ${g.label}: ${i.reference || ''}`.trim(),
            html: `<p>Hi ${esc(u.display_name || '')}</p><p>${esc(g.what)}</p><p><b>${esc(i.title)}</b><br>${esc(i.detail || '')}${i.due ? `<br>Due ${esc(i.due)}` : ''}${i.amount != null ? `<br>${esc(money(i.amount))}` : ''}</p>`
              + `<p>It is on the contributions worklist in iConciergeCRM. You are told once about each item.</p>`,
          }, { userId: null }).catch((e: any) => ({ sent: false, reason: e?.message || String(e) }));
          status = sent?.sent ? 'sent' : sent?.withheld ? 'withheld' : 'failed';
          reason = sent?.sent ? null : sent?.reason || null;
        }
        await this.tenant.withUser(council, null, (c) => c.query(
          `INSERT INTO property.contribution_alert_sent (alert_key, record_id, due_key, officer_id, email, status, reason)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (alert_key, record_id, due_key) DO UPDATE SET status=EXCLUDED.status, reason=EXCLUDED.reason, email=EXCLUDED.email,
             officer_id=EXCLUDED.officer_id, attempts=property.contribution_alert_sent.attempts + 1, last_at=now()
           WHERE property.contribution_alert_sent.status <> 'sent'`,
          [g.key, recordId, dueKey, i.officerId || null, u?.email || null, status, reason]));
        (result as any)[status === 'no_email' ? 'noEmail' : status]++;
      }
    }
    return result;
  }

  /** The staff an alert can go to: names only, for the picker. */
  officers(council: string) {
    return this.q(council, `SELECT id, display_name AS "displayName" FROM platform.app_user WHERE is_active AND NOT is_service_account ORDER BY display_name`);
  }

  sentLog(council: string) {
    return this.q(council, `SELECT s.alert_key AS "alertKey", s.record_id AS "recordId", s.due_key AS "dueKey", s.status, s.reason, s.attempts,
                                   s.first_at AS "firstAt", s.last_at AS "lastAt", u.display_name AS officer
                              FROM property.contribution_alert_sent s LEFT JOIN platform.app_user u ON u.id=s.officer_id ORDER BY s.last_at DESC LIMIT 300`);
  }
}

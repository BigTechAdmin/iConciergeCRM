import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { MaintenanceService } from '../jobs/maintenance.service';
import { NotificationsService } from '../notifications/notifications.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * STATUTORY STAGES, NOTICES AND REPORTS FOR INFRINGEMENTS (M17 WP13.02 to
 * WP13.07; migration 0395)
 *
 * A notice's balance payable is its charge's balance, which every stage fee
 * is added to, so paying it (at the counter, or by the offender in the app)
 * pays the fees too.
 * ========================================================================== */
const QUEUE = 'infringements.stage_progress';
const D = /^\d{4}-\d{2}-\d{2}$/;
const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[ch]);
const csvCell = (v: any) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const LIVE = `('issued','served','final_demand','fer_registered','referred')`;

@Injectable()
export class InfringementStagesService implements OnModuleInit, OnApplicationBootstrap {
  private readonly log = new Logger(InfringementStagesService.name);
  private readonly queued = new Map<string, string>();
  constructor(private readonly tenant: TenantService, private readonly notifications: NotificationsService,
              private readonly jobs: JobService, private readonly registry: JobRegistry, private readonly maintenance: MaintenanceService) {}

  onModuleInit(): void {
    this.registry.register(QUEUE, async ({ council, payload }) => this.progress(council, null, { asAt: payload?.asAt }));
  }
  onApplicationBootstrap(): void {
    this.maintenance.onCouncilTick(QUEUE, async (council) => {
      const today = new Date().toISOString().slice(0, 10);
      if (this.queued.get(council) === today) return;
      const [s] = await this.tenant.query<any>(council, `SELECT auto_progress FROM property.infringement_stage_settings WHERE id=1`).catch(() => [] as any[]);
      if (!s?.auto_progress) return;
      const key = `${QUEUE}:${council}:${today}`;
      const already = await this.tenant.query(council, `SELECT 1 FROM platform.job WHERE queue=$1 AND dedupe_key=$2 LIMIT 1`, [QUEUE, key]).catch(() => [] as any[]);
      if (!already.length) await this.jobs.enqueue(council, QUEUE, { asAt: today }, { dedupeKey: key, maxAttempts: 3, priority: 200 });
      this.queued.set(council, today);
    });
  }

  /* ---- WP13.05: the stages, the council's to set ---------------------------------------- */
  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT jurisdiction, auto_progress AS "autoProgress" FROM property.infringement_stage_settings WHERE id=1`);
    const stages = await this.tenant.query(council,
      `SELECT id, jurisdiction, code, name, seq, days_after AS "daysAfter", fee_amount AS "feeAmount", status_on_entry AS "statusOnEntry", notice_kind AS "noticeKind", is_active AS "isActive", note
         FROM property.infringement_stage ORDER BY jurisdiction, seq`);
    return { ...s, stages };
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.jurisdiction && !(await c.query(`SELECT 1 FROM property.infringement_stage WHERE jurisdiction=$1`, [dto.jurisdiction])).rowCount) throw new BadRequestException(`There are no stages set up for ${dto.jurisdiction}.`);
      await c.query(`UPDATE property.infringement_stage_settings SET jurisdiction=COALESCE($1, jurisdiction), auto_progress=COALESCE($2, auto_progress), updated_at=now() WHERE id=1`,
        [dto.jurisdiction || null, dto.autoProgress == null ? null : !!dto.autoProgress]);
      return this.settings(council);
    });
  }
  async saveStage(council: string, user: string | null, dto: any) {
    const STATUSES = ['served', 'final_demand', 'fer_registered', 'referred'];
    const jur = String(dto.jurisdiction || '').trim().toUpperCase(), code = String(dto.code || '').trim().toLowerCase();
    if (!/^[A-Z]{2,5}$/.test(jur) || !/^[a-z][a-z0-9_]{1,30}$/.test(code)) throw new BadRequestException('Give the jurisdiction (WA, NSW) and a short code for the stage.');
    if (!String(dto.name || '').trim()) throw new BadRequestException('Name the stage.');
    if (!STATUSES.includes(dto.statusOnEntry)) throw new BadRequestException('A stage puts the notice in one of: served, final demand, registered with the registry, referred.');
    const seq = Number(dto.seq), days = Number(dto.daysAfter ?? 0), fee = Number(dto.feeAmount ?? 0);
    if (!(seq >= 1) || !(days >= 0) || !(fee >= 0)) throw new BadRequestException('The order, the days and the fee are numbers, none below nothing.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`INSERT INTO property.infringement_stage (jurisdiction, code, name, seq, days_after, fee_amount, status_on_entry, notice_kind, is_active, note, updated_by)
                               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                               ON CONFLICT (jurisdiction, code) DO UPDATE SET name=EXCLUDED.name, seq=EXCLUDED.seq, days_after=EXCLUDED.days_after, fee_amount=EXCLUDED.fee_amount,
                                 status_on_entry=EXCLUDED.status_on_entry, notice_kind=EXCLUDED.notice_kind, is_active=EXCLUDED.is_active, note=EXCLUDED.note, updated_by=EXCLUDED.updated_by, updated_at=now() RETURNING id`,
        [jur, code, String(dto.name).trim(), seq, days, r2(fee), dto.statusOnEntry, dto.noticeKind || null, dto.isActive !== false, dto.note || null, user]).catch((e: any) => {
          if (e?.code === '23505') throw new BadRequestException(`Another ${jur} stage already has position ${seq}.`); throw e; });
      return { id: r.rows[0].id };
    });
  }

  /* ---- WP13.03 and WP13.04: moving notices on ---------------------------------------- */
  /** Every unpaid notice whose time at its stage has run moves to the next
   *  active stage: status, fee, event, and the stage's notice. `dryRun` shows
   *  what would happen without doing it. */
  async progress(council: string, user: string | null, dto: any) {
    const asAt = D.test(dto?.asAt || '') ? dto.asAt : new Date().toISOString().slice(0, 10);
    const [st] = await this.tenant.query<any>(council, `SELECT jurisdiction FROM property.infringement_stage_settings WHERE id=1`);
    const stages = await this.tenant.query<any>(council, `SELECT * FROM property.infringement_stage WHERE jurisdiction=$1 AND is_active ORDER BY seq`, [st?.jurisdiction || 'WA']);
    if (!stages.length) throw new BadRequestException('There are no active stages for this council\'s jurisdiction.');
    const notices = await this.tenant.query<any>(council,
      `SELECT i.id, i.notice_number, i.status, i.stage_code, COALESCE(i.stage_entered_at::date, i.due_date) AS since, i.due_date, i.customer_id, i.fee_charge_id, COALESCE(fc.balance, i.amount) AS balance
         FROM property.infringement i LEFT JOIN property.fee_charge fc ON fc.id=i.fee_charge_id
        WHERE i.status IN ('served','final_demand','fer_registered') AND COALESCE(fc.balance, i.amount) > 0 AND i.due_date IS NOT NULL
          AND (i.stayed_until IS NULL OR i.stayed_until < current_date)`);
    const moves: any[] = [];
    for (const n of notices) {
      const curIdx = stages.findIndex((s) => s.code === (n.stage_code || stages[0].code));
      const next = stages[curIdx + 1];
      if (!next) continue;
      const since = String(n.since instanceof Date ? n.since.toISOString() : n.since).slice(0, 10);
      const dueOn = new Date(new Date(since + 'T00:00:00Z').getTime() + Number(next.days_after) * 86400000).toISOString().slice(0, 10);
      if (asAt < dueOn) continue;
      moves.push({ id: n.id, noticeNumber: n.notice_number, from: n.stage_code || stages[0].code, to: next.code, stage: next.name, fee: Number(next.fee_amount), status: next.status_on_entry, noticeKind: next.notice_kind, customerId: n.customer_id, feeChargeId: n.fee_charge_id });
    }
    if (dto?.dryRun) return { asAt, dryRun: true, moves };
    let notified = 0;
    for (const m of moves) {
      await this.tenant.withUser(council, user, async (c) => {
        await c.query(`UPDATE property.infringement SET status=$2, stage_code=$3, stage_entered_at=$4::date, additional_fees=additional_fees+$5, updated_at=now() WHERE id=$1`, [m.id, m.status, m.to, asAt, m.fee]);
        if (m.fee > 0) {
          await c.query(`INSERT INTO property.infringement_fee (infringement_id, stage_code, amount, applied_by) VALUES ($1,$2,$3,$4)`, [m.id, m.to, m.fee, user]);
          if (m.feeChargeId) await c.query(`UPDATE property.fee_charge SET amount=amount+$2, balance=COALESCE(balance,0)+$2, status=CASE WHEN amount_paid > 0 THEN 'part_paid' ELSE 'outstanding' END, updated_at=now() WHERE id=$1`, [m.feeChargeId, m.fee]);
        }
        await c.query(`INSERT INTO property.infringement_event (infringement_id, kind, detail, officer_id) VALUES ($1,'stage',$2,$3)`, [m.id, `${m.stage}${m.fee > 0 ? `; $${m.fee.toFixed(2)} added` : ''}`, user]);
      });
      if (m.noticeKind && m.customerId) notified += await this.sendNotice(council, user, m.id, m.noticeKind).then((r) => (r.sent ? 1 : 0)).catch(() => 0);
    }
    return { asAt, moved: moves.length, notified, moves };
  }

  /* ---- WP13.02: the notices -------------------------------------------------------------- */
  private async noticeData(council: string, id: string) {
    const [n] = await this.tenant.query<any>(council,
      `SELECT i.id, i.notice_number, i.status, i.offence_at, i.location_text, i.plate, i.recipient_name, i.recipient_address, i.amount, i.additional_fees, i.due_date, i.customer_id, i.stage_code,
              o.short_title, o.legislation, o.clause, COALESCE(fc.balance, i.amount) AS balance, cn.name AS council_name
         FROM property.infringement i JOIN property.offence o ON o.id=i.offence_id LEFT JOIN property.fee_charge fc ON fc.id=i.fee_charge_id
         LEFT JOIN LATERAL (SELECT name FROM platform.council ORDER BY created_at LIMIT 1) cn ON true WHERE i.id=$1`, [id]);
    if (!n) throw new NotFoundException('That penalty notice is not in the register.');
    return n;
  }
  /** The notice as a printable page: the infringement notice itself, or the
   *  final demand with the fees added since. */
  async noticeHtml(council: string, id: string, kind = 'infringement_notice') {
    const n = await this.noticeData(council, id);
    const title = kind === 'final_demand' ? 'Final demand' : kind === 'fer_lodgement' ? 'Notice of referral for enforcement' : 'Infringement notice';
    const fees = await this.tenant.query<any>(council, `SELECT stage_code, amount, applied_at::date::text AS d FROM property.infringement_fee WHERE infringement_id=$1 ORDER BY applied_at`, [id]);
    const when = new Date(n.offence_at).toLocaleString('en-AU', { timeZone: 'Australia/Perth' });
    return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><title>${esc(title)} ${esc(n.notice_number)}</title>
<style>body{font-family:Arial,sans-serif;max-width:720px;margin:24px auto;color:#111}h1{font-size:22px}table{border-collapse:collapse;width:100%}td{padding:6px;border-bottom:1px solid #ddd}.total{font-weight:bold;font-size:18px}@media print{button{display:none}}</style></head>
<body><div>${esc(n.council_name || '')}</div><h1>${esc(title)}</h1>
<p>${esc(n.recipient_name || 'The owner or person responsible')}${n.recipient_address ? `<br>${esc(n.recipient_address)}` : ''}</p>
<table><tr><td>Notice number</td><td>${esc(n.notice_number)}</td></tr><tr><td>Offence</td><td>${esc(n.short_title)} (${esc(n.legislation)}${n.clause ? ` ${esc(n.clause)}` : ''})</td></tr>
<tr><td>When</td><td>${esc(when)}</td></tr><tr><td>Where</td><td>${esc(n.location_text || '')}${n.plate ? `; vehicle ${esc(n.plate)}` : ''}</td></tr>
<tr><td>Penalty</td><td>$${Number(n.amount).toFixed(2)}</td></tr>${fees.map((f: any) => `<tr><td>${esc(f.stage_code.replace(/_/g, ' '))} costs (${esc(f.d)})</td><td>$${Number(f.amount).toFixed(2)}</td></tr>`).join('')}
<tr class="total"><td>Amount payable</td><td>$${Number(n.balance).toFixed(2)}</td></tr>${n.due_date && kind === 'infringement_notice' ? `<tr><td>Pay by</td><td>${esc(String(n.due_date instanceof Date ? n.due_date.toISOString().slice(0, 10) : n.due_date).slice(0, 10))}</td></tr>` : ''}</table>
<p>${kind === 'final_demand' ? 'This amount has not been paid. If it is not paid within 28 days, the notice may be registered for enforcement and further costs added.' : kind === 'fer_lodgement' ? 'This notice has been referred for enforcement. Further costs may apply.' : 'Pay within 28 days, or tell the council you want the matter heard in court.'}</p>
<p>Pay online in the council app or at the council office, quoting the notice number.</p></body></html>`;
  }
  /** Sends a notice to the offender's inbox and email where the council has a
   *  customer record for them; the notice is recorded as sent either way, or
   *  is left for the print run when there is nobody to send it to. */
  async sendNotice(council: string, user: string | null, id: string, kind: string) {
    const n = await this.noticeData(council, id);
    if (!n.customer_id) return { sent: false, print: true };
    const title = kind === 'final_demand' ? `Final demand: penalty notice ${n.notice_number}` : kind === 'fer_lodgement' ? `Penalty notice ${n.notice_number} referred for enforcement` : `Penalty notice ${n.notice_number}`;
    const html = await this.noticeHtml(council, id, kind);
    const r: any = await this.notifications.notifyCustomer(council, { customerId: n.customer_id, categoryCode: 'service_updates', title,
      body: `${n.short_title}. Amount payable $${Number(n.balance).toFixed(2)}. The notice is attached.`, moduleCode: 'infringement', sourceRecordId: id,
      attachments: [{ filename: `${n.notice_number}-${kind}.html`, contentType: 'text/html', content: html }] } as any).catch(() => null);
    await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.infringement_event (infringement_id, kind, detail, officer_id) VALUES ($1,'notice_sent',$2,$3)`, [id, `${title}${r?.sent ? '' : ' (not delivered electronically; for the print run)'}`, user]));
    // A notice the offender has switched electronic delivery off for still has
    // to reach them: it goes on the print run.
    return { sent: !!r?.sent, print: !r?.sent };
  }
  /** The mail-out: sends a kind of notice for the notices named, and returns
   *  one printable run of those with nobody to send them to. `printOnly`
   *  prints them all without sending. */
  async mailout(council: string, user: string | null, dto: any) {
    const kind = ['infringement_notice', 'final_demand', 'fer_lodgement'].includes(dto.kind) ? dto.kind : 'infringement_notice';
    const ids: string[] = Array.isArray(dto.ids) ? dto.ids : [];
    if (!ids.length) throw new BadRequestException('Choose the notices to send.');
    const sent: string[] = [], print: string[] = [];
    for (const id of ids) {
      if (dto.printOnly) { print.push(id); continue; }
      const r = await this.sendNotice(council, user, id, kind); (r.print ? print : sent).push(id);
    }
    const pages: string[] = [];
    for (const id of print) pages.push((await this.noticeHtml(council, id, kind)).replace(/^[\s\S]*<body>/, '').replace(/<\/body>[\s\S]*$/, ''));
    const printHtml = print.length ? `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><title>Print run</title><style>body{font-family:Arial,sans-serif}section{page-break-after:always;max-width:720px;margin:24px auto}</style></head><body>${pages.map((p) => `<section>${p}</section>`).join('')}</body></html>` : null;
    return { kind, sent: sent.length, toPrint: print.length, printHtml };
  }

  /** WP13.03: the lodgement file for the registry, for notices at the
   *  registration stage. A column layout to confirm with the Fines Enforcement
   *  Registry. */
  async lodgementFile(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT i.notice_number, i.offence_at::date::text AS offence_date, o.code AS offence_code, o.short_title, i.recipient_name, i.recipient_address, i.plate, i.amount, i.additional_fees, COALESCE(fc.balance, i.amount) AS balance, i.stage_entered_at::date::text AS registered
         FROM property.infringement i JOIN property.offence o ON o.id=i.offence_id LEFT JOIN property.fee_charge fc ON fc.id=i.fee_charge_id
        WHERE i.status IN ('fer_registered','referred') AND COALESCE(fc.balance, i.amount) > 0 ORDER BY i.notice_number`);
    const head = ['Notice number', 'Offence date', 'Offence code', 'Offence', 'Name', 'Address', 'Vehicle', 'Penalty', 'Costs', 'Balance', 'Registered'];
    return [head, ...rows.map((r) => [r.notice_number, r.offence_date, r.offence_code, r.short_title, r.recipient_name, r.recipient_address, r.plate, Number(r.amount).toFixed(2), Number(r.additional_fees).toFixed(2), Number(r.balance).toFixed(2), r.registered])]
      .map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  /* ---- WP13.06 and WP13.07: the trial balance and the listing --------------------------- */
  async trialBalance(council: string, q: any) {
    const asAt = D.test(q.asAt || '') ? q.asAt : new Date().toISOString().slice(0, 10);
    const rows = await this.tenant.query<any>(council,
      `SELECT i.id, i.notice_number AS "noticeNumber", o.code AS "offenceCode", o.short_title AS offence, o.category, i.issued_at::date::text AS "issued", i.status,
              i.amount, i.additional_fees AS "additionalFees", COALESCE(fc.balance, i.amount) AS balance
         FROM property.infringement i JOIN property.offence o ON o.id=i.offence_id LEFT JOIN property.fee_charge fc ON fc.id=i.fee_charge_id
        WHERE i.status IN ${LIVE} AND COALESCE(i.issued_at, i.created_at)::date <= $1 AND COALESCE(fc.balance, i.amount) > 0 ORDER BY o.code, i.notice_number`, [asAt]);
    const out = rows.map((r) => ({ ...r, amount: r2(r.amount), additionalFees: r2(r.additionalFees), balance: r2(r.balance) }));
    const types = new Map<string, any>();
    for (const r of out) { const t = types.get(r.offenceCode) || { offenceCode: r.offenceCode, offence: r.offence, notices: 0, amount: 0, additionalFees: 0, balance: 0 }; t.notices++; t.amount = r2(t.amount + r.amount); t.additionalFees = r2(t.additionalFees + r.additionalFees); t.balance = r2(t.balance + r.balance); types.set(r.offenceCode, t); }
    const sum = (k: string) => r2(out.reduce((t, r: any) => t + r[k], 0));
    return { asAt, rows: out, byType: [...types.values()], totals: { notices: out.length, amount: sum('amount'), additionalFees: sum('additionalFees'), balance: sum('balance') } };
  }
  async listing(council: string, q: any) {
    const from = D.test(q.from || '') ? q.from : '1900-01-01', to = D.test(q.to || '') ? q.to : '2999-12-31';
    const withPerson = q.includePerson === 'true' || q.includePerson === true;
    const rows = await this.tenant.query<any>(council,
      `SELECT i.notice_number AS "noticeNumber", o.code AS "offenceCode", o.short_title AS offence, i.issued_at::date::text AS issued, i.status, i.amount, i.additional_fees AS "additionalFees",
              COALESCE(fc.balance, i.amount) AS balance, i.recipient_name AS "personName", i.recipient_address AS "personAddress", i.plate
         FROM property.infringement i JOIN property.offence o ON o.id=i.offence_id LEFT JOIN property.fee_charge fc ON fc.id=i.fee_charge_id
        WHERE i.status <> 'draft' AND COALESCE(i.issued_at, i.created_at)::date BETWEEN $1 AND $2 AND ($3::text IS NULL OR o.code=$3) ORDER BY o.code, i.notice_number`, [from, to, q.offenceCode || null]);
    const out = rows.map((r) => {
      const base: any = { noticeNumber: r.noticeNumber, offenceCode: r.offenceCode, offence: r.offence, issued: r.issued, status: r.status, amount: r2(r.amount), additionalFees: r2(r.additionalFees), balance: r2(r.balance) };
      if (withPerson) { base.personName = r.personName; base.personAddress = r.personAddress; base.vehicle = r.plate; }
      return base;
    });
    return { from, to, includePerson: withPerson, rows: out, totals: { notices: out.length, amount: r2(out.reduce((t, r) => t + r.amount, 0)), additionalFees: r2(out.reduce((t, r) => t + r.additionalFees, 0)), balance: r2(out.reduce((t, r) => t + r.balance, 0)) } };
  }
  async listingCsv(council: string, q: any) {
    const l = await this.listing(council, q);
    const cols = ['noticeNumber', 'offenceCode', 'offence', 'issued', 'status', 'amount', 'additionalFees', 'balance', ...(l.includePerson ? ['personName', 'personAddress', 'vehicle'] : [])];
    const head = ['Notice number', 'Offence code', 'Offence', 'Issued', 'Status', 'Amount', 'Additional fees', 'Balance payable', ...(l.includePerson ? ['Name', 'Address', 'Vehicle'] : [])];
    return [head, ...l.rows.map((r: any) => cols.map((k) => r[k]))].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }
}

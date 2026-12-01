/* =============================================================================
 * THE SURVEY AFTER A REQUEST IS FINISHED (CRM-10)
 *
 * The database decides, when a request is finalised, whether it is asked about
 * (migration 0447). This service sends what was decided, serves the page the
 * link opens, keeps the answers, turns a low score into a follow up for the
 * team leader, and reports.
 *
 * THE LINK. `srv.<council>.<expiry>.<survey id>.<signature>`: an HMAC over the
 * council, the survey, a one-off nonce and the expiry, with a key the database
 * made for this install. No sign in. It works once: answering clears the
 * nonce, so the same link then shows "already answered". The page shows the
 * request type and reference and nothing else about the person.
 * ===========================================================================*/
import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { NotificationsService } from '../notifications/notifications.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
const MAX_QUESTIONS = 5;
const SEND_BATCH = 200;

@Injectable()
export class SurveyService implements OnModuleInit {
  private readonly log = new Logger('Survey');
  constructor(
    private readonly tenant: TenantService,
    private readonly email: EmailService,
    private readonly notifications: NotificationsService,
    private readonly maintenance: MaintenanceService,
  ) {}

  onModuleInit() {
    this.maintenance.onCouncilTick('sr.survey.sweep', async (council) => { await this.sweep(council); });
  }

  // ===========================================================================
  //  CONFIGURATION
  // ===========================================================================
  async config(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT is_enabled AS "isEnabled", sample_percent AS "samplePercent", delay_minutes AS "delayMinutes", expires_days AS "expiresDays",
              low_score::float AS "lowScore", followup_days AS "followupDays", intro FROM property.sr_survey_settings WHERE id=1`);
    const questions = await this.tenant.query(council,
      `SELECT id, code, label, kind, is_required AS "isRequired", is_active AS "isActive", sort_order AS "sortOrder"
         FROM property.sr_survey_question ORDER BY sort_order, label`);
    const types = await this.tenant.query(council,
      `SELECT t.id, t.name, COALESCE(r.is_excluded, false) AS "isExcluded", r.sample_percent AS "samplePercent"
         FROM property.sr_request_type t LEFT JOIN property.sr_survey_type_rule r ON r.type_id=t.id
        WHERE t.is_active AND COALESCE(t.kind,'service')='service' ORDER BY t.name`);
    const teams = await this.tenant.query(council,
      `SELECT g.id, g.name, g.leader_user_id AS "leaderUserId", u.display_name AS "leaderName"
         FROM property.sr_action_group g LEFT JOIN platform.app_user u ON u.id=g.leader_user_id WHERE g.is_active AND g.domain = 'requests' ORDER BY g.sort_order, g.name`);
    return { settings: s, questions, types, teams, maxQuestions: MAX_QUESTIONS };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const int = (v: any, lo: number, hi: number, label: string) => {
      if (v === undefined) return undefined;
      const n = Math.round(Number(v));
      if (!Number.isFinite(n) || n < lo || n > hi) throw new BadRequestException(`${label} must be between ${lo} and ${hi}.`);
      return n;
    };
    const low = dto?.lowScore === undefined ? undefined : Number(dto.lowScore);
    if (low !== undefined && (!Number.isFinite(low) || low < 1 || low > 5)) throw new BadRequestException('A low score is between 1 and 5.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.sr_survey_settings SET
         is_enabled=COALESCE($1, is_enabled), sample_percent=COALESCE($2, sample_percent), delay_minutes=COALESCE($3, delay_minutes),
         expires_days=COALESCE($4, expires_days), low_score=COALESCE($5, low_score), followup_days=COALESCE($6, followup_days),
         intro=COALESCE(NULLIF(btrim($7),''), intro), updated_at=now(), updated_by=$8 WHERE id=1`,
      [typeof dto?.isEnabled === 'boolean' ? dto.isEnabled : null, int(dto?.samplePercent, 0, 100, 'The sample') ?? null,
       int(dto?.delayMinutes, 0, 10080, 'The delay') ?? null, int(dto?.expiresDays, 1, 90, 'How long the link lasts') ?? null,
       low ?? null, int(dto?.followupDays, 0, 30, 'The follow up time') ?? null, dto?.intro ?? null, user]));
    return this.config(council);
  }

  async saveQuestion(council: string, user: string | null, dto: any) {
    const label = String(dto?.label || '').trim();
    if (!label) throw new BadRequestException('A question needs its wording.');
    const kind = ['scale', 'yesno', 'text'].includes(dto?.kind) ? dto.kind : 'scale';
    const active = dto?.isActive !== false;
    return this.tenant.withUser(council, user, async (c) => {
      const others = Number((await c.query(`SELECT count(*)::int AS n FROM property.sr_survey_question WHERE is_active AND id IS DISTINCT FROM $1::uuid`,
        [UUID.test(String(dto?.id || '')) ? dto.id : null])).rows[0].n);
      if (active && others >= MAX_QUESTIONS) throw new BadRequestException(`A survey has at most ${MAX_QUESTIONS} questions. Switch one off first.`);
      if (dto?.id) {
        if (!UUID.test(String(dto.id))) throw new NotFoundException('Question not found');
        const r = await c.query(`UPDATE property.sr_survey_question SET label=$2, kind=$3, is_required=$4, is_active=$5, sort_order=COALESCE($6, sort_order), updated_at=now() WHERE id=$1 RETURNING id`,
          [dto.id, label, kind, dto?.isRequired === true, active, dto?.sortOrder ?? null]);
        if (!r.rowCount) throw new NotFoundException('Question not found');
        return { id: dto.id };
      }
      const code = (String(dto?.code || label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'question') + '_' + randomBytes(2).toString('hex');
      return (await c.query(`INSERT INTO property.sr_survey_question (code, label, kind, is_required, is_active, sort_order) VALUES ($1,$2,$3,$4,$5,COALESCE($6,100)) RETURNING id`,
        [code, label, kind, dto?.isRequired === true, active, dto?.sortOrder ?? null])).rows[0];
    });
  }

  async saveTypeRule(council: string, user: string | null, typeId: string, dto: any) {
    if (!UUID.test(String(typeId))) throw new NotFoundException('Request type not found');
    const pct = dto?.samplePercent === null || dto?.samplePercent === '' || dto?.samplePercent === undefined ? null : Math.round(Number(dto.samplePercent));
    if (pct !== null && (!Number.isFinite(pct) || pct < 0 || pct > 100)) throw new BadRequestException('A sample is between 0 and 100 per cent.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.sr_survey_type_rule (type_id, is_excluded, sample_percent) VALUES ($1,$2,$3)
       ON CONFLICT (type_id) DO UPDATE SET is_excluded=EXCLUDED.is_excluded, sample_percent=EXCLUDED.sample_percent, updated_at=now()`,
      [typeId, dto?.isExcluded === true, pct]));
    return { ok: true };
  }

  async setTeamLeader(council: string, user: string | null, groupId: string, leaderUserId: string | null) {
    if (!UUID.test(String(groupId))) throw new NotFoundException('Team not found');
    if (leaderUserId && !UUID.test(String(leaderUserId))) throw new BadRequestException('Choose a staff member.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.sr_action_group SET leader_user_id=$2, updated_at=now() WHERE id=$1`, [groupId, leaderUserId || null]));
    return { ok: true };
  }

  // ===========================================================================
  //  THE LINK
  // ===========================================================================
  private async key(council: string): Promise<Buffer> {
    const [k] = await this.tenant.query<any>(council, `SELECT key FROM property.sr_survey_key WHERE id=1`);
    if (!k?.key) throw new Error('No survey signing key.');
    return k.key as Buffer;
  }
  private async ticket(council: string, id: string, nonce: string, exp: number) {
    const sig = createHmac('sha256', await this.key(council)).update(`srv|${council.toUpperCase()}|${id}|${nonce}|${exp}`).digest('base64url');
    return `srv.${council.toUpperCase()}.${exp}.${id}.${sig}`;
  }
  /** The survey a link names, if the link is genuine. `state` says why not. */
  private async verify(token: string): Promise<{ council: string; row: any; state: 'ok' | 'answered' | 'expired' } | null> {
    const parts = String(token || '').split('.');
    if (parts.length !== 5 || parts[0] !== 'srv') return null;
    const [, code, expStr, id, sig] = parts;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || !UUID.test(id)) return null;
    const council = this.tenant.councils().find((x) => x.toUpperCase() === code.toUpperCase());
    if (!council) return null;
    const [row] = await this.tenant.query<any>(council,
      `SELECT s.*, sr.reference_number AS reference, t.name AS type_name FROM property.sr_survey s
         JOIN property.service_request sr ON sr.id=s.request_id LEFT JOIN property.sr_request_type t ON t.id=s.type_id WHERE s.id=$1`, [id]).catch(() => [] as any[]);
    if (!row) return null;
    if (row.status === 'responded') return { council, row, state: 'answered' };
    if (!row.nonce) return null;
    const expected = createHmac('sha256', await this.key(council)).update(`srv|${code.toUpperCase()}|${row.id}|${row.nonce}|${exp}`).digest('base64url');
    const a = Buffer.from(sig), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    if (exp * 1000 < Date.now() || row.status === 'expired') return { council, row, state: 'expired' };
    return { council, row, state: 'ok' };
  }
  private link(token: string) {
    const base = (process.env.LGERP_PUBLIC_URL || process.env.LGERP_API_URL || '').replace(/\/+$/, '');
    return `${base}/api/public/survey/${token}`;
  }

  // ===========================================================================
  //  SENDING
  // ===========================================================================
  /** Send what is due, expire what has run out. Safe to run any number of
   *  times: a survey is claimed by moving it to 'sent' before anything goes. */
  async sweep(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.sr_survey_settings WHERE id=1`);
    await this.tenant.query(council, `UPDATE property.sr_survey SET status='expired', nonce=NULL WHERE status='sent' AND expires_at < now()`);
    if (!s?.is_enabled) return { sent: 0 };
    /* Build 33 (item 14): a request whose automated messages are off gets no survey. */
    await this.tenant.query(council, `UPDATE property.sr_survey v SET status='excluded', reason='Automated messages are off for this request.'
      FROM property.service_request sr WHERE sr.id=v.request_id AND v.status='pending' AND sr.auto_messages_off`);
    let sent = 0;
    const due = await this.tenant.query<any>(council,
      `SELECT id FROM property.sr_survey WHERE status='pending' AND send_after <= now() ORDER BY send_after LIMIT ${SEND_BATCH}`);
    for (const d of due) { if (await this.send(council, d.id, s)) sent++; }
    return { sent };
  }

  private async send(council: string, id: string, s: any): Promise<boolean> {
    const nonce = randomBytes(16).toString('base64url');
    const exp = Math.floor(Date.now() / 1000) + Number(s.expires_days || 14) * 86400;
    const [row] = await this.tenant.query<any>(council,
      `UPDATE property.sr_survey SET status='sent', nonce=$2, sent_at=now(), expires_at=to_timestamp($3) WHERE id=$1 AND status='pending' RETURNING *`,
      [id, nonce, exp]);
    if (!row) return false;
    const [r] = await this.tenant.query<any>(council,
      `SELECT sr.reference_number AS reference, t.name AS type, sr.location_text AS location FROM property.service_request sr
         LEFT JOIN property.sr_request_type t ON t.id=sr.type_id WHERE sr.id=$1`, [row.request_id]);
    const url = this.link(await this.ticket(council, id, nonce, exp));
    try {
      await this.notifications.notifyCustomer(council, {
        customerId: row.customer_id, categoryCode: 'service_updates',
        title: `How did we go with ${r?.reference || 'your request'}?`,
        body: `Your ${String(r?.type || 'request').toLowerCase()} request ${r?.reference || ''} is finished. Tell us how we went: ${url}`,
        linkScreen: 'ServiceRequestDetail', linkParams: { id: row.request_id },
        moduleCode: 'service_requests', sourceRecordId: row.request_id, eventKey: 'service_request.survey',
        merge: { reference: r?.reference || '', typeName: r?.type || '', location: r?.location || '', surveyLink: url, expiresDays: String(s.expires_days || 14) },
      });
    } catch (e: any) { this.log.warn(`Survey for ${r?.reference} could not be sent: ${e?.message || e}`); }
    return true;
  }

  /** For staff and the test: send this request's survey now, if it is waiting. */
  async sendNow(council: string, requestId: string) {
    if (!UUID.test(String(requestId))) throw new NotFoundException('Request not found');
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.sr_survey_settings WHERE id=1`);
    const [row] = await this.tenant.query<any>(council, `SELECT id, status FROM property.sr_survey WHERE request_id=$1`, [requestId]);
    if (!row) throw new NotFoundException('This request has no survey.');
    if (row.status !== 'pending') throw new BadRequestException('This survey has already been sent, or is not to be sent.');
    await this.send(council, row.id, s);
    return this.forRequest(council, requestId);
  }

  // ===========================================================================
  //  THE PAGE THE LINK OPENS
  // ===========================================================================
  private page(title: string, inner: string) {
    return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title><style>body{font-family:Arial,sans-serif;max-width:560px;margin:24px auto;padding:0 16px;color:#222;line-height:1.45;background:#fff}
fieldset{border:1px solid #ddd;border-radius:8px;margin:16px 0;padding:8px 14px 14px}legend{font-weight:700;padding:0 4px}
.scale{display:flex;gap:6px;flex-wrap:wrap}.scale label{display:flex;flex-direction:column;align-items:center;font-size:13px;min-width:44px;padding:6px;border:1px solid #bbb;border-radius:6px}
textarea{width:100%;min-height:90px;padding:9px;font-size:15px;border:1px solid #bbb;border-radius:6px;box-sizing:border-box}
button{margin-top:18px;padding:12px 18px;font-size:16px;border:0;border-radius:8px;background:#4b2a7b;color:#fff}.err{background:#fde8e8;border:1px solid #f5b5b5;padding:10px;border-radius:6px}
.hint{font-size:13px;color:#555}</style></head><body><h1 style="font-size:20px">${esc(title)}</h1>${inner}</body></html>`;
  }

  async publicForm(token: string, error?: string, prior: any = {}) {
    const v = await this.verify(token);
    if (!v) return this.page('This link is not valid', '<p>This survey link is not valid. Please use the link from your message.</p>');
    if (v.state === 'answered') return this.page('Thank you', '<p>This survey has already been answered. Thank you for your feedback.</p>');
    if (v.state === 'expired') return this.page('This survey has closed', '<p>This survey link has expired. Thank you anyway.</p>');
    const [s] = await this.tenant.query<any>(v.council, `SELECT intro FROM property.sr_survey_settings WHERE id=1`);
    const qs = await this.questions(v.council);
    const field = (q: any) => {
      const req = q.is_required ? ' <span class="hint">(required)</span>' : '';
      if (q.kind === 'text') return `<fieldset><legend>${esc(q.label)}${req}</legend><textarea name="${esc(q.code)}" aria-label="${esc(q.label)}">${esc(prior?.[q.code] ?? '')}</textarea></fieldset>`;
      const opts = q.kind === 'yesno' ? [['yes', 'Yes'], ['no', 'No']] : [['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5']];
      return `<fieldset><legend>${esc(q.label)}${req}</legend>${q.kind === 'scale' ? '<div class="hint">1 is very dissatisfied, 5 is very satisfied</div>' : ''}<div class="scale">${opts.map(([val, lab]) =>
        `<label><input type="radio" name="${esc(q.code)}" value="${val}"${String(prior?.[q.code] ?? '') === val ? ' checked' : ''}>${lab}</label>`).join('')}</div></fieldset>`;
    };
    return this.page(`How did we go with ${v.row.reference}?`, `
${error ? `<div class="err" role="alert">${esc(error)}</div>` : ''}
<p>${esc(s?.intro || '')}</p><p class="hint">About your ${esc(String(v.row.type_name || 'service').toLowerCase())} request ${esc(v.row.reference)}.</p>
<form method="post" action="">${qs.map(field).join('\n')}<button type="submit">Send my answers</button></form>`);
  }

  private questions(council: string) {
    return this.tenant.query<any>(council,
      `SELECT code, label, kind, is_required FROM property.sr_survey_question WHERE is_active ORDER BY sort_order, label LIMIT ${MAX_QUESTIONS}`);
  }

  async publicSubmit(token: string, body: any) {
    const v = await this.verify(token);
    if (!v || v.state !== 'ok') return this.publicForm(token);
    const qs = await this.questions(v.council);
    const answers: Record<string, any> = {};
    const scores: number[] = [];
    for (const q of qs) {
      const raw = body?.[q.code];
      if (q.kind === 'scale') {
        const n = Math.round(Number(raw));
        if (raw !== undefined && raw !== '' && Number.isFinite(n) && n >= 1 && n <= 5) { answers[q.code] = n; scores.push(n); }
      } else if (q.kind === 'yesno') {
        if (raw === 'yes' || raw === 'no') answers[q.code] = raw;
      } else if (raw != null && String(raw).trim()) answers[q.code] = String(raw).trim().slice(0, 2000);
      if (q.is_required && answers[q.code] === undefined) return this.publicForm(token, `Please answer: ${q.label}`, body);
    }
    const score = scores.length ? Math.round((10 * scores.reduce((a, b) => a + b, 0)) / scores.length) / 10 : null;
    const done = await this.tenant.withUser(v.council, null, async (c) => {
      const [s] = (await c.query(`SELECT low_score::float AS low, followup_days FROM property.sr_survey_settings WHERE id=1`)).rows;
      const low = score !== null && score <= Number(s?.low ?? 2);
      const u = await c.query(
        `UPDATE property.sr_survey SET status='responded', nonce=NULL, responded_at=now(), answers=$2, score=$3, is_low=$4
          WHERE id=$1 AND status='sent' AND nonce=$5 RETURNING *`, [v.row.id, JSON.stringify(answers), score, low, v.row.nonce]);
      const row = u.rows[0];
      if (!row) return null;
      // The headline rating also lands where the existing ratings screen reads it.
      const sat = answers.satisfaction ?? (scores.length ? Math.round(score!) : null);
      if (sat != null) {
        await c.query(`UPDATE property.service_request SET rating=COALESCE(rating, $2), rating_comment=COALESCE(rating_comment, $3), rating_at=COALESCE(rating_at, now()) WHERE id=$1`,
          [row.request_id, sat, answers.comments ?? null]);
      }
      let followup: any = null;
      if (low) {
        followup = (await c.query(
          `INSERT INTO property.sr_survey_followup (survey_id, request_id, action_group_id, assignee_user_id, due_at)
           SELECT $1, $2, g.id, g.leader_user_id, property.sla_add_business_days(now(), $3)
             FROM (SELECT $4::uuid AS gid) x LEFT JOIN property.sr_action_group g ON g.id = x.gid
           ON CONFLICT (survey_id) DO NOTHING RETURNING *`,
          [row.id, row.request_id, Number(s?.followup_days ?? 2), row.action_group_id])).rows[0];
      }
      return { row, followup };
    });
    if (!done) return this.publicForm(token);
    if (done.followup) await this.tellLeader(v.council, done.row, done.followup).catch((e) => this.log.warn(`Follow up email not queued: ${e?.message || e}`));
    return this.page('Thank you', '<p>Thank you. Your answers have been sent to the council. You can close this page.</p>');
  }

  /** The team leader hears about a low score; without one, the team's inbox. */
  private async tellLeader(council: string, row: any, f: any) {
    const [t] = await this.tenant.query<any>(council,
      `SELECT sr.reference_number AS reference, ty.name AS type, g.name AS team, g.email AS team_email, u.email AS leader_email, u.display_name AS leader
         FROM property.service_request sr LEFT JOIN property.sr_request_type ty ON ty.id=sr.type_id
         LEFT JOIN property.sr_action_group g ON g.id=$2 LEFT JOIN platform.app_user u ON u.id=g.leader_user_id WHERE sr.id=$1`, [row.request_id, f.action_group_id]);
    const to = t?.leader_email || t?.team_email;
    if (!to) return;
    const html = `<p>A customer gave ${esc(t.reference)} (${esc(t.type || 'service request')}) a score of ${esc(row.score)} out of 5 in the survey after it was finished.</p>
<p>Please follow it up by ${esc(new Date(f.due_at).toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric', month: 'long', year: 'numeric' }))}. It is listed under Service Requests, Surveys, Follow ups.</p>`;
    await this.email.sendQueued(council, { to, subject: `${t.reference}: a low survey score to follow up`, html }, { logComms: false, dedupeKey: `survey-followup:${f.id}` });
  }

  // ===========================================================================
  //  STAFF: RESULTS, FOLLOW UPS AND REPORTS
  // ===========================================================================
  private readonly COLS = `s.id, s.request_id AS "requestId", sr.reference_number AS reference, t.name AS type, g.name AS team,
    COALESCE(u.display_name, sr.officer_name) AS officer, s.status, s.reason, s.sent_at AS "sentAt", s.expires_at AS "expiresAt",
    s.responded_at AS "respondedAt", s.answers, s.score::float AS score, s.is_low AS "isLow", s.created_at AS "createdAt"`;
  private readonly FROM = `FROM property.sr_survey s JOIN property.service_request sr ON sr.id=s.request_id
    LEFT JOIN property.sr_request_type t ON t.id=s.type_id LEFT JOIN property.sr_action_group g ON g.id=s.action_group_id
    LEFT JOIN platform.app_user u ON u.id=s.officer_user_id`;

  async forRequest(council: string, requestId: string) {
    if (!UUID.test(String(requestId))) throw new NotFoundException('Request not found');
    const [row] = await this.tenant.query<any>(council, `SELECT ${this.COLS} ${this.FROM} WHERE s.request_id=$1`, [requestId]);
    if (!row) return { survey: null };
    const [f] = await this.tenant.query<any>(council, `SELECT id, status, due_at AS "dueAt", note FROM property.sr_survey_followup WHERE survey_id=$1`, [row.id]);
    return { survey: row, followup: f || null, labels: await this.labels(council) };
  }

  async forCustomer(council: string, customerId: string) {
    if (!UUID.test(String(customerId))) throw new NotFoundException('Customer not found');
    return this.tenant.query(council, `SELECT ${this.COLS} ${this.FROM} WHERE s.customer_id=$1 AND s.status='responded' ORDER BY s.responded_at DESC LIMIT 50`, [customerId]);
  }

  private async labels(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT code, label FROM property.sr_survey_question`);
    return Object.fromEntries(rows.map((r: any) => [r.code, r.label]));
  }

  async list(council: string, q: any) {
    const where: string[] = ['1=1']; const p: any[] = [];
    if (q?.status) { p.push(String(q.status)); where.push(`s.status=$${p.length}`); }
    if (q?.low === 'true') where.push('s.is_low');
    const rows = await this.tenant.query(council, `SELECT ${this.COLS} ${this.FROM} WHERE ${where.join(' AND ')} ORDER BY s.created_at DESC LIMIT 500`, p);
    return { rows, labels: await this.labels(council) };
  }

  followups(council: string, q: any) {
    const open = q?.status !== 'all';
    return this.tenant.query(council,
      `SELECT f.id, f.status, f.due_at AS "dueAt", f.note, f.done_at AS "doneAt", f.request_id AS "requestId", sr.reference_number AS reference,
              t.name AS type, g.name AS team, u.display_name AS assignee, s.score::float AS score, s.answers, s.responded_at AS "respondedAt",
              (f.status='open' AND f.due_at < now()) AS overdue
         FROM property.sr_survey_followup f JOIN property.sr_survey s ON s.id=f.survey_id
         JOIN property.service_request sr ON sr.id=f.request_id LEFT JOIN property.sr_request_type t ON t.id=sr.type_id
         LEFT JOIN property.sr_action_group g ON g.id=f.action_group_id LEFT JOIN platform.app_user u ON u.id=f.assignee_user_id
        ${open ? `WHERE f.status='open'` : ''} ORDER BY f.status, f.due_at NULLS LAST LIMIT 500`);
  }

  async completeFollowup(council: string, user: string | null, id: string, dto: any) {
    if (!UUID.test(String(id))) throw new NotFoundException('Follow up not found');
    const note = String(dto?.note || '').trim();
    if (!note) throw new BadRequestException('Say what was done to follow it up.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.sr_survey_followup SET status='done', note=$2, done_at=now(), done_by=$3 WHERE id=$1 AND status='open' RETURNING id`, [id, note, user]));
    if (!r.rowCount) throw new NotFoundException('This follow up is not open.');
    return { ok: true };
  }

  async report(council: string, q: any) {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(q?.from || '')) ? q.from : new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(q?.to || '')) ? q.to : new Date().toISOString().slice(0, 10);
    const base = `${this.FROM} WHERE s.created_at >= $1::date AND s.created_at < $2::date + 1 AND s.status IN ('sent','responded','expired')`;
    const agg = `count(*)::int AS sent, count(*) FILTER (WHERE s.status='responded')::int AS responded,
                 round(avg(s.score) FILTER (WHERE s.status='responded'), 1)::float AS "averageScore",
                 count(*) FILTER (WHERE s.is_low)::int AS low`;
    const [total] = await this.tenant.query<any>(council, `SELECT ${agg} ${base}`, [from, to]);
    const by = (col: string) => this.tenant.query(council, `SELECT COALESCE(${col}, 'Not set') AS name, ${agg} ${base} GROUP BY 1 ORDER BY 2 DESC, 1`, [from, to]);
    const rate = total.sent ? Math.round((1000 * total.responded) / total.sent) / 10 : null;
    return { from, to, total: { ...total, responseRatePercent: rate }, byType: await by('t.name'), byTeam: await by('g.name'), byOfficer: await by('COALESCE(u.display_name, sr.officer_name)') };
  }
}

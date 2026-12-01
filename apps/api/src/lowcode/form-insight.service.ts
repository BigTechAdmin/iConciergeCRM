import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * FORM BUILDER: DRAFTS, ANALYTICS AND PROCESSING (FRM-07, build 45)
 *
 * WHAT HAPPENS BEFORE A FORM IS SENT. The app and the staff screens report,
 * per visit (a session id the screen makes up when the form opens): the form
 * was viewed, started (the first answer), which page and field were reached,
 * saved for later, and submitted. Never what was typed: a field is reported
 * by its key, a page by its number and heading. From that: views, starts,
 * saves, submissions, completion rate, average time to complete, and where
 * people stop, by page and by field, for each form and each version.
 *
 * A PAGE is a top-level section of the form, as the designer laid it out.
 * A visit is ABANDONED when it started, was not submitted, and has had
 * nothing for thirty minutes.
 *
 * WHAT HAPPENS AFTER. Each form has stages (Received, In progress, Completed
 * by default, or the council's own) and a service level in days. Officers move
 * a submission through the stages with a note, and the last stage records the
 * outcome. Reported: time in each stage, service level met or missed, and
 * outcomes.
 * ===========================================================================*/

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVENTS = ['view', 'start', 'page', 'field', 'save', 'submit'];
const D = /^\d{4}-\d{2}-\d{2}$/;
const ABANDON_MINUTES = 30;

@Injectable()
export class FormInsightService {
  constructor(private readonly tenant: TenantService) {}

  // ---- Events ------------------------------------------------------------------
  async record(council: string, key: string, b: any, channel: 'app' | 'staff') {
    const events = Array.isArray(b?.events) ? b.events.slice(0, 50) : [b];
    const sessionId = String(b?.sessionId || '');
    if (!UUID.test(sessionId)) throw new BadRequestException('A session id is needed.');
    const [n] = await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM meta.screen_event WHERE session_id=$1`, [sessionId]);
    if (n.n > 1000) return { recorded: 0 };
    const [scr] = await this.tenant.query<any>(council, `SELECT 1 FROM meta.screen WHERE key=$1 AND is_active`, [key]);
    if (!scr) throw new NotFoundException('This screen is not available');
    let recorded = 0;
    for (const e of events) {
      const event = String(e?.event || '');
      if (!EVENTS.includes(event)) continue;
      const page = Number.isInteger(Number(e?.page)) && Number(e.page) >= 0 && Number(e.page) < 100 ? Number(e.page) : null;
      const field = e?.field ? String(e.field).replace(/[^A-Za-z0-9_]/g, '').slice(0, 60) || null : null;
      await this.tenant.query(council, `INSERT INTO meta.screen_event (screen_key, version, session_id, event, page, page_title, field, channel) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [key, Number.isInteger(Number(b?.version)) ? Number(b.version) : null, sessionId, event, page, e?.pageTitle ? String(e.pageTitle).slice(0, 120) : null, field, channel]);
      recorded++;
    }
    return { recorded };
  }

  // ---- Drafts ------------------------------------------------------------------
  private whoCol(who: { customerId?: string | null; userId?: string | null }) {
    if (who.customerId) return { col: 'customer_id', id: who.customerId };
    if (who.userId) return { col: 'user_id', id: who.userId };
    throw new BadRequestException('Sign in first.');
  }

  async draft(council: string, key: string, who: { customerId?: string | null; userId?: string | null }) {
    const w = this.whoCol(who);
    const [d] = await this.tenant.query<any>(council, `SELECT data, session_id AS "sessionId", updated_at AS "updatedAt" FROM meta.screen_draft WHERE screen_key=$1 AND ${w.col}=$2`, [key, w.id]);
    return d || null;
  }

  async saveDraft(council: string, key: string, who: { customerId?: string | null; userId?: string | null }, b: any) {
    const w = this.whoCol(who);
    const [scr] = await this.tenant.query<any>(council, `SELECT 1 FROM meta.screen WHERE key=$1 AND is_active`, [key]);
    if (!scr) throw new NotFoundException('This screen is not available');
    const data = b?.data && typeof b.data === 'object' && !Array.isArray(b.data) ? b.data : {};
    for (const [k, v] of Object.entries(data)) if (v && typeof v === 'object' && (v as any).strokes) delete (data as any)[k]; // a signature is given when sending, never kept in a draft
    if (JSON.stringify(data).length > 200_000) throw new BadRequestException('That draft is too large to keep.');
    const sid = UUID.test(String(b?.sessionId || '')) ? b.sessionId : null;
    await this.tenant.query(council,
      `INSERT INTO meta.screen_draft (screen_key, ${w.col}, session_id, data, updated_at) VALUES ($1,$2,$3,$4::jsonb, now())
       ON CONFLICT (screen_key, ${w.col}) WHERE ${w.col} IS NOT NULL DO UPDATE SET data=EXCLUDED.data, session_id=EXCLUDED.session_id, updated_at=now()`,
      [key, w.id, sid, JSON.stringify(data)]);
    if (sid) await this.tenant.query(council, `INSERT INTO meta.screen_event (screen_key, session_id, event, channel) VALUES ($1,$2,'save',$3)`, [key, sid, who.customerId ? 'app' : 'staff']);
    return { saved: true };
  }

  async clearDraft(council: string, key: string, who: { customerId?: string | null; userId?: string | null }) {
    const w = this.whoCol(who);
    await this.tenant.query(council, `UPDATE meta.screen_draft SET data='{}'::jsonb, updated_at=now() WHERE screen_key=$1 AND ${w.col}=$2`, [key, w.id]);
    return { cleared: true };
  }

  // ---- Analytics -----------------------------------------------------------------
  async analytics(council: string, key: string, q: any = {}) {
    const [scr] = await this.tenant.query<any>(council, `SELECT id, name, sla_days, stages FROM meta.screen WHERE key=$1`, [key]);
    if (!scr) throw new NotFoundException('That form was not found.');
    const args: any[] = [key]; const w: string[] = ['e.screen_key=$1'];
    if (q?.version && Number.isInteger(Number(q.version))) { args.push(Number(q.version)); w.push(`e.version=$${args.length}`); }
    if (q?.from && D.test(q.from)) { args.push(q.from); w.push(`e.at >= $${args.length}::date`); }
    if (q?.to && D.test(q.to)) { args.push(q.to); w.push(`e.at < $${args.length}::date + 1`); }
    const where = w.join(' AND ');
    const sessions = await this.tenant.query<any>(council,
      `SELECT e.session_id AS id, min(e.version) AS version,
              bool_or(e.event='view') AS viewed, bool_or(e.event='start') AS started, bool_or(e.event='save') AS saved, bool_or(e.event='submit') AS submitted,
              min(e.at) FILTER (WHERE e.event='start') AS started_at, min(e.at) FILTER (WHERE e.event='submit') AS submitted_at, max(e.at) AS last_at,
              max(e.page) FILTER (WHERE e.event IN ('page','field')) AS max_page,
              (array_agg(e.field ORDER BY e.at DESC) FILTER (WHERE e.event='field'))[1] AS last_field,
              (array_agg(e.page ORDER BY e.at DESC) FILTER (WHERE e.event IN ('page','field')))[1] AS last_page
         FROM meta.screen_event e WHERE ${where} GROUP BY e.session_id`, args);
    const titles = await this.tenant.query<any>(council, `SELECT DISTINCT ON (page) page, page_title FROM meta.screen_event WHERE screen_key=$1 AND page IS NOT NULL AND page_title IS NOT NULL ORDER BY page, at DESC`, [key]);
    const titleOf = (p: number) => titles.find((t) => t.page === p)?.page_title || `Page ${p + 1}`;
    const stale = Date.now() - ABANDON_MINUTES * 60_000;
    const summarise = (list: any[]) => {
      const started = list.filter((s) => s.started || s.submitted);
      const submitted = list.filter((s) => s.submitted);
      const abandoned = started.filter((s) => !s.submitted && new Date(s.last_at).getTime() < stale);
      const times = submitted.filter((s) => s.started_at && s.submitted_at).map((s) => (new Date(s.submitted_at).getTime() - new Date(s.started_at).getTime()) / 1000).filter((x) => x >= 0);
      const byPage = new Map<number, number>(); const byField = new Map<string, number>();
      for (const s of abandoned) { const p = s.last_page ?? s.max_page ?? 0; byPage.set(p, (byPage.get(p) || 0) + 1); if (s.last_field) byField.set(s.last_field, (byField.get(s.last_field) || 0) + 1); }
      const pages = [...byPage.entries()].sort((a, b) => a[0] - b[0]).map(([p, n]) => ({ page: p + 1, title: titleOf(p), abandoned: n, share: abandoned.length ? Math.round((n / abandoned.length) * 1000) / 10 : 0 }));
      const worst = [...pages].sort((a, b) => b.abandoned - a.abandoned)[0] || null;
      return {
        views: list.filter((s) => s.viewed).length, starts: started.length, saves: list.filter((s) => s.saved).length, submissions: submitted.length, abandoned: abandoned.length,
        completionRate: started.length ? Math.round((submitted.length / started.length) * 1000) / 10 : null,
        averageSeconds: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null,
        dropOffByPage: pages, mostAbandonedPage: worst,
        dropOffByField: [...byField.entries()].sort((a, b) => b[1] - a[1]).map(([field, n]) => ({ field, abandoned: n })),
      };
    };
    const versions = [...new Set(sessions.map((s) => s.version).filter((v) => v != null))].sort((a, b) => a - b);
    const fieldLabels = await this.labels(council, key);
    const all = summarise(sessions);
    all.dropOffByField = all.dropOffByField.map((f: any) => ({ ...f, label: fieldLabels[f.field] || f.field }));
    return {
      form: { key, name: scr.name, slaDays: scr.sla_days, stages: scr.stages },
      ...all,
      byVersion: versions.map((v) => ({ version: v, ...summarise(sessions.filter((s) => s.version === v)) })),
      processing: await this.processing(council, key, scr),
    };
  }

  private async labels(council: string, key: string): Promise<Record<string, string>> {
    const [v] = await this.tenant.query<any>(council, `SELECT sv.layout FROM meta.screen_version sv JOIN meta.screen s ON s.id=sv.screen_id WHERE s.key=$1 ORDER BY (sv.state='published') DESC, sv.version DESC LIMIT 1`, [key]);
    const out: Record<string, string> = {};
    const walk = (n: any) => { if (!n) return; if (n.key) out[n.key] = n.label || n.key; for (const c of n.children || []) walk(c); };
    walk(v?.layout);
    return out;
  }

  async processing(council: string, key: string, scr: any) {
    const stages: string[] = scr.stages || ['Received', 'In progress', 'Completed'];
    const subs = await this.tenant.query<any>(council, `SELECT id, created_at, closed_at, stage, outcome FROM meta.screen_submission WHERE screen_key=$1`, [key]);
    const moves = await this.tenant.query<any>(council,
      `SELECT st.submission_id, st.stage, st.entered_at FROM meta.screen_submission_stage st JOIN meta.screen_submission s ON s.id=st.submission_id WHERE s.screen_key=$1 ORDER BY st.submission_id, st.entered_at`, [key]);
    const time = new Map<string, number[]>();
    const bySub = new Map<string, any[]>();
    for (const m of moves) { const l = bySub.get(m.submission_id) || []; l.push(m); bySub.set(m.submission_id, l); }
    for (const s of subs) {
      const l = bySub.get(s.id) || [];
      for (let i = 0; i < l.length; i++) {
        const end = l[i + 1]?.entered_at || s.closed_at || (i === l.length - 1 && !s.closed_at ? new Date() : null);
        if (!end) continue;
        const h = (new Date(end).getTime() - new Date(l[i].entered_at).getTime()) / 3_600_000;
        if (l[i].stage === stages[stages.length - 1] && s.closed_at) continue;
        const t = time.get(l[i].stage) || []; t.push(h); time.set(l[i].stage, t);
      }
    }
    const sla = scr.sla_days ? Number(scr.sla_days) : null;
    const closed = subs.filter((s) => s.closed_at);
    const days = (s: any) => (new Date(s.closed_at || Date.now()).getTime() - new Date(s.created_at).getTime()) / 86_400_000;
    const met = sla ? closed.filter((s) => days(s) <= sla).length : null;
    const outcomes = new Map<string, number>();
    for (const s of closed) outcomes.set(s.outcome || 'Not recorded', (outcomes.get(s.outcome || 'Not recorded') || 0) + 1);
    return {
      submissions: subs.length, open: subs.length - closed.length, closed: closed.length,
      byStage: stages.map((st) => ({ stage: st, now: subs.filter((s) => s.stage === st && !s.closed_at).length, averageHours: time.get(st)?.length ? Math.round((time.get(st)!.reduce((a, b) => a + b, 0) / time.get(st)!.length) * 10) / 10 : null })),
      slaDays: sla, slaMet: met, slaMissed: sla ? closed.length - (met || 0) : null, overdueOpen: sla ? subs.filter((s) => !s.closed_at && days(s) > sla).length : null,
      slaCompliance: sla && closed.length ? Math.round(((met || 0) / closed.length) * 1000) / 10 : null,
      outcomes: [...outcomes.entries()].map(([outcome, count]) => ({ outcome, count })),
    };
  }

  async saveProcessing(council: string, user: string | null, key: string, b: any) {
    const stages = (Array.isArray(b?.stages) ? b.stages : []).map((x: any) => String(x || '').trim().slice(0, 60)).filter(Boolean);
    if (stages.length && (stages.length < 2 || stages.length > 10)) throw new BadRequestException('A form has between two and ten stages.');
    if (stages.length && new Set(stages).size !== stages.length) throw new BadRequestException('Two stages have the same name.');
    const sla = b?.slaDays === null || b?.slaDays === '' ? null : Math.round(Number(b?.slaDays));
    if (sla != null && (!Number.isFinite(sla) || sla < 1 || sla > 365)) throw new BadRequestException('The service level is between 1 and 365 days.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE meta.screen SET sla_days=$2, stages=COALESCE($3, stages) WHERE key=$1 RETURNING key`, [key, sla, stages.length ? stages : null]));
    if (!r.rowCount) throw new NotFoundException('That form was not found.');
    return { ok: true };
  }

  async moveStage(council: string, user: string | null, key: string, submissionId: string, b: any) {
    if (!UUID.test(submissionId)) throw new NotFoundException('That submission was not found.');
    const [scr] = await this.tenant.query<any>(council, `SELECT stages FROM meta.screen WHERE key=$1`, [key]);
    const [s] = await this.tenant.query<any>(council, `SELECT id, stage, closed_at FROM meta.screen_submission WHERE id=$1 AND screen_key=$2`, [submissionId, key]);
    if (!scr || !s) throw new NotFoundException('That submission was not found.');
    const stages: string[] = scr.stages;
    const to = String(b?.stage || '');
    if (!stages.includes(to)) throw new BadRequestException(`Choose one of this form's stages: ${stages.join(', ')}.`);
    if (to === s.stage) throw new BadRequestException(`It is already at ${to}.`);
    const last = to === stages[stages.length - 1];
    const outcome = last ? String(b?.outcome || '').trim().slice(0, 120) : null;
    if (last && !outcome) throw new BadRequestException('Record the outcome when the submission reaches its last stage.');
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE meta.screen_submission SET stage=$2, outcome=CASE WHEN $3::text IS NULL THEN outcome ELSE $3 END, closed_at=CASE WHEN $4 THEN now() ELSE NULL END WHERE id=$1`, [submissionId, to, outcome, last]);
      await c.query(`INSERT INTO meta.screen_submission_stage (submission_id, stage, note, entered_by) VALUES ($1,$2,$3,$4)`, [submissionId, to, b?.note ? String(b.note).slice(0, 1000) : null, user]);
    });
    return { ok: true, stage: to, closed: last };
  }

  async history(council: string, key: string, submissionId: string) {
    return this.tenant.query(council,
      `SELECT st.stage, st.note, st.entered_at AS "enteredAt", u.display_name AS "by" FROM meta.screen_submission_stage st
         JOIN meta.screen_submission s ON s.id=st.submission_id LEFT JOIN platform.app_user u ON u.id=st.entered_by
        WHERE st.submission_id=$1 AND s.screen_key=$2 ORDER BY st.entered_at`, [submissionId, key]);
  }

  async signature(council: string, key: string, submissionId: string, field: string) {
    const [r] = await this.tenant.query<any>(council,
      `SELECT g.signature_png, g.signer_name, g.method, g.signed_at, g.ip, g.device, g.hash FROM meta.screen_signature g JOIN meta.screen_submission s ON s.id=g.submission_id
        WHERE g.submission_id=$1 AND g.field=$2 AND s.screen_key=$3`, [submissionId, field, key]);
    if (!r) throw new NotFoundException('That signature was not found.');
    return { signedBy: r.signer_name, method: r.method, signedAt: r.signed_at, ip: r.ip, device: r.device, hash: r.hash, pngBase64: r.signature_png ? (r.signature_png as Buffer).toString('base64') : null };
  }
}

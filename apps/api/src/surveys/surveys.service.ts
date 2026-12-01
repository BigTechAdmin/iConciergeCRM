import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import * as QRCode from 'qrcode';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { SmsService } from '../sms/sms.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SubBrandsService, Scope } from '../subbrands/sub-brands.service';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';
import { QTYPES, QType } from './survey-logic';

/* =============================================================================
 * SURVEYS: DESIGN AND DISTRIBUTION (SRV-01 and SRV-02, build 44; migration 0506)
 *
 * The general survey builder. It is NOT the five question survey sent after a
 * request is finalised (servicerequests/survey.service.ts, CRM-10), which stays
 * as it is, and NOT the consultation survey on an engagement project
 * (community.service.ts saveSurvey), which belongs to its project. A council
 * that wants a longer survey after a request uses a trigger here instead, and
 * the screen says so when both are switched on.
 *
 * DESIGN. Pages in order, questions on pages, optional section headings within
 * a page. Ten question types. A question can show only when earlier answers say
 * so; a page can send the respondent on to a later page or to the end. Earlier
 * answers can be piped into later wording as {{code}}. Translations sit beside
 * the English on every survey, page and question.
 *
 * QUESTIONS THAT HAVE BEEN ANSWERED ARE KEPT. Taking a question out of a survey
 * that somebody has answered retires it (is_active false), so the answers stay
 * on the record and in the report; a question nobody answered is deleted. A
 * question's type cannot change once it has answers: a rating of 4 is not an
 * answer to a date question.
 *
 * DISTRIBUTION. A public link and its QR code (PNG and SVG), the portal and the
 * app, email and SMS invitations with their own one-person link, and triggers
 * from requests, bookings, permits and forms with sampling and a cap on how
 * often one person is asked. Every message goes through the outbound gate and
 * the council's own email and SMS settings; a test system sends nothing.
 * ===========================================================================*/

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE = /^[A-Za-z][A-Za-z0-9_]{0,30}$/;
const D = /^\d{4}-\d{2}-\d{2}$/;
const LANG = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
const txt = (v: any, n = 2000) => { const s = String(v ?? '').trim(); return s ? s.slice(0, n) : null; };
const esc = (s: any) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as any)[c]);
const list = (v: any, n = 40) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\r?\n|,/) : []).map((x: any) => String(x ?? '').trim()).filter(Boolean).slice(0, n).map((x: string) => x.slice(0, 200));
export const mask = (a: string | null) => {
  if (!a) return null;
  if (a.includes('@')) { const [u, d] = a.split('@'); return `${u.slice(0, 1)}***@${d}`; }
  return a.length > 4 ? `${'*'.repeat(Math.max(0, a.length - 3))}${a.slice(-3)}` : '***';
};
export const EVENT_LABEL: Record<string, string> = {
  request_finalised: 'A service request is finalised', booking_completed: 'A venue booking is completed',
  permit_issued: 'A permit is issued', form_submitted: 'A form is submitted',
};

/* The public address of a survey. Residents open it on the API's own origin
   (the page is served by the API, like the room panel), so it is the API base. */
export function surveyBase() { return String(process.env.PUBLIC_API_URL || process.env.LGERP_PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, ''); }

@Injectable()
export class SurveysService implements OnModuleInit {
  private readonly log = new Logger('Surveys');
  constructor(
    private readonly tenant: TenantService,
    private readonly brands: SubBrandsService,
    private readonly email: EmailService,
    private readonly sms: SmsService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly maintenance?: MaintenanceService,
  ) {}

  onModuleInit() {
    this.maintenance?.onCouncilTick('surveys.distribute', async (council) => {
      await this.runTriggers(council).catch((e) => this.log.warn(`survey triggers ${council}: ${e?.message || e}`));
      await this.sendReminders(council).catch((e) => this.log.warn(`survey reminders ${council}: ${e?.message || e}`));
    });
  }

  // ===========================================================================
  //  SETTINGS
  // ===========================================================================
  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT triggers_enabled AS "triggersEnabled", reminder_days AS "reminderDays", max_reminders AS "maxReminders",
              sentiment_engine AS "sentimentEngine", languages FROM property.svy_settings WHERE id=1`);
    const wards = await this.tenant.query(council, `SELECT suburb, ward FROM property.svy_suburb_ward ORDER BY ward, suburb`);
    const [crm] = await this.tenant.query<any>(council, `SELECT is_enabled AS "on" FROM property.sr_survey_settings WHERE id=1`).catch(() => [] as any[]);
    return { ...(s || {}), wards, postServiceSurveyOn: !!crm?.on };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const int = (v: any, lo: number, hi: number) => (v === undefined || v === null || v === '' ? null : Math.max(lo, Math.min(hi, Math.round(Number(v)) || lo)));
    const langs = list(dto?.languages, 12).map((l) => l.toLowerCase()).filter((l) => LANG.test(l));
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.svy_settings SET triggers_enabled=COALESCE($1, triggers_enabled), reminder_days=COALESCE($2, reminder_days),
          max_reminders=COALESCE($3, max_reminders), sentiment_engine=COALESCE($4, sentiment_engine), languages=COALESCE($5, languages), updated_at=now() WHERE id=1`,
        [typeof dto?.triggersEnabled === 'boolean' ? dto.triggersEnabled : null, int(dto?.reminderDays, 1, 60), int(dto?.maxReminders, 0, 3),
         ['auto', 'lexicon'].includes(dto?.sentimentEngine) ? dto.sentimentEngine : null, langs.length ? Array.from(new Set(['en', ...langs])) : null]);
      if (Array.isArray(dto?.wards)) {
        await c.query(`DELETE FROM property.svy_suburb_ward`);
        for (const w of dto.wards.slice(0, 2000)) {
          const s = txt(w?.suburb, 120); const ward = txt(w?.ward, 120);
          if (s && ward) await c.query(`INSERT INTO property.svy_suburb_ward (suburb, ward) VALUES ($1,$2) ON CONFLICT (suburb) DO UPDATE SET ward=EXCLUDED.ward`, [s, ward]);
        }
      }
    });
    return this.settings(council);
  }

  // ===========================================================================
  //  SURVEYS
  // ===========================================================================
  private async scopeOf(council: string, user: string | null): Promise<Scope> { return this.brands.scope(council, user); }

  async list(council: string, user: string | null, q: any = {}) {
    const scope = await this.scopeOf(council, user);
    const args: any[] = []; const where: string[] = [];
    if (scope) { args.push(scope); where.push(`s.sub_brand_id = ANY($${args.length}::uuid[])`); }
    if (['draft', 'open', 'closed'].includes(q?.status)) { args.push(q.status); where.push(`s.status=$${args.length}`); }
    return this.tenant.query(council,
      `SELECT s.id, s.reference, s.title, s.status, s.layout, s.response_mode AS "responseMode", s.languages, s.in_portal AS "inPortal", s.in_app AS "inApp",
              s.opens_on AS "opensOn", s.closes_on AS "closesOn", s.sub_brand_id AS "subBrandId", b.name AS "brand", s.updated_at AS "updatedAt",
              (SELECT count(*)::int FROM property.svy_question q WHERE q.survey_id=s.id AND q.is_active) AS "questions",
              (SELECT count(*)::int FROM property.svy_response r WHERE r.survey_id=s.id AND r.status='complete') AS "responses",
              (SELECT count(*)::int FROM property.svy_invitation i WHERE i.survey_id=s.id AND i.status IN ('sent','responded')) AS "invited",
              (SELECT count(*)::int FROM property.svy_trigger t WHERE t.survey_id=s.id AND t.is_active) AS "triggers"
         FROM property.svy_survey s LEFT JOIN property.sub_brand b ON b.id=s.sub_brand_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY s.status='open' DESC, s.updated_at DESC LIMIT 500`, args);
  }

  /** The survey row, checked against the officer's brand scope. */
  async row(council: string, user: string | null, id: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('That survey was not found.');
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.svy_survey WHERE id=$1`, [id]);
    if (!s) throw new NotFoundException('That survey was not found.');
    const scope = await this.scopeOf(council, user);
    this.brands.assertMay(scope, s.sub_brand_id, 'that survey');
    return s;
  }

  shapeSurvey(s: any) {
    return {
      id: s.id, reference: s.reference, title: s.title, intro: s.intro, thanks: s.thanks, status: s.status, subBrandId: s.sub_brand_id,
      layout: s.layout, showProgress: s.show_progress, responseMode: s.response_mode, languages: s.languages, defaultLanguage: s.default_language,
      translations: s.translations || {}, brandColour: s.brand_colour, publicToken: s.public_token, inPortal: s.in_portal, inApp: s.in_app,
      opensOn: s.opens_on, closesOn: s.closes_on,
    };
  }

  async structure(council: string, surveyId: string, opts: { activeOnly?: boolean } = {}) {
    const pages = await this.tenant.query<any>(council,
      `SELECT id, seq, title, description, skip_rules AS "skipRules", translations FROM property.svy_page WHERE survey_id=$1 ORDER BY seq`, [surveyId]);
    const questions = await this.tenant.query<any>(council,
      `SELECT q.id, q.page_id AS "pageId", q.seq, q.code, q.section, q.qtype, q.prompt, q.help, q.required, q.options, q.matrix_rows AS "matrixRows",
              q.scale_max AS "scaleMax", q.low_label AS "lowLabel", q.high_label AS "highLabel", q.show_if AS "showIf", q.translations, q.library_id AS "libraryId",
              q.is_active AS "isActive", (SELECT count(*)::int FROM property.svy_answer a WHERE a.question_id=q.id) AS "answers"
         FROM property.svy_question q WHERE q.survey_id=$1 ${opts.activeOnly ? 'AND q.is_active' : ''} ORDER BY q.seq`, [surveyId]);
    return { pages, questions };
  }

  async get(council: string, user: string | null, id: string) {
    const s = await this.row(council, user, id);
    const st = await this.structure(council, id);
    const base = surveyBase();
    return {
      ...this.shapeSurvey(s), ...st,
      publicLink: `${base}/api/public/surveys/${encodeURIComponent(council)}/${s.public_token}/page`,
      qtypes: QTYPES,
    };
  }

  async save(council: string, user: string | null, dto: any) {
    const scope = await this.scopeOf(council, user);
    const title = txt(dto?.title, 200); if (!title) throw new BadRequestException('A survey needs a title.');
    let brand: string | null;
    if (dto?.id) {
      const cur = await this.row(council, user, dto.id);
      brand = dto.subBrandId === undefined ? cur.sub_brand_id : this.brands.brandFor(scope, dto.subBrandId);
    } else brand = this.brands.brandFor(scope, dto?.subBrandId);
    const langs = Array.from(new Set(['en', ...list(dto?.languages, 12).map((l) => l.toLowerCase()).filter((l) => LANG.test(l))]));
    const defLang = langs.includes(String(dto?.defaultLanguage)) ? String(dto.defaultLanguage) : 'en';
    const tr = this.cleanTranslations(dto?.translations, ['title', 'intro', 'thanks'], langs);
    const colour = /^#[0-9A-Fa-f]{6}$/.test(String(dto?.brandColour || '')) ? dto.brandColour : null;
    const opens = D.test(String(dto?.opensOn || '')) ? dto.opensOn : null;
    const closes = D.test(String(dto?.closesOn || '')) ? dto.closesOn : null;
    if (opens && closes && closes < opens) throw new BadRequestException('The survey closes before it opens.');
    const vals = [title, txt(dto?.intro, 4000), txt(dto?.thanks, 2000), brand, dto?.layout === 'single' ? 'single' : 'paged', dto?.showProgress !== false,
      dto?.responseMode === 'authenticated' ? 'authenticated' : 'anonymous', langs, defLang, JSON.stringify(tr), colour, dto?.inPortal === true, dto?.inApp === true, opens, closes];
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(`UPDATE property.svy_survey SET title=$2, intro=$3, thanks=$4, sub_brand_id=$5, layout=$6, show_progress=$7, response_mode=$8, languages=$9,
            default_language=$10, translations=$11::jsonb, brand_colour=$12, in_portal=$13, in_app=$14, opens_on=$15, closes_on=$16 WHERE id=$1`, [dto.id, ...vals]);
        return { id: dto.id as string };
      }
      const ref = `SVY-${String((await c.query(`SELECT nextval('meta.seq_svy_survey') AS n`)).rows[0].n).padStart(5, '0')}`;
      const r = await c.query(`INSERT INTO property.svy_survey (reference, title, intro, thanks, sub_brand_id, layout, show_progress, response_mode, languages, default_language,
          translations, brand_colour, in_portal, in_app, opens_on, closes_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17) RETURNING id`,
        [ref, ...vals, user]);
      const sid = r.rows[0].id as string;
      await c.query(`INSERT INTO property.svy_page (survey_id, seq, title) VALUES ($1, 10, NULL)`, [sid]);
      return { id: sid, reference: ref };
    });
  }

  private cleanTranslations(v: any, fields: string[], langs: string[]) {
    const out: Record<string, any> = {};
    if (!v || typeof v !== 'object') return out;
    for (const [lang, t] of Object.entries(v)) {
      if (lang === 'en' || !langs.includes(lang) || !t || typeof t !== 'object') continue;
      const o: any = {};
      for (const f of fields) {
        const x = (t as any)[f];
        if (Array.isArray(x)) { const l = list(x, 40); if (l.length) o[f] = l; } else { const s = txt(x, 4000); if (s) o[f] = s; }
      }
      if (Object.keys(o).length) out[lang] = o;
    }
    return out;
  }

  /**
   * Save the pages and questions together, as the builder holds them.
   * Pages and questions are matched by id; a new one carries a `key` instead,
   * which skip rules may name before it has an id.
   */
  async saveStructure(council: string, user: string | null, id: string, dto: any) {
    const s = await this.row(council, user, id);
    const pagesIn: any[] = Array.isArray(dto?.pages) ? dto.pages.slice(0, 60) : [];
    if (!pagesIn.length) throw new BadRequestException('A survey needs at least one page.');
    const langs: string[] = s.languages || ['en'];
    const cur = await this.structure(council, id);
    const answered = new Map(cur.questions.map((q: any) => [q.id, q]));
    const codes = new Set<string>(); let auto = 0;
    const qs: any[] = [];
    pagesIn.forEach((p, pi) => (Array.isArray(p?.questions) ? p.questions : []).slice(0, 80).forEach((q: any, qi: number) => {
      const qtype = String(q?.qtype) as QType;
      if (!QTYPES.includes(qtype)) throw new BadRequestException(`Question ${qi + 1} on page ${pi + 1} has no type.`);
      const prompt = txt(q?.prompt, 1000); if (!prompt) throw new BadRequestException(`Question ${qi + 1} on page ${pi + 1} has no wording.`);
      let code = String(q?.code || '').trim();
      if (!code) { do { auto += 1; code = `Q${auto}`; } while (codes.has(code) || cur.questions.some((x: any) => x.code === code && x.id !== q?.id)); }
      if (!CODE.test(code)) throw new BadRequestException(`"${code}" cannot be a question code: start with a letter and use letters, numbers and underscores.`);
      if (codes.has(code)) throw new BadRequestException(`Two questions have the code ${code}. Each needs its own, because later questions and the report refer to it.`);
      codes.add(code);
      const options = list(q?.options, 40);
      const rows = list(q?.matrixRows, 30);
      if (['single', 'multi', 'ranking', 'matrix'].includes(qtype) && options.length < 2) throw new BadRequestException(`"${prompt.slice(0, 60)}" needs at least two ${qtype === 'matrix' ? 'columns' : 'answers to choose from'}.`);
      if (qtype === 'matrix' && rows.length < 1) throw new BadRequestException(`"${prompt.slice(0, 60)}" needs at least one row.`);
      const prev = q?.id ? answered.get(q.id) : null;
      if (q?.id && !prev) throw new BadRequestException('A question in the builder does not belong to this survey. Reload the survey and try again.');
      if (prev && prev.answers > 0 && prev.qtype !== qtype) throw new BadRequestException(`"${prev.prompt.slice(0, 60)}" has ${prev.answers} answer(s), so its type cannot change. Retire it and add a new question instead.`);
      qs.push({ pageIdx: pi, seq: (qi + 1) * 10, id: prev ? q.id : null, code, section: txt(q?.section, 200), qtype, prompt, help: txt(q?.help, 1000), required: q?.required === true,
        options: qtype === 'rating' || qtype === 'nps' ? [] : options, rows: qtype === 'matrix' ? rows : [],
        scaleMax: qtype === 'rating' ? Math.max(3, Math.min(10, Number(q?.scaleMax) || 5)) : qtype === 'nps' ? 10 : null,
        low: txt(q?.lowLabel, 80), high: txt(q?.highLabel, 80), showIf: this.cleanGroup(q?.showIf),
        tr: this.cleanTranslations(q?.translations, ['prompt', 'help', 'options', 'matrixRows', 'lowLabel', 'highLabel', 'section'], langs),
        libraryId: UUID.test(String(q?.libraryId || '')) ? q.libraryId : null });
    }));
    /* A condition or skip rule may only look BACK: a question cannot depend on
       one that is asked after it, or the respondent could never satisfy it. */
    const order = qs.map((q) => q.code);
    for (const q of qs) for (const c of [...(q.showIf?.all || []), ...(q.showIf?.any || [])]) {
      const at = order.indexOf(c.q);
      if (at < 0) throw new BadRequestException(`"${q.prompt.slice(0, 60)}" shows only when ${c.q} is answered, but there is no question ${c.q}.`);
      if (at >= order.indexOf(q.code)) throw new BadRequestException(`"${q.prompt.slice(0, 60)}" depends on ${c.q}, which is asked at the same point or later. A question can depend only on earlier ones.`);
    }
    return this.tenant.withUser(council, user, async (c) => {
      const pageIds: string[] = []; const keyToId = new Map<string, string>();
      for (let i = 0; i < pagesIn.length; i++) {
        const p = pagesIn[i];
        const tr = this.cleanTranslations(p?.translations, ['title', 'description'], langs);
        let pid: string | null = UUID.test(String(p?.id || '')) && cur.pages.some((x: any) => x.id === p.id) ? p.id : null;
        if (pid) await c.query(`UPDATE property.svy_page SET seq=$2, title=$3, description=$4, translations=$5::jsonb WHERE id=$1`, [pid, (i + 1) * 10, txt(p?.title, 200), txt(p?.description, 2000), JSON.stringify(tr)]);
        else pid = (await c.query(`INSERT INTO property.svy_page (survey_id, seq, title, description, translations) VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING id`, [id, (i + 1) * 10, txt(p?.title, 200), txt(p?.description, 2000), JSON.stringify(tr)])).rows[0].id;
        pageIds.push(pid!); if (p?.key) keyToId.set(String(p.key), pid!); keyToId.set(pid!, pid!);
      }
      /* Skip rules once every page has an id. A rule may only send the
         respondent forward, so a survey can never loop. */
      for (let i = 0; i < pagesIn.length; i++) {
        const rules = (Array.isArray(pagesIn[i]?.skipRules) ? pagesIn[i].skipRules : []).slice(0, 10).map((r: any) => {
          const goto = r?.goto === 'end' ? 'end' : keyToId.get(String(r?.goto || ''));
          if (!goto) return null;
          if (goto !== 'end' && pageIds.indexOf(goto) <= i) throw new BadRequestException(`A rule on page ${i + 1} sends the respondent back to an earlier page. Rules can only skip forward.`);
          const when = this.cleanGroup(r?.when);
          for (const cd of [...(when?.all || []), ...(when?.any || [])]) if (!codes.has(cd.q)) throw new BadRequestException(`A rule on page ${i + 1} looks at ${cd.q}, which is not a question in this survey.`);
          return { when, goto };
        }).filter(Boolean);
        await c.query(`UPDATE property.svy_page SET skip_rules=$2::jsonb WHERE id=$1`, [pageIds[i], JSON.stringify(rules)]);
      }
      const kept = new Set<string>();
      for (const q of qs) {
        if (q.id) { await c.query(`UPDATE property.svy_question SET code='~'||id::text WHERE id=$1`, [q.id]); kept.add(q.id); }
      }
      // Codes are unique per survey; retired and moved questions free theirs first.
      for (const old of cur.questions) if (!kept.has(old.id)) await c.query(`UPDATE property.svy_question SET code='~'||id::text WHERE id=$1 AND is_active`, [old.id]);
      for (const q of qs) {
        const vals = [pageIds[q.pageIdx], q.seq, q.code, q.section, q.qtype, q.prompt, q.help, q.required, JSON.stringify(q.options), JSON.stringify(q.rows), q.scaleMax, q.low, q.high,
          q.showIf ? JSON.stringify(q.showIf) : null, JSON.stringify(q.tr), q.libraryId];
        if (q.id) await c.query(`UPDATE property.svy_question SET page_id=$2, seq=$3, code=$4, section=$5, qtype=$6, prompt=$7, help=$8, required=$9, options=$10::jsonb, matrix_rows=$11::jsonb,
            scale_max=$12, low_label=$13, high_label=$14, show_if=$15::jsonb, translations=$16::jsonb, library_id=$17, is_active=true WHERE id=$1`, [q.id, ...vals]);
        else await c.query(`INSERT INTO property.svy_question (survey_id, page_id, seq, code, section, qtype, prompt, help, required, options, matrix_rows, scale_max, low_label, high_label, show_if, translations, library_id)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14,$15::jsonb,$16::jsonb,$17)`, [id, ...vals]);
      }
      let retired = 0; let removed = 0;
      for (const old of cur.questions) {
        if (kept.has(old.id)) continue;
        if (old.answers > 0) { await c.query(`UPDATE property.svy_question SET is_active=false WHERE id=$1`, [old.id]); if (old.isActive) retired++; }
        else { await c.query(`DELETE FROM property.svy_question WHERE id=$1`, [old.id]); removed++; }
      }
      for (const p of cur.pages) {
        if (pageIds.includes(p.id)) continue;
        const left = await c.query(`SELECT 1 FROM property.svy_question WHERE page_id=$1 LIMIT 1`, [p.id]);
        if (!left.rowCount) await c.query(`DELETE FROM property.svy_page WHERE id=$1`, [p.id]);
        else await c.query(`UPDATE property.svy_page SET seq=$2, skip_rules='[]'::jsonb WHERE id=$1`, [p.id, 10000 + Number(p.seq)]);
      }
      return { ok: true, questions: qs.length, retired, removed };
    });
  }

  private cleanGroup(g: any): { all?: any[]; any?: any[] } | null {
    if (!g || typeof g !== 'object') return null;
    const ops = ['eq', 'ne', 'lt', 'gt', 'lte', 'gte', 'includes', 'answered', 'not_answered'];
    const clean = (a: any) => (Array.isArray(a) ? a : []).slice(0, 10).filter((c: any) => CODE.test(String(c?.q || '')) && ops.includes(c?.op))
      .map((c: any) => ({ q: String(c.q), op: c.op, ...(['answered', 'not_answered'].includes(c.op) ? {} : { value: String(c.value ?? '').slice(0, 200) }) }));
    const all = clean(g.all); const any = clean(g.any);
    return all.length || any.length ? { ...(all.length ? { all } : {}), ...(any.length ? { any } : {}) } : null;
  }

  async setStatus(council: string, user: string | null, id: string, action: string) {
    const s = await this.row(council, user, id);
    const to = action === 'open' || action === 'reopen' ? 'open' : action === 'close' ? 'closed' : action === 'draft' ? 'draft' : null;
    if (!to) throw new BadRequestException('Open, close or reopen.');
    if (to === 'open') {
      const [n] = await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.svy_question WHERE survey_id=$1 AND is_active`, [id]);
      if (!n?.n) throw new BadRequestException('Add at least one question before opening the survey.');
    }
    if (to === 'draft') {
      const [r] = await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.svy_response WHERE survey_id=$1`, [id]);
      if (r?.n) throw new BadRequestException(`${r.n} response(s) have been given, so the survey cannot go back to draft. Close it instead.`);
    }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.svy_survey SET status=$2 WHERE id=$1`, [id, to]));
    return { id, status: to, was: s.status };
  }

  async copy(council: string, user: string | null, id: string) {
    const s = await this.row(council, user, id);
    const st = await this.structure(council, id, { activeOnly: true });
    const created = await this.save(council, user, { ...this.shapeSurvey(s), id: undefined, title: `${s.title} (copy)`, subBrandId: s.sub_brand_id });
    const pages: any[] = st.pages.map((p: any) => ({ key: p.id, title: p.title, description: p.description, translations: p.translations, skipRules: p.skipRules,
      questions: st.questions.filter((q: any) => q.pageId === p.id).map((q: any) => ({ ...q, id: undefined })) })).filter((p: any) => p.questions.length);
    if (pages.length) {
      const fresh = await this.structure(council, created.id);
      if (fresh.pages[0]) pages[0].id = fresh.pages[0].id;
      await this.saveStructure(council, user, created.id, { pages });
    }
    return created;
  }

  // ===========================================================================
  //  THE QUESTION LIBRARY
  // ===========================================================================
  async library(council: string, user: string | null) {
    const scope = await this.scopeOf(council, user);
    return this.tenant.query(council,
      `SELECT id, category, qtype, prompt, help, options, matrix_rows AS "matrixRows", scale_max AS "scaleMax", low_label AS "lowLabel", high_label AS "highLabel",
              translations, sub_brand_id AS "subBrandId", is_active AS "isActive",
              (SELECT count(*)::int FROM property.svy_question q WHERE q.library_id=l.id) AS "usedIn"
         FROM property.svy_library_question l
        WHERE ${scope ? '(l.sub_brand_id IS NULL OR l.sub_brand_id = ANY($1::uuid[]))' : 'true'}
        ORDER BY l.is_active DESC, l.category NULLS LAST, l.prompt`, scope ? [scope] : []);
  }

  async saveLibrary(council: string, user: string | null, dto: any) {
    const scope = await this.scopeOf(council, user);
    const qtype = String(dto?.qtype) as QType;
    if (!QTYPES.includes(qtype)) throw new BadRequestException('Choose a question type.');
    const prompt = txt(dto?.prompt, 1000); if (!prompt) throw new BadRequestException('The question needs wording.');
    const options = list(dto?.options, 40);
    if (['single', 'multi', 'ranking', 'matrix'].includes(qtype) && options.length < 2) throw new BadRequestException('Give at least two answers to choose from.');
    const brand = dto?.id ? undefined : this.brands.brandFor(scope, dto?.subBrandId);
    const vals = [txt(dto?.category, 80), qtype, prompt, txt(dto?.help, 1000), JSON.stringify(options), JSON.stringify(list(dto?.matrixRows, 30)),
      qtype === 'rating' ? Math.max(3, Math.min(10, Number(dto?.scaleMax) || 5)) : qtype === 'nps' ? 10 : null, txt(dto?.lowLabel, 80), txt(dto?.highLabel, 80), dto?.isActive !== false];
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const [cur] = (await c.query(`SELECT sub_brand_id FROM property.svy_library_question WHERE id=$1`, [dto.id])).rows;
        if (!cur) throw new NotFoundException('That library question was not found.');
        if (scope && (!cur.sub_brand_id || !scope.includes(cur.sub_brand_id))) throw new BadRequestException('This library question is shared by the whole council, so only an officer who is not limited to one brand can change it.');
        await c.query(`UPDATE property.svy_library_question SET category=$2, qtype=$3, prompt=$4, help=$5, options=$6::jsonb, matrix_rows=$7::jsonb, scale_max=$8, low_label=$9, high_label=$10, is_active=$11 WHERE id=$1`, [dto.id, ...vals]);
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.svy_library_question (category, qtype, prompt, help, options, matrix_rows, scale_max, low_label, high_label, is_active, sub_brand_id)
          VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9,$10,$11) RETURNING id`, [...vals, brand]);
      return { id: r.rows[0].id };
    });
  }

  // ===========================================================================
  //  DISTRIBUTION
  // ===========================================================================
  publicLink(council: string, s: any, channel?: string) {
    return `${surveyBase()}/api/public/surveys/${encodeURIComponent(council)}/${s.public_token}/page${channel ? `?c=${channel}` : ''}`;
  }

  async distribution(council: string, user: string | null, id: string) {
    const s = await this.row(council, user, id);
    const inv = await this.tenant.query<any>(council,
      `SELECT channel, status, count(*)::int AS n FROM property.svy_invitation WHERE survey_id=$1 GROUP BY channel, status`, [id]);
    const triggers = await this.triggers(council, user, id);
    return {
      status: s.status, responseMode: s.response_mode, inPortal: s.in_portal, inApp: s.in_app,
      link: this.publicLink(council, s), qrLink: this.publicLink(council, s, 'qr'),
      embed: `<iframe src="${esc(this.publicLink(council, s))}" title="${esc(s.title)}" width="100%" height="720" style="border:0"></iframe>`,
      invitations: inv, triggers,
    };
  }

  async qr(council: string, user: string | null, id: string, format: string) {
    const s = await this.row(council, user, id);
    const link = this.publicLink(council, s, 'qr');
    if (format === 'svg') {
      const svg = await QRCode.toString(link, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
      return { filename: `${s.reference} QR code.svg`, contentType: 'image/svg+xml', contentBase64: Buffer.from(svg, 'utf8').toString('base64'), link };
    }
    const png = await QRCode.toBuffer(link, { type: 'png', errorCorrectionLevel: 'M', margin: 2, width: 1024 });
    return { filename: `${s.reference} QR code.png`, contentType: 'image/png', contentBase64: png.toString('base64'), link };
  }

  async invitations(council: string, user: string | null, id: string) {
    await this.row(council, user, id);
    const rows = await this.tenant.query<any>(council,
      `SELECT i.id, i.channel, i.status, i.error, i.to_address, i.sent_at AS "sentAt", i.reminded_at AS "remindedAt", i.reminder_count AS "reminders",
              i.source_kind AS "sourceKind", i.created_at AS "createdAt", t.event AS "trigger"
         FROM property.svy_invitation i LEFT JOIN property.svy_trigger t ON t.id=i.trigger_id
        WHERE i.survey_id=$1 ORDER BY i.created_at DESC LIMIT 1000`, [id]);
    return rows.map((r) => ({ ...r, to: mask(r.to_address), to_address: undefined, trigger: r.trigger ? EVENT_LABEL[r.trigger] : null }));
  }

  /**
   * Invite people by email or SMS: customers, community contacts, everyone in
   * segments, or addresses typed in. One invitation per person, each with its
   * own link. Somebody already invited to this survey is not invited again.
   */
  async invite(council: string, user: string | null, id: string, dto: any) {
    const s = await this.row(council, user, id);
    if (s.status !== 'open') throw new BadRequestException('Open the survey before inviting anybody, so the link works when they click it.');
    const channel = dto?.channel === 'sms' ? 'sms' : 'email';
    const scope = await this.scopeOf(council, user);
    const people: Array<{ customerId?: string | null; contactId?: string | null; to: string }> = [];
    const col = channel === 'email' ? 'email' : 'mobile';
    const cids = (Array.isArray(dto?.customerIds) ? dto.customerIds : []).filter((x: any) => UUID.test(String(x))).slice(0, 5000);
    if (cids.length) for (const r of await this.tenant.query<any>(council, `SELECT id, ${col === 'email' ? 'email' : 'coalesce(mobile, phone)'} AS a FROM property.customer WHERE id = ANY($1::uuid[]) AND erased_at IS NULL`, [cids])) if (r.a) people.push({ customerId: r.id, to: String(r.a).trim() });
    const contactCol = channel === 'email' ? 'c.email' : 'coalesce(c.mobile, c.phone)';
    const consent = channel === 'email' ? 'c.consent_email' : 'c.consent_sms';
    const ctIds = (Array.isArray(dto?.contactIds) ? dto.contactIds : []).filter((x: any) => UUID.test(String(x))).slice(0, 5000);
    const segIds = (Array.isArray(dto?.segmentIds) ? dto.segmentIds : []).filter((x: any) => UUID.test(String(x))).slice(0, 50);
    if (segIds.length) {
      const segs = await this.tenant.query<any>(council, `SELECT id, sub_brand_id FROM property.community_segment WHERE id = ANY($1::uuid[])`, [segIds]);
      for (const sg of segs) this.brands.assertMay(scope, sg.sub_brand_id, 'that list');
    }
    if (ctIds.length || segIds.length) {
      for (const r of await this.tenant.query<any>(council,
        `SELECT DISTINCT c.id, ${contactCol} AS a FROM property.community_contact c
          WHERE c.is_active AND NOT c.unsubscribed AND ${consent}
            AND (c.id = ANY($1::uuid[]) OR EXISTS (SELECT 1 FROM property.community_contact_segment cs WHERE cs.contact_id=c.id AND cs.segment_id = ANY($2::uuid[])))`, [ctIds, segIds])) {
        if (r.a) people.push({ contactId: r.id, to: String(r.a).trim() });
      }
    }
    for (const a of list(dto?.addresses, 2000)) people.push({ to: a });
    if (!people.length) throw new BadRequestException('Nobody to invite: choose customers, contacts or a list, or type addresses. Contacts are only invited when they have agreed to hear from the council this way.');
    const seen = new Set<string>(); let sent = 0, withheld = 0, failed = 0, skipped = 0;
    const already = new Set((await this.tenant.query<any>(council, `SELECT lower(to_address) AS a FROM property.svy_invitation WHERE survey_id=$1 AND to_address IS NOT NULL`, [id])).map((r) => r.a));
    for (const p of people.slice(0, 5000)) {
      const key = p.to.toLowerCase();
      if (seen.has(key)) continue; seen.add(key);
      if (channel === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.to)) { skipped++; continue; }
      if (channel === 'sms' && p.to.replace(/\D/g, '').length < 8) { skipped++; continue; }
      if (already.has(key)) { skipped++; continue; }
      const [inv] = (await this.tenant.withUser(council, user, (c) => c.query(
        `INSERT INTO property.svy_invitation (survey_id, channel, customer_id, contact_id, to_address, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, token`,
        [id, channel, p.customerId || null, p.contactId || null, p.to, user]))).rows;
      const r = await this.deliver(council, s, inv, channel, p.to, false);
      if (r === 'sent') sent++; else if (r === 'withheld') withheld++; else failed++;
    }
    return { sent, withheld, failed, skipped };
  }

  private invitationLink(council: string, token: string) {
    return `${surveyBase()}/api/public/surveys/${encodeURIComponent(council)}/i/${token}`;
  }

  /** Send one invitation or reminder and record what happened. Never throws. */
  async deliver(council: string, s: any, inv: { id: string; token: string }, channel: string, to: string, reminder: boolean): Promise<'sent' | 'withheld' | 'failed'> {
    const link = this.invitationLink(council, inv.token);
    const tr = (s.translations || {})[s.default_language] || {};
    const title = tr.title || s.title;
    let status: 'sent' | 'withheld' | 'failed' = 'failed'; let error: string | null = null;
    try {
      if (channel === 'email') {
        const body = `<p>${reminder ? 'A reminder: we would still value your views.' : 'We would value your views.'}</p>
<p>${esc(s.intro || 'It takes a few minutes.')}</p>
<p><a href="${esc(link)}" style="display:inline-block;padding:10px 18px;background:${s.brand_colour || '#2A878E'};color:#ffffff;text-decoration:none;border-radius:4px;font-weight:bold">Answer the survey</a></p>
<p style="font-size:12px;color:#52606d">Or copy this address into your browser: ${esc(link)}</p>`;
        const branded = await this.brands.renderEmail(council, s.sub_brand_id, { subject: `${reminder ? 'Reminder: ' : ''}${title}`, html: body });
        const r: any = await this.email.send(council, { to, subject: branded.subject, html: branded.html, attachments: branded.attachments, fromName: branded.fromName, fromEmail: branded.fromEmail, replyTo: branded.replyTo },
          { logComms: false });
        if (r?.sent) status = 'sent'; else { status = r?.withheld || /not set up/i.test(String(r?.reason || '')) ? 'withheld' : 'failed'; error = String(r?.reason || 'Not sent.').slice(0, 500); }
      } else if (channel === 'sms') {
        const gate = await outboundGateFor(council, 'sms', to);
        if (!gate.allowed) { await recordWithheld(council, gate, { target: to, summary: `Survey ${s.reference}` }); status = 'withheld'; error = gate.reason; }
        else {
          const r = await this.sms.send(council, to, `${reminder ? 'Reminder: ' : ''}${title}. We would value your views: ${link}`);
          if (r.simulated) { status = 'withheld'; error = 'Texts are in simulator mode, so nothing left this machine. Switch SMS to live in Administration, Integrations, SMS.'; }
          else status = 'sent';
        }
      }
    } catch (e: any) { status = 'failed'; error = String(e?.message || e).slice(0, 500); }
    await this.tenant.withUser(council, null, (c) => (reminder
      ? c.query(`UPDATE property.svy_invitation SET reminded_at=now(), reminder_count=reminder_count+1, error=$2 WHERE id=$1`, [inv.id, status === 'sent' ? null : error])
      : c.query(`UPDATE property.svy_invitation SET status=$2, error=$3, sent_at=CASE WHEN $2='sent' THEN now() ELSE sent_at END WHERE id=$1`, [inv.id, status, error])));
    return status;
  }

  // ---- Triggers -------------------------------------------------------------
  async triggers(council: string, user: string | null, id: string) {
    await this.row(council, user, id);
    const rows = await this.tenant.query<any>(council,
      `SELECT t.id, t.event, t.filter_ids AS "filterIds", t.channel, t.sample_percent AS "samplePercent", t.cap_days AS "capDays", t.is_active AS "isActive",
              t.last_run_at AS "lastRunAt", t.watermark,
              (SELECT count(*)::int FROM property.svy_invitation i WHERE i.trigger_id=t.id) AS "invited"
         FROM property.svy_trigger t WHERE t.survey_id=$1 ORDER BY t.created_at`, [id]);
    return rows.map((r) => ({ ...r, eventLabel: EVENT_LABEL[r.event] }));
  }

  async triggerChoices(council: string) {
    const [types, venues, permitTypes, forms] = await Promise.all([
      this.tenant.query(council, `SELECT id::text, name FROM property.sr_request_type WHERE is_active ORDER BY name`).catch(() => []),
      this.tenant.query(council, `SELECT id::text, name FROM property.venue WHERE is_active ORDER BY name`).catch(() => []),
      this.tenant.query(council, `SELECT id::text, name FROM property.permit_type ORDER BY name LIMIT 500`).catch(() => []),
      this.tenant.query(council, `SELECT DISTINCT screen_key AS id, screen_key AS name FROM meta.screen_submission WHERE submitted_by_customer IS NOT NULL ORDER BY 1 LIMIT 200`).catch(() => []),
    ]);
    return { request_finalised: types, booking_completed: venues, permit_issued: permitTypes, form_submitted: forms, events: EVENT_LABEL };
  }

  async saveTrigger(council: string, user: string | null, surveyId: string, dto: any) {
    await this.row(council, user, surveyId);
    if (!EVENT_LABEL[dto?.event]) throw new BadRequestException('Choose what starts the invitation.');
    const vals = [dto.event, list(dto?.filterIds, 200), ['email', 'sms', 'app'].includes(dto?.channel) ? dto.channel : 'email',
      Math.max(1, Math.min(100, Math.round(Number(dto?.samplePercent) || 100))), Math.max(0, Math.min(730, Math.round(Number(dto?.capDays ?? 90)))), dto?.isActive !== false];
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const r = await c.query(`UPDATE property.svy_trigger SET event=$3, filter_ids=$4, channel=$5, sample_percent=$6, cap_days=$7, is_active=$8 WHERE id=$1 AND survey_id=$2 RETURNING id`, [dto.id, surveyId, ...vals]);
        if (!r.rowCount) throw new NotFoundException('That trigger was not found.');
        return { id: dto.id };
      }
      // A new trigger looks forward from now: it does not invite everyone whose request was finalised last year.
      const r = await c.query(`INSERT INTO property.svy_trigger (survey_id, event, filter_ids, channel, sample_percent, cap_days, is_active, watermark) VALUES ($1,$2,$3,$4,$5,$6,$7, now()) RETURNING id`, [surveyId, ...vals]);
      return { id: r.rows[0].id };
    });
  }

  /**
   * Look for what has happened since each trigger last looked, and invite the
   * people it happened to: sampled, capped, and only when the council has
   * switched triggers on and the survey is open.
   */
  async runTriggers(council: string, opts: { force?: boolean; random?: () => number } = {}) {
    const [st] = await this.tenant.query<any>(council, `SELECT triggers_enabled FROM property.svy_settings WHERE id=1`).catch(() => [] as any[]);
    if (!st?.triggers_enabled && !opts.force) return { checked: 0, invited: 0, sampledOut: 0, capped: 0, noAddress: 0 };
    const rnd = opts.random || Math.random;
    const trigs = await this.tenant.query<any>(council,
      `SELECT t.*, s.status AS survey_status FROM property.svy_trigger t JOIN property.svy_survey s ON s.id=t.survey_id
        WHERE t.is_active AND s.status='open' AND (s.closes_on IS NULL OR s.closes_on >= current_date)`);
    let checked = 0, invited = 0, sampledOut = 0, capped = 0, noAddress = 0;
    for (const t of trigs) {
      const now = new Date();
      const cands = await this.candidates(council, t);
      for (const cd of cands) {
        checked++;
        if (!cd.customerId) { noAddress++; continue; }
        if (rnd() * 100 >= t.sample_percent) { sampledOut++; continue; }
        if (t.cap_days > 0) {
          const [hit] = await this.tenant.query<any>(council,
            `SELECT 1 FROM property.svy_invitation WHERE customer_id=$1 AND created_at > now() - make_interval(days => $2) LIMIT 1`, [cd.customerId, t.cap_days]);
          if (hit) { capped++; continue; }
        }
        const [cust] = await this.tenant.query<any>(council, `SELECT email, coalesce(mobile, phone) AS mobile FROM property.customer WHERE id=$1 AND erased_at IS NULL`, [cd.customerId]);
        const to = t.channel === 'email' ? cust?.email : t.channel === 'sms' ? cust?.mobile : null;
        if (t.channel !== 'app' && !to) { noAddress++; continue; }
        const [inv] = (await this.tenant.withUser(council, null, (c) => c.query(
          `INSERT INTO property.svy_invitation (survey_id, channel, customer_id, to_address, trigger_id, source_kind, source_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, token`,
          [t.survey_id, t.channel, cd.customerId, to || null, t.id, cd.kind, cd.id]))).rows;
        if (t.channel === 'app') {
          const s = (await this.tenant.query<any>(council, `SELECT * FROM property.svy_survey WHERE id=$1`, [t.survey_id]))[0];
          await this.notifications.notifyCustomer(council, { customerId: cd.customerId, title: s.title, body: 'We would value your views. Open Surveys in the app to answer.',
            categoryCode: 'general', moduleCode: 'surveys', linkScreen: 'Surveys', linkParams: { invitation: inv.token } } as any).catch(() => null);
          await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.svy_invitation SET status='sent', sent_at=now() WHERE id=$1`, [inv.id]));
        } else {
          const s = (await this.tenant.query<any>(council, `SELECT * FROM property.svy_survey WHERE id=$1`, [t.survey_id]))[0];
          await this.deliver(council, s, inv, t.channel, to, false);
        }
        invited++;
      }
      await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.svy_trigger SET watermark=$2, last_run_at=now() WHERE id=$1`, [t.id, now]));
    }
    return { checked, invited, sampledOut, capped, noAddress };
  }

  private async candidates(council: string, t: any): Promise<Array<{ kind: string; id: string; customerId: string | null }>> {
    const f: string[] = t.filter_ids || [];
    const since = t.watermark;
    if (t.event === 'request_finalised') {
      return this.tenant.query(council,
        `SELECT 'request' AS kind, r.id, CASE WHEN r.is_anonymous THEN NULL ELSE r.customer_id END AS "customerId"
           FROM property.service_request r
          WHERE r.finalised_date IS NOT NULL AND r.updated_at > $1 AND r.finalised_date >= ($1::timestamptz)::date - 1 AND r.deleted_at IS NULL AND NOT coalesce(r.is_draft,false)
            AND (cardinality($2::text[]) = 0 OR r.type_id::text = ANY($2::text[]))
            AND NOT EXISTS (SELECT 1 FROM property.svy_invitation i WHERE i.trigger_id=$3 AND i.source_id=r.id)
          LIMIT 500`, [since, f, t.id]);
    }
    if (t.event === 'booking_completed') {
      return this.tenant.query(council,
        `SELECT 'booking' AS kind, b.id, b.customer_id AS "customerId" FROM property.venue_booking b
          WHERE b.status IN ('approved','completed','confirmed') AND b.end_at > $1 AND b.end_at <= now()
            AND (cardinality($2::text[]) = 0 OR b.venue_id::text = ANY($2::text[]))
            AND NOT EXISTS (SELECT 1 FROM property.svy_invitation i WHERE i.trigger_id=$3 AND i.source_id=b.id)
          LIMIT 500`, [since, f, t.id]);
    }
    if (t.event === 'permit_issued') {
      return this.tenant.query(council,
        `SELECT 'permit' AS kind, p.id, p.applicant_customer_id AS "customerId" FROM property.permit p
          WHERE p.issued_date IS NOT NULL AND p.updated_at > $1
            AND (cardinality($2::text[]) = 0 OR p.permit_type_id::text = ANY($2::text[]))
            AND NOT EXISTS (SELECT 1 FROM property.svy_invitation i WHERE i.trigger_id=$3 AND i.source_id=p.id)
          LIMIT 500`, [since, f, t.id]).catch(() => []);
    }
    return this.tenant.query(council,
      `SELECT 'form' AS kind, s.id, s.submitted_by_customer AS "customerId" FROM meta.screen_submission s
        WHERE s.created_at > $1 AND s.submitted_by_customer IS NOT NULL
          AND (cardinality($2::text[]) = 0 OR s.screen_key = ANY($2::text[]))
          AND NOT EXISTS (SELECT 1 FROM property.svy_invitation i WHERE i.trigger_id=$3 AND i.source_id=s.id)
        LIMIT 500`, [since, f, t.id]);
  }

  /** Remind people who were invited and have not answered, as the settings say. */
  async sendReminders(council: string) {
    const [st] = await this.tenant.query<any>(council, `SELECT reminder_days, max_reminders FROM property.svy_settings WHERE id=1`).catch(() => [] as any[]);
    if (!st || !st.max_reminders) return { reminded: 0 };
    const due = await this.tenant.query<any>(council,
      `SELECT i.id, i.token, i.channel, i.to_address, i.survey_id FROM property.svy_invitation i JOIN property.svy_survey s ON s.id=i.survey_id
        WHERE i.status='sent' AND s.status='open' AND (s.closes_on IS NULL OR s.closes_on >= current_date) AND i.channel IN ('email','sms')
          AND i.reminder_count < $1 AND coalesce(i.reminded_at, i.sent_at) < now() - make_interval(days => $2)
          AND NOT EXISTS (SELECT 1 FROM property.svy_response r WHERE r.invitation_id=i.id AND r.status='complete')
        ORDER BY i.sent_at LIMIT 500`, [st.max_reminders, st.reminder_days]);
    let reminded = 0;
    for (const d of due) {
      const s = (await this.tenant.query<any>(council, `SELECT * FROM property.svy_survey WHERE id=$1`, [d.survey_id]))[0];
      if (await this.deliver(council, s, d, d.channel, d.to_address, true) === 'sent') reminded++;
    }
    return { reminded, due: due.length };
  }
}

import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { AiService } from '../ai/ai.service';
import { buildTableFile } from '../reporting/table-file';
import { SurveysService } from './surveys.service';
import { SubBrandsService } from '../subbrands/sub-brands.service';
import { lexiconSentiment, themesOf, Sentiment } from './sentiment';
import { nps } from './survey-logic';

/* =============================================================================
 * SURVEY REPORTING AND SENTIMENT (SRV-04, build 44)
 *
 * One survey's dashboard, every survey side by side, the responses
 * themselves, sentiment of free text, and exports. Every number is filtered
 * the same way: service, request type, team, suburb, ward, channel, period and
 * a demographic answer.
 *
 * SENTIMENT. With the council's AI provider switched on (and, where the
 * council requires it, declared as keeping data in Australia), free text is
 * sent to it in batches with nothing else: no name, no address, no survey
 * title. Each call is written to the AI log as feature `survey_sentiment`, so
 * it appears in the AI use register. Otherwise, or if the provider does not
 * answer, the on-platform lexicon scores it. Every result records which engine
 * produced it, and the screen says so.
 * ===========================================================================*/

const D = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Filters = { service?: string; requestType?: string; team?: string; suburb?: string; ward?: string; channel?: string; from?: string; to?: string; demoCode?: string; demoValue?: string };

@Injectable()
export class SurveyReportService {
  constructor(private readonly tenant: TenantService, private readonly ai: AiService, private readonly surveys: SurveysService, private readonly brands: SubBrandsService) {}

  /** The WHERE for completed responses under these filters. `r` is svy_response. */
  private where(f: Filters, args: any[], surveyId?: string) {
    const w: string[] = [`r.status='complete'`];
    const add = (sql: string, v: any) => { args.push(v); w.push(sql.replace('?', `$${args.length}`)); };
    if (surveyId) add('r.survey_id=?', surveyId);
    if (f.service) add('r.service=?', f.service);
    if (f.requestType) add('r.request_type=?', f.requestType);
    if (f.team) add('r.team=?', f.team);
    if (f.suburb) add('lower(r.suburb)=lower(?)', f.suburb);
    if (f.ward) add('EXISTS (SELECT 1 FROM property.svy_suburb_ward w WHERE lower(w.suburb)=lower(r.suburb) AND w.ward=?)', f.ward);
    if (f.channel) add('r.channel=?', f.channel);
    if (f.from && D.test(f.from)) add('r.submitted_at >= ?::date', f.from);
    if (f.to && D.test(f.to)) add(`r.submitted_at < ?::date + 1`, f.to);
    if (f.demoCode && f.demoValue) {
      args.push(f.demoCode); const a = args.length; args.push(f.demoValue); const b = args.length;
      w.push(`EXISTS (SELECT 1 FROM property.svy_answer da JOIN property.svy_question dq ON dq.id=da.question_id WHERE da.response_id=r.id AND dq.code=$${a} AND (da.value_text=$${b} OR da.value_json ? $${b}))`);
    }
    return w.join(' AND ');
  }

  private filters(q: any): Filters {
    const s = (v: any) => (v == null || v === '' ? undefined : String(v).slice(0, 200));
    return { service: s(q?.service), requestType: s(q?.requestType), team: s(q?.team), suburb: s(q?.suburb), ward: s(q?.ward), channel: s(q?.channel), from: s(q?.from), to: s(q?.to), demoCode: s(q?.demoCode), demoValue: s(q?.demoValue) };
  }

  private async filterOptions(council: string, surveyId?: string) {
    const args: any[] = []; const w = surveyId ? (args.push(surveyId), `WHERE survey_id=$1 AND status='complete'`) : `WHERE status='complete'`;
    const col = async (c: string) => (await this.tenant.query<any>(council, `SELECT DISTINCT ${c} AS v FROM property.svy_response ${w} AND ${c} IS NOT NULL ORDER BY 1 LIMIT 300`, args)).map((r) => r.v);
    const [service, requestType, team, suburb, channel] = await Promise.all([col('service'), col('request_type'), col('team'), col('suburb'), col('channel')]);
    const ward = (await this.tenant.query<any>(council, `SELECT DISTINCT ward FROM property.svy_suburb_ward ORDER BY 1`)).map((r) => r.ward);
    const demographics = surveyId ? await this.tenant.query<any>(council,
      `SELECT code, prompt, options FROM property.svy_question WHERE survey_id=$1 AND qtype='single' AND is_active ORDER BY seq`, [surveyId]) : [];
    return { service, requestType, team, suburb, ward, channel, demographics };
  }

  async dashboard(council: string, user: string | null, id: string, q: any) {
    const s = await this.surveys.row(council, user, id);
    const f = this.filters(q);
    const args: any[] = []; const where = this.where(f, args, id);
    const [counts] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS complete, round(avg(duration_seconds))::int AS "avgSeconds" FROM property.svy_response r WHERE ${where}`, args);
    const [started] = await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.svy_response WHERE survey_id=$1`, [id]);
    const [inv] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE status IN ('sent','responded'))::int AS invited, count(*) FILTER (WHERE status='responded')::int AS responded FROM property.svy_invitation WHERE survey_id=$1`, [id]);
    const questions = await this.tenant.query<any>(council,
      `SELECT id, code, qtype, prompt, options, matrix_rows AS "matrixRows", scale_max AS "scaleMax", is_active AS "isActive" FROM property.svy_question WHERE survey_id=$1 ORDER BY is_active DESC, seq`, [id]);
    const answers = await this.tenant.query<any>(council,
      `SELECT a.question_id, a.value_text, a.value_num, a.value_json, s.label, s.score FROM property.svy_answer a JOIN property.svy_response r ON r.id=a.response_id
         LEFT JOIN property.svy_sentiment s ON s.answer_id=a.id WHERE ${where}`, args);
    const byQ = new Map<string, any[]>();
    for (const a of answers) { const l = byQ.get(a.question_id) || []; l.push(a); byQ.set(a.question_id, l); }
    let npsScores: number[] = [];
    const summary = questions.map((qq) => {
      const l = byQ.get(qq.id) || [];
      const base: any = { id: qq.id, code: qq.code, qtype: qq.qtype, prompt: qq.prompt, answered: l.length, retired: !qq.isActive };
      if (qq.qtype === 'rating' || qq.qtype === 'nps') {
        const nums = l.map((a) => Number(a.value_num)).filter(Number.isFinite);
        const max = qq.qtype === 'nps' ? 10 : qq.scaleMax || 5;
        base.average = nums.length ? Math.round((nums.reduce((x, y) => x + y, 0) / nums.length) * 100) / 100 : null;
        base.distribution = Array.from({ length: qq.qtype === 'nps' ? 11 : max }, (_, i) => { const v = qq.qtype === 'nps' ? i : i + 1; return { label: String(v), count: nums.filter((n) => n === v).length }; });
        if (qq.qtype === 'nps') { base.nps = nps(nums); base.promoters = nums.filter((n) => n >= 9).length; base.passives = nums.filter((n) => n >= 7 && n <= 8).length; base.detractors = nums.filter((n) => n <= 6).length; npsScores = npsScores.concat(nums); }
      } else if (qq.qtype === 'single' || qq.qtype === 'multi') {
        const counts = new Map<string, number>((qq.options || []).map((o: string) => [o, 0]));
        for (const a of l) for (const v of qq.qtype === 'single' ? [a.value_text] : (Array.isArray(a.value_json) ? a.value_json : [])) counts.set(String(v), (counts.get(String(v)) || 0) + 1);
        base.distribution = Array.from(counts.entries()).map(([label, count]) => ({ label, count }));
      } else if (qq.qtype === 'ranking') {
        base.distribution = (qq.options || []).map((o: string) => {
          const pos = l.map((a) => (Array.isArray(a.value_json) ? a.value_json.indexOf(o) : -1)).filter((p) => p >= 0).map((p) => p + 1);
          return { label: o, averagePosition: pos.length ? Math.round((pos.reduce((x, y) => x + y, 0) / pos.length) * 100) / 100 : null, count: pos.length };
        }).sort((a: any, b: any) => (a.averagePosition ?? 99) - (b.averagePosition ?? 99));
      } else if (qq.qtype === 'matrix') {
        base.grid = (qq.matrixRows || []).map((row: string) => ({ row, cells: (qq.options || []).map((col: string) => ({ col, count: l.filter((a) => a.value_json && a.value_json[row] === col).length })) }));
      } else if (qq.qtype === 'text') {
        const scored = l.filter((a) => a.label);
        base.sentiment = { analysed: scored.length, positive: scored.filter((a) => a.label === 'positive').length, neutral: scored.filter((a) => a.label === 'neutral').length, negative: scored.filter((a) => a.label === 'negative').length,
          averageScore: scored.length ? Math.round((scored.reduce((x, a) => x + Number(a.score), 0) / scored.length) * 100) / 100 : null };
      } else if (qq.qtype === 'date') {
        const ds = l.map((a) => a.value_text).filter(Boolean).sort();
        base.earliest = ds[0] || null; base.latest = ds[ds.length - 1] || null;
      }
      return base;
    });
    const trendArgs: any[] = []; const tw = this.where(f, trendArgs, id);
    const trend = await this.tenant.query<any>(council,
      `WITH base AS (SELECT r.id, date_trunc('month', r.submitted_at) AS m FROM property.svy_response r WHERE ${tw})
       SELECT to_char(b.m, 'YYYY-MM') AS month, count(DISTINCT b.id)::int AS responses,
              round(avg(a.value_num) FILTER (WHERE q.qtype='rating'), 2)::float AS "averageRating",
              array_agg(a.value_num::int) FILTER (WHERE q.qtype='nps') AS npsraw
         FROM base b LEFT JOIN property.svy_answer a ON a.response_id=b.id LEFT JOIN property.svy_question q ON q.id=a.question_id
        GROUP BY b.m ORDER BY b.m`, trendArgs);
    const byChannel = await this.tenant.query<any>(council, `SELECT r.channel AS label, count(*)::int AS count FROM property.svy_response r WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`, args);
    const [engines] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE s.engine='ai')::int AS ai, count(*) FILTER (WHERE s.engine='lexicon')::int AS lexicon,
              (SELECT count(*)::int FROM property.svy_answer a2 JOIN property.svy_question q2 ON q2.id=a2.question_id JOIN property.svy_response r2 ON r2.id=a2.response_id
                LEFT JOIN property.svy_sentiment s2 ON s2.answer_id=a2.id WHERE q2.qtype='text' AND r2.survey_id=$1 AND r2.status='complete' AND s2.answer_id IS NULL) AS pending
         FROM property.svy_sentiment s JOIN property.svy_answer a ON a.id=s.answer_id JOIN property.svy_response r ON r.id=a.response_id WHERE r.survey_id=$1`, [id]);
    return {
      survey: { id: s.id, reference: s.reference, title: s.title, status: s.status, responseMode: s.response_mode },
      counts: { complete: counts?.complete || 0, started: started?.n || 0, abandoned: Math.max(0, (started?.n || 0) - (counts?.complete || 0)), invited: inv?.invited || 0, responded: inv?.responded || 0,
        responseRate: inv?.invited ? Math.round((inv.responded / inv.invited) * 1000) / 10 : null,
        completionRate: started?.n ? Math.round(((counts?.complete || 0) / started.n) * 1000) / 10 : null, averageSeconds: counts?.avgSeconds || null },
      nps: nps(npsScores), questions: summary, byChannel,
      trend: trend.map((t) => ({ month: t.month, responses: t.responses, averageRating: t.averageRating, nps: nps((t.npsraw || []).map(Number)) })),
      sentimentEngines: engines || { ai: 0, lexicon: 0, pending: 0 },
      filters: await this.filterOptions(council, id),
    };
  }

  /** Every survey side by side, under the same filters. */
  async across(council: string, user: string | null, q: any) {
    const scope = await this.brands.scope(council, user);
    const f = this.filters(q);
    const args: any[] = []; const where = this.where(f, args);
    let scoped = 'true';
    if (scope) { args.push(scope); scoped = `s.sub_brand_id = ANY($${args.length}::uuid[])`; }
    const rows = await this.tenant.query<any>(council,
      `WITH resp AS (SELECT r.id, r.survey_id, r.submitted_at FROM property.svy_response r WHERE ${where}),
            ans AS (SELECT resp.survey_id, q.qtype, a.value_num FROM resp JOIN property.svy_answer a ON a.response_id=resp.id JOIN property.svy_question q ON q.id=a.question_id WHERE q.qtype IN ('rating','nps'))
       SELECT s.id, s.reference, s.title, s.status, b.name AS brand,
              (SELECT count(*)::int FROM resp WHERE resp.survey_id=s.id) AS responses,
              (SELECT count(*)::int FROM property.svy_invitation i WHERE i.survey_id=s.id AND i.status IN ('sent','responded')) AS invited,
              (SELECT count(*)::int FROM property.svy_invitation i WHERE i.survey_id=s.id AND i.status='responded') AS responded,
              (SELECT round(avg(value_num), 2)::float FROM ans WHERE ans.survey_id=s.id AND ans.qtype='rating') AS "averageRating",
              (SELECT array_agg(value_num::int) FROM ans WHERE ans.survey_id=s.id AND ans.qtype='nps') AS npsraw,
              (SELECT max(submitted_at) FROM resp WHERE resp.survey_id=s.id) AS "lastResponse"
         FROM property.svy_survey s LEFT JOIN property.sub_brand b ON b.id=s.sub_brand_id
        WHERE s.status <> 'draft' AND ${scoped}
        ORDER BY 11 DESC NULLS LAST, s.title`, args);
    const trendArgs: any[] = []; const tw = this.where(f, trendArgs);
    let tScoped = 'true';
    if (scope) { trendArgs.push(scope); tScoped = `EXISTS (SELECT 1 FROM property.svy_survey s WHERE s.id=r.survey_id AND s.sub_brand_id = ANY($${trendArgs.length}::uuid[]))`; }
    const trend = await this.tenant.query<any>(council,
      `SELECT to_char(date_trunc('month', r.submitted_at), 'YYYY-MM') AS month, count(*)::int AS responses,
              array_agg(DISTINCT r.id) AS ids
         FROM property.svy_response r WHERE ${tw} AND ${tScoped} GROUP BY 1 ORDER BY 1`, trendArgs);
    const npsTrend: any[] = [];
    for (const t of trend) {
      const sc = await this.tenant.query<any>(council, `SELECT a.value_num::int AS v FROM property.svy_answer a JOIN property.svy_question q ON q.id=a.question_id WHERE q.qtype='nps' AND a.response_id = ANY($1::uuid[])`, [t.ids]);
      npsTrend.push({ month: t.month, responses: t.responses, nps: nps(sc.map((x) => Number(x.v))) });
    }
    return {
      surveys: rows.map((r) => ({ ...r, npsraw: undefined, nps: nps((r.npsraw || []).map(Number)), responseRate: r.invited ? Math.round((r.responded / r.invited) * 1000) / 10 : null })),
      trend: npsTrend, filters: await this.filterOptions(council),
    };
  }

  /** The responses, newest first, with the record each is about where the survey keeps one. */
  async responses(council: string, user: string | null, id: string, q: any) {
    const s = await this.surveys.row(council, user, id);
    const f = this.filters(q); const args: any[] = []; const where = this.where(f, args, id);
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.submitted_at AS "submittedAt", r.channel, r.language, r.service, r.request_type AS "requestType", r.team, r.suburb, r.duration_seconds AS "seconds",
              r.source_kind AS "sourceKind", r.source_id AS "sourceId",
              CASE r.source_kind WHEN 'request' THEN (SELECT reference_number FROM property.service_request WHERE id=r.source_id)
                                 WHEN 'booking' THEN (SELECT booking_number FROM property.venue_booking WHERE id=r.source_id)
                                 WHEN 'permit' THEN (SELECT permit_number FROM property.permit WHERE id=r.source_id) END AS "sourceRef",
              CASE WHEN r.customer_id IS NOT NULL THEN (SELECT full_name FROM property.customer WHERE id=r.customer_id) END AS "respondent"
         FROM property.svy_response r WHERE ${where} ORDER BY r.submitted_at DESC LIMIT 2000`, args);
    return { responseMode: s.response_mode, rows };
  }

  async responseDetail(council: string, user: string | null, id: string, responseId: string) {
    await this.surveys.row(council, user, id);
    if (!UUID.test(responseId)) throw new NotFoundException('That response was not found.');
    const [r] = await this.tenant.query<any>(council, `SELECT id, submitted_at AS "submittedAt", channel, language, source_kind AS "sourceKind", source_id AS "sourceId" FROM property.svy_response WHERE id=$1 AND survey_id=$2`, [responseId, id]);
    if (!r) throw new NotFoundException('That response was not found.');
    const answers = await this.tenant.query<any>(council,
      `SELECT a.id, q.code, q.prompt, q.qtype, a.value_text AS "text", a.value_num AS "num", a.value_json AS "json", a.file_name AS "fileName", s.label AS sentiment, s.score, s.engine, s.themes
         FROM property.svy_answer a JOIN property.svy_question q ON q.id=a.question_id LEFT JOIN property.svy_sentiment s ON s.answer_id=a.id
        WHERE a.response_id=$1 ORDER BY q.seq`, [responseId]);
    return { ...r, answers };
  }

  async file(council: string, user: string | null, id: string, answerId: string) {
    await this.surveys.row(council, user, id);
    if (!UUID.test(answerId)) throw new NotFoundException('That file was not found.');
    const [a] = await this.tenant.query<any>(council,
      `SELECT a.file_name, a.file_type, a.file_data FROM property.svy_answer a JOIN property.svy_response r ON r.id=a.response_id WHERE a.id=$1 AND r.survey_id=$2 AND a.file_data IS NOT NULL`, [answerId, id]);
    if (!a) throw new NotFoundException('That file was not found.');
    return { filename: a.file_name, contentType: a.file_type, contentBase64: (a.file_data as Buffer).toString('base64') };
  }

  /** Free-text answers to one question, with their sentiment and themes. */
  async textAnswers(council: string, user: string | null, id: string, questionId: string, q: any) {
    await this.surveys.row(council, user, id);
    const f = this.filters(q); const args: any[] = []; const where = this.where(f, args, id);
    args.push(questionId);
    const rows = await this.tenant.query<any>(council,
      `SELECT a.id, a.value_text AS text, r.submitted_at AS "submittedAt", s.label AS sentiment, s.score::float AS score, s.themes, s.engine, s.model
         FROM property.svy_answer a JOIN property.svy_response r ON r.id=a.response_id LEFT JOIN property.svy_sentiment s ON s.answer_id=a.id
        WHERE ${where} AND a.question_id=$${args.length} ORDER BY r.submitted_at DESC LIMIT 2000`, args);
    const themes = new Map<string, { theme: string; count: number; score: number }>();
    for (const r of rows) for (const t of r.themes || []) { const x = themes.get(t) || { theme: t, count: 0, score: 0 }; x.count++; x.score += Number(r.score || 0); themes.set(t, x); }
    return { rows, themes: Array.from(themes.values()).map((t) => ({ theme: t.theme, count: t.count, averageScore: Math.round((t.score / t.count) * 100) / 100 })).sort((a, b) => b.count - a.count) };
  }

  /**
   * Score every free-text answer on this survey that has not been scored.
   * `engine` reports which engine scored them; a batch the AI cannot answer
   * falls back to the lexicon, and the result says that too.
   */
  async analyse(council: string, user: string | null, id: string) {
    await this.surveys.row(council, user, id);
    const pending = await this.tenant.query<any>(council,
      `SELECT a.id, a.value_text AS text FROM property.svy_answer a JOIN property.svy_question q ON q.id=a.question_id JOIN property.svy_response r ON r.id=a.response_id
         LEFT JOIN property.svy_sentiment s ON s.answer_id=a.id
        WHERE q.qtype='text' AND r.survey_id=$1 AND r.status='complete' AND s.answer_id IS NULL AND coalesce(btrim(a.value_text),'') <> '' LIMIT 1000`, [id]);
    const [st] = await this.tenant.query<any>(council, `SELECT sentiment_engine FROM property.svy_settings WHERE id=1`);
    const tryAi = st?.sentiment_engine !== 'lexicon' && await this.ai.isConfigured(council).catch(() => false);
    let ai = 0, lexicon = 0; let model: string | null = null; let note: string | null = tryAi ? null : 'The council\'s AI provider is not switched on (or the survey settings say to use the lexicon), so the on-platform lexicon scored these.';
    for (let i = 0; i < pending.length; i += 20) {
      const batch = pending.slice(i, i + 20);
      let results: Array<Sentiment | null> = batch.map(() => null);
      if (tryAi) {
        const out = await this.aiBatch(council, user, id, batch.map((b) => String(b.text).slice(0, 1500)));
        if (out) { results = out.results; model = out.model; } else note = 'The AI provider did not answer (or is not allowed to receive this data), so the lexicon scored what it could not.';
      }
      await this.tenant.withUser(council, null, async (c) => {
        for (let k = 0; k < batch.length; k++) {
          const r = results[k]; const engine = r ? 'ai' : 'lexicon'; const v = r || lexiconSentiment(batch[k].text);
          if (r) ai++; else lexicon++;
          await c.query(`INSERT INTO property.svy_sentiment (answer_id, label, score, themes, engine, model) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (answer_id) DO NOTHING`,
            [batch[k].id, v.label, v.score, v.themes, engine, r ? model : null]);
        }
      });
    }
    return { analysed: ai + lexicon, ai, lexicon, model, note };
  }

  private async aiBatch(council: string, user: string | null, surveyId: string, texts: string[]): Promise<{ results: Array<Sentiment | null>; model: string | null } | null> {
    const system = 'You score the sentiment of short comments residents wrote in a council survey. For each numbered comment return its sentiment (positive, neutral or negative), a score from -1 to 1, and up to three short themes (two or three words each, Australian English). Answer with JSON only: {"items":[{"n":1,"label":"positive","score":0.6,"themes":["Staff courtesy"]}]}.';
    const prompt = texts.map((t, i) => `${i + 1}. ${t.replace(/\s+/g, ' ')}`).join('\n');
    const reply = await this.ai.complete(council, system, prompt, { maxTokens: 1500 }).catch(() => null);
    if (!reply) return null;
    let parsed: any;
    try { parsed = JSON.parse(String(reply).replace(/^[^{]*/, '').replace(/[^}]*$/, '')); } catch { return null; }
    const model = await this.ai.diagnose(council).then((d) => d.model).catch(() => null);
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.ai_audit_log (feature, entity, record_id, user_id, model, prompt, response) VALUES ('survey_sentiment','svy_survey',$1,$2,$3,$4,$5)`,
      [surveyId, user, model, prompt.slice(0, 20000), String(reply).slice(0, 20000)])).catch(() => null);
    const results = texts.map((t, i) => {
      const it = (parsed?.items || []).find((x: any) => Number(x?.n) === i + 1);
      if (!it || !['positive', 'neutral', 'negative'].includes(it.label)) return null;
      const score = Math.max(-1, Math.min(1, Number(it.score) || 0));
      const themes = Array.isArray(it.themes) ? it.themes.map((x: any) => String(x).slice(0, 40)).filter(Boolean).slice(0, 3) : themesOf(t);
      return { label: it.label, score: Math.round(score * 100) / 100, themes } as Sentiment;
    });
    return { results, model };
  }

  /** Every completed response as a table: one row per response, one column per question. */
  async exportResponses(council: string, user: string | null, id: string, q: any) {
    const s = await this.surveys.row(council, user, id);
    const format = q?.format === 'csv' ? 'csv' : q?.format === 'xlsx' ? 'xlsx' : null;
    if (!format) throw new BadRequestException('Choose Excel or CSV.');
    const f = this.filters(q); const args: any[] = []; const where = this.where(f, args, id);
    const qs = await this.tenant.query<any>(council, `SELECT id, code, qtype, prompt FROM property.svy_question WHERE survey_id=$1 ORDER BY is_active DESC, seq`, [id]);
    const rs = await this.tenant.query<any>(council,
      `SELECT r.id, r.submitted_at, r.channel, r.language, r.service, r.request_type, r.team, r.suburb, r.duration_seconds FROM property.svy_response r WHERE ${where} ORDER BY r.submitted_at LIMIT 50000`, args);
    const ans = rs.length ? await this.tenant.query<any>(council,
      `SELECT a.response_id, a.question_id, a.value_text, a.value_num, a.value_json, a.file_name, s.label FROM property.svy_answer a LEFT JOIN property.svy_sentiment s ON s.answer_id=a.id WHERE a.response_id = ANY($1::uuid[])`, [rs.map((r) => r.id)]) : [];
    const m = new Map<string, any>(); for (const a of ans) m.set(`${a.response_id}:${a.question_id}`, a);
    const show = (qq: any, a: any) => {
      if (!a) return null;
      if (qq.qtype === 'rating' || qq.qtype === 'nps') return Number(a.value_num);
      if (qq.qtype === 'file') return a.file_name;
      if (qq.qtype === 'location') return a.value_json ? (a.value_json.address || `${a.value_json.lat}, ${a.value_json.lng}`) : null;
      if (qq.qtype === 'matrix') return a.value_json ? Object.entries(a.value_json).map(([k, v]) => `${k}: ${v}`).join('; ') : null;
      if (Array.isArray(a.value_json)) return a.value_json.join('; ');
      return a.value_text;
    };
    const columns = ['Submitted', 'Channel', 'Language', 'Service', 'Request type', 'Team', 'Suburb', 'Seconds', ...qs.flatMap((qq) => (qq.qtype === 'text' ? [`${qq.code}: ${qq.prompt}`, `${qq.code} sentiment`] : [`${qq.code}: ${qq.prompt}`]))];
    const rows = rs.map((r) => [new Date(r.submitted_at).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' }), r.channel, r.language, r.service, r.request_type, r.team, r.suburb, r.duration_seconds,
      ...qs.flatMap((qq) => { const a = m.get(`${r.id}:${qq.id}`); return qq.qtype === 'text' ? [show(qq, a), a?.label || null] : [show(qq, a)]; })]);
    const filters = Object.entries(f).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`);
    return buildTableFile(this.tenant, council, { format, title: `${s.reference} responses`, columns, rows, filters, fullRegister: !filters.length });
  }
}

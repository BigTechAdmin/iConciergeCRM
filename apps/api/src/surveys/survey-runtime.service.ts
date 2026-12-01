import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { Answers, LogicPage, LogicQuestion, checkAnswer, nextPage, pathThrough, visible } from './survey-logic';

/* =============================================================================
 * ANSWERING A SURVEY (SRV-01 and SRV-02, build 44)
 *
 * The same rules for every way in: the public link and its QR code, a one
 * person invitation, the portal and the resident app. A response is started,
 * answered page by page (or all at once for a one page layout) and completed.
 * Every page is checked here against the survey's logic, whatever the page or
 * app that sent it decided to draw.
 *
 * ANONYMOUS MEANS ANONYMOUS. On a survey set to anonymous no customer is ever
 * stored on a response. An invitation is linked to the response only while it
 * is being answered, so the reminder knows to stop; at completion the link is
 * cut and the invitation is simply marked answered, so nobody can later join a
 * person to what they said. The coarse context (service, request type, team,
 * suburb) is kept for the report; the record that triggered it is not.
 *
 * AUTHENTICATED surveys keep the customer and the source record, so an officer
 * can open the request or booking a response is about. One response per
 * person on those.
 * ===========================================================================*/

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SERVICE: Record<string, string> = { request: 'Service requests', booking: 'Venue bookings', permit: 'Permits', form: 'Forms' };
type Who = { customerId?: string | null; channel?: string; lang?: string };

@Injectable()
export class SurveyRuntimeService {
  constructor(private readonly tenant: TenantService) {}

  private async survey(council: string, where: string, arg: string) {
    if (!UUID.test(arg)) throw new NotFoundException('This survey link is not right. Check it and try again.');
    const [s] = await this.tenant.query<any>(council,
      `SELECT s.*, b.name AS brand_name, b.primary_colour, b.accent_colour, b.logo IS NOT NULL AS brand_logo
         FROM property.svy_survey s LEFT JOIN property.sub_brand b ON b.id=s.sub_brand_id WHERE ${where}=$1`, [arg]);
    if (!s) throw new NotFoundException('This survey link is not right. Check it and try again.');
    return s;
  }

  private closedReason(s: any): string | null {
    const today = new Date().toISOString().slice(0, 10);
    if (s.status === 'draft') return 'This survey is not open yet.';
    if (s.status === 'closed') return 'This survey has closed. Thank you for your interest.';
    if (s.opens_on && String(s.opens_on).slice(0, 10) > today) return `This survey opens on ${new Date(s.opens_on).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' })}.`;
    if (s.closes_on && String(s.closes_on).slice(0, 10) < today) return 'This survey has closed. Thank you for your interest.';
    return null;
  }

  /** The questions as the respondent sees them, in their language. */
  async definition(council: string, s: any, lang?: string) {
    const language = (s.languages || ['en']).includes(String(lang)) ? String(lang) : s.default_language || 'en';
    const tr = (o: any, f: string, base: any) => (language !== 'en' && o?.[language]?.[f] != null ? o[language][f] : base);
    const pages = await this.tenant.query<any>(council, `SELECT id, seq, title, description, skip_rules, translations FROM property.svy_page WHERE survey_id=$1 ORDER BY seq`, [s.id]);
    const qs = await this.tenant.query<any>(council,
      `SELECT id, page_id, seq, code, section, qtype, prompt, help, required, options, matrix_rows, scale_max, low_label, high_label, show_if, translations
         FROM property.svy_question WHERE survey_id=$1 AND is_active ORDER BY seq`, [s.id]);
    const outPages = pages.map((p) => ({
      id: p.id, seq: p.seq, title: tr(p.translations, 'title', p.title), description: tr(p.translations, 'description', p.description), skipRules: p.skip_rules || [],
      questions: qs.filter((q) => q.page_id === p.id).map((q) => {
        const labels: string[] = tr(q.translations, 'options', q.options || []);
        const rowLabels: string[] = tr(q.translations, 'matrixRows', q.matrix_rows || []);
        return {
          id: q.id, code: q.code, pageId: p.id, section: tr(q.translations, 'section', q.section), qtype: q.qtype, prompt: tr(q.translations, 'prompt', q.prompt),
          help: tr(q.translations, 'help', q.help), required: q.required,
          options: (q.options || []).map((v: string, i: number) => ({ value: v, label: labels[i] || v })),
          matrixRows: (q.matrix_rows || []).map((v: string, i: number) => ({ value: v, label: rowLabels[i] || v })),
          scaleMax: q.qtype === 'nps' ? 10 : q.scale_max, lowLabel: tr(q.translations, 'lowLabel', q.low_label), highLabel: tr(q.translations, 'highLabel', q.high_label),
          showIf: q.show_if,
        };
      }),
    })).filter((p) => p.questions.length);
    const st = (s.translations || {})[language] || {};
    return {
      survey: {
        reference: s.reference, title: st.title || s.title, intro: st.intro || s.intro, thanks: st.thanks || s.thanks || 'Thank you. Your answers have been received.',
        layout: s.layout, showProgress: s.show_progress, responseMode: s.response_mode, languages: s.languages, language,
        colour: s.brand_colour || s.primary_colour || '#2A878E', accent: s.accent_colour || '#F06842', brand: s.brand_name || null,
        logo: s.brand_logo ? `/api/public/surveys/${encodeURIComponent(council)}/${s.public_token}/logo` : null,
      },
      pages: outPages,
    };
  }

  private logic(def: any) {
    const pages: LogicPage[] = def.pages.map((p: any) => ({ id: p.id, seq: p.seq, skipRules: p.skipRules }));
    const questions: LogicQuestion[] = def.pages.flatMap((p: any) => p.questions.map((q: any) => ({
      id: q.id, code: q.code, pageId: p.id, qtype: q.qtype, prompt: q.prompt, required: q.required,
      options: q.options.map((o: any) => o.value), matrixRows: q.matrixRows.map((o: any) => o.value), scaleMax: q.scaleMax, showIf: q.showIf,
    })));
    return { pages, questions };
  }

  /** Open by the survey's public link (and its QR code). */
  async openPublic(council: string, token: string, lang?: string) {
    const s = await this.survey(council, 's.public_token', token);
    const closed = this.closedReason(s);
    const def = await this.definition(council, s, lang);
    if (closed) return { ...def, pages: [], closed };
    if (s.response_mode === 'authenticated') return { ...def, pages: [], requiresSignIn: true, closed: 'This survey is answered by signing in to the resident app or portal, or from the invitation you were sent.' };
    return def;
  }

  /** Open by a one person invitation. */
  async openInvitation(council: string, token: string, lang?: string) {
    if (!UUID.test(token)) throw new NotFoundException('This survey link is not right. Check it and try again.');
    const [inv] = await this.tenant.query<any>(council, `SELECT id, survey_id, status FROM property.svy_invitation WHERE token=$1`, [token]);
    if (!inv) throw new NotFoundException('This survey link is not right. Check it and try again.');
    const s = await this.survey(council, 's.id', inv.survey_id);
    const def = await this.definition(council, s, lang);
    if (inv.status === 'responded') return { ...def, pages: [], closed: 'You have already answered this survey. Thank you.' };
    const closed = this.closedReason(s);
    return closed ? { ...def, pages: [], closed } : def;
  }

  async logo(council: string, token: string) {
    const s = await this.survey(council, 's.public_token', token);
    const [r] = await this.tenant.query<any>(council, `SELECT logo, logo_type FROM property.sub_brand WHERE id=$1 AND logo IS NOT NULL`, [s.sub_brand_id]);
    if (!r) throw new NotFoundException('No logo.');
    return { data: r.logo as Buffer, contentType: r.logo_type as string };
  }

  private async context(council: string, kind: string | null, id: string | null, customerId: string | null) {
    const out: any = { service: kind ? SERVICE[kind] : null, request_type: null, team: null, suburb: null };
    if (kind === 'request' && id) {
      const [r] = await this.tenant.query<any>(council,
        `SELECT t.name AS type, g.name AS team, st.suburb_name AS suburb FROM property.service_request r
           LEFT JOIN property.sr_request_type t ON t.id=r.type_id LEFT JOIN property.sr_action_group g ON g.id=r.action_group_id
           LEFT JOIN property.property p ON p.id=r.property_id LEFT JOIN property.street st ON st.id=p.street_id WHERE r.id=$1`, [id]);
      Object.assign(out, { request_type: r?.type || null, team: r?.team || null, suburb: r?.suburb || null });
    } else if (kind === 'booking' && id) {
      const [r] = await this.tenant.query<any>(council, `SELECT v.name FROM property.venue_booking b JOIN property.venue v ON v.id=b.venue_id WHERE b.id=$1`, [id]);
      out.request_type = r?.name || null;
    } else if (kind === 'permit' && id) {
      const [r] = await this.tenant.query<any>(council, `SELECT t.name FROM property.permit p LEFT JOIN property.permit_type t ON t.id=p.permit_type_id WHERE p.id=$1`, [id]);
      out.request_type = r?.name || null;
    } else if (kind === 'form' && id) {
      const [r] = await this.tenant.query<any>(council, `SELECT screen_key FROM meta.screen_submission WHERE id=$1`, [id]);
      out.request_type = r?.screen_key || null;
    }
    if (!out.suburb && customerId) {
      const [c] = await this.tenant.query<any>(council, `SELECT postal_suburb FROM property.customer WHERE id=$1`, [customerId]);
      out.suburb = c?.postal_suburb || null;
    }
    return out;
  }

  /**
   * Start a response. `via` names the way in: the public token, an invitation
   * token, or (from the portal) the survey id with the signed-in customer.
   */
  async start(council: string, via: { publicToken?: string; invitationToken?: string; surveyId?: string }, who: Who) {
    let s: any; let inv: any = null;
    if (via.invitationToken) {
      if (!UUID.test(via.invitationToken)) throw new NotFoundException('This survey link is not right.');
      [inv] = await this.tenant.query<any>(council, `SELECT * FROM property.svy_invitation WHERE token=$1`, [via.invitationToken]);
      if (!inv) throw new NotFoundException('This survey link is not right.');
      if (inv.status === 'responded') throw new BadRequestException('You have already answered this survey. Thank you.');
      if (who.customerId && inv.customer_id && inv.customer_id !== who.customerId) throw new NotFoundException('This survey link is not right.');
      s = await this.survey(council, 's.id', inv.survey_id);
    } else if (via.publicToken) s = await this.survey(council, 's.public_token', via.publicToken);
    else if (via.surveyId) {
      s = await this.survey(council, 's.id', via.surveyId);
      if (!s.in_portal && !s.in_app) throw new NotFoundException('That survey was not found.');
    } else throw new BadRequestException('Which survey?');
    const closed = this.closedReason(s); if (closed) throw new BadRequestException(closed);
    const authenticated = s.response_mode === 'authenticated';
    const customer = authenticated ? (who.customerId || inv?.customer_id || null) : null;
    if (authenticated && !customer) throw new BadRequestException('This survey is answered by signing in to the resident app or portal, or from the invitation you were sent.');
    if (authenticated) {
      const [done] = await this.tenant.query<any>(council, `SELECT 1 FROM property.svy_response WHERE survey_id=$1 AND customer_id=$2 AND status='complete'`, [s.id, customer]);
      if (done) throw new BadRequestException('You have already answered this survey. Thank you.');
      const [open] = await this.tenant.query<any>(council, `SELECT resume_token FROM property.svy_response WHERE survey_id=$1 AND customer_id=$2 AND status='in_progress' ORDER BY started_at DESC LIMIT 1`, [s.id, customer]);
      if (open) return this.state(council, open.resume_token, { customerId: customer });
    }
    const def = await this.definition(council, s, who.lang);
    const lg = this.logic(def);
    const first = nextPage(lg.pages, null, {});
    if (!first) throw new BadRequestException('This survey has no questions yet.');
    const channel = inv ? (inv.trigger_id ? 'trigger' : inv.channel) : ['link', 'qr', 'portal', 'app'].includes(String(who.channel)) ? String(who.channel) : 'link';
    const ctx = await this.context(council, inv?.source_kind || null, inv?.source_id || null, customer || inv?.customer_id || null);
    const r = await this.tenant.withUser(council, null, (c) => c.query(
      `INSERT INTO property.svy_response (survey_id, invitation_id, customer_id, language, channel, source_kind, source_id, service, request_type, team, suburb, current_page)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING resume_token`,
      [s.id, inv?.id || null, customer, def.survey.language, channel, inv?.source_kind || null, authenticated ? inv?.source_id || null : null, ctx.service, ctx.request_type, ctx.team, ctx.suburb, first]));
    return this.state(council, r.rows[0].resume_token, { customerId: customer });
  }

  private async response(council: string, resume: string, who: Who) {
    if (!UUID.test(String(resume))) throw new NotFoundException('That response was not found.');
    const [r] = await this.tenant.query<any>(council, `SELECT * FROM property.svy_response WHERE resume_token=$1`, [resume]);
    if (!r) throw new NotFoundException('That response was not found.');
    if (r.customer_id && who.customerId !== undefined && r.customer_id !== who.customerId) throw new NotFoundException('That response was not found.');
    return r;
  }

  private async answersOf(council: string, responseId: string): Promise<Answers> {
    const rows = await this.tenant.query<any>(council,
      `SELECT q.code, q.qtype, a.value_text, a.value_num, a.value_json FROM property.svy_answer a JOIN property.svy_question q ON q.id=a.question_id WHERE a.response_id=$1`, [responseId]);
    const out: Answers = {};
    for (const a of rows) out[a.code] = ['rating', 'nps'].includes(a.qtype) ? Number(a.value_num) : ['single', 'text', 'date'].includes(a.qtype) ? a.value_text : a.value_json;
    return out;
  }

  /** Where a response has got to: the definition, the answers so far and the page to show. */
  async state(council: string, resume: string, who: Who) {
    const r = await this.response(council, resume, who);
    const s = await this.survey(council, 's.id', r.survey_id);
    const def = await this.definition(council, s, who.lang || r.language);
    const answers = await this.answersOf(council, r.id);
    const lg = this.logic(def);
    const path = pathThrough(lg.pages, answers);
    return { ...def, resumeToken: r.resume_token, status: r.status, answers, currentPage: r.status === 'complete' ? null : (r.current_page && path.includes(r.current_page) ? r.current_page : path[0]), path };
  }

  /**
   * Save one page of answers (or every page, `pageId: 'all'`, for a one page
   * layout). Answers to questions that should not show are dropped; required
   * questions that do show must be answered. Returns the next page, or done.
   */
  async savePage(council: string, resume: string, body: any, who: Who) {
    const r = await this.response(council, resume, who);
    if (r.status === 'complete') throw new BadRequestException('This response has already been sent. Thank you.');
    const s = await this.survey(council, 's.id', r.survey_id);
    const closed = this.closedReason(s); if (closed) throw new BadRequestException(closed);
    const def = await this.definition(council, s, r.language);
    const lg = this.logic(def);
    const incoming: Answers = body?.answers && typeof body.answers === 'object' ? body.answers : {};
    const before = await this.answersOf(council, r.id);
    const all = body?.pageId === 'all';
    const pageId = all ? null : String(body?.pageId || '');
    if (!all && !lg.pages.some((p) => p.id === pageId)) throw new BadRequestException('That page is not part of this survey.');
    const merged: Answers = { ...before };
    const onPage = (q: LogicQuestion) => all || q.pageId === pageId;
    for (const q of lg.questions) if (onPage(q)) { if (incoming[q.code] === undefined) delete merged[q.code]; else merged[q.code] = incoming[q.code]; }
    const path = pathThrough(lg.pages, merged);
    if (!all && !path.includes(pageId!)) throw new BadRequestException('That page is not on your way through this survey. Reload the survey and continue.');
    const errors: Record<string, string> = {};
    const pagesNow = all ? path : [pageId!];
    for (const q of lg.questions) {
      if (!pagesNow.includes(q.pageId) || !visible(q, merged)) continue;
      const e = checkAnswer(q, merged[q.code]);
      if (e) errors[q.code] = e;
    }
    if (Object.keys(errors).length) return { ok: false, errors };
    const next = all ? null : nextPage(lg.pages, pageId, merged);
    await this.tenant.withUser(council, null, async (c) => {
      for (const q of lg.questions) {
        if (!onPage(q)) continue;
        const v = merged[q.code];
        const show = path.includes(q.pageId) && visible(q, merged);
        if (!show || v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) { await c.query(`DELETE FROM property.svy_answer WHERE response_id=$1 AND question_id=$2`, [r.id, q.id]); continue; }
        if (q.qtype === 'file' && v?.keep === true) continue;
        let text: string | null = null, num: number | null = null, json: any = null, fname: string | null = null, ftype: string | null = null, fdata: Buffer | null = null;
        if (q.qtype === 'rating' || q.qtype === 'nps') { num = Number(v); text = String(num); }
        else if (q.qtype === 'single' || q.qtype === 'text' || q.qtype === 'date') text = String(v);
        else if (q.qtype === 'file') { fdata = Buffer.from(String(v.dataBase64), 'base64'); fname = String(v.name || 'upload').replace(/[^\w .()-]/g, '_').slice(0, 120); ftype = String(v.type); json = { name: fname, type: ftype, size: fdata.length }; }
        else if (q.qtype === 'location') json = { lat: v.lat != null ? Number(v.lat) : null, lng: v.lng != null ? Number(v.lng) : null, address: v.address ? String(v.address).slice(0, 300) : null };
        else json = v;
        await c.query(`INSERT INTO property.svy_answer (response_id, question_id, value_text, value_num, value_json, file_name, file_type, file_data) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)
            ON CONFLICT (response_id, question_id) DO UPDATE SET value_text=EXCLUDED.value_text, value_num=EXCLUDED.value_num, value_json=EXCLUDED.value_json,
              file_name=EXCLUDED.file_name, file_type=EXCLUDED.file_type, file_data=EXCLUDED.file_data`,
          [r.id, q.id, text, num, json == null ? null : JSON.stringify(json), fname, ftype, fdata]);
      }
      if (next) { await c.query(`UPDATE property.svy_response SET current_page=$2 WHERE id=$1`, [r.id, next]); return; }
      /* Complete. Answers on pages the respondent was skipped past go, so the
         record holds exactly what they were asked. */
      const onPath = lg.questions.filter((q) => path.includes(q.pageId) && visible(q, merged)).map((q) => q.id);
      await c.query(`DELETE FROM property.svy_answer WHERE response_id=$1 AND NOT (question_id = ANY($2::uuid[]))`, [r.id, onPath]);
      const anonymous = s.response_mode !== 'authenticated';
      await c.query(`UPDATE property.svy_response SET status='complete', submitted_at=now(), current_page=NULL,
          duration_seconds=GREATEST(1, extract(epoch FROM now()-started_at)::int),
          invitation_id=CASE WHEN $2 THEN NULL ELSE invitation_id END, source_id=CASE WHEN $2 THEN NULL ELSE source_id END WHERE id=$1`, [r.id, anonymous]);
      if (r.invitation_id) await c.query(`UPDATE property.svy_invitation SET status='responded' WHERE id=$1`, [r.invitation_id]);
    });
    if (next) return { ok: true, done: false, nextPage: next };
    return { ok: true, done: true, thanks: def.survey.thanks };
  }

  // ---- The portal and the app ------------------------------------------------
  async portalList(council: string, customerId: string) {
    const open = await this.tenant.query<any>(council,
      `SELECT s.id, s.title, s.intro, s.translations, s.response_mode AS "responseMode", s.closes_on AS "closesOn", s.in_portal AS "inPortal", s.in_app AS "inApp",
              EXISTS (SELECT 1 FROM property.svy_response r WHERE r.survey_id=s.id AND r.customer_id=$1 AND r.status='complete') AS "answered",
              (SELECT r.resume_token FROM property.svy_response r WHERE r.survey_id=s.id AND r.customer_id=$1 AND r.status='in_progress' ORDER BY r.started_at DESC LIMIT 1) AS "resumeToken"
         FROM property.svy_survey s
        WHERE s.status='open' AND (s.in_portal OR s.in_app) AND (s.opens_on IS NULL OR s.opens_on <= current_date) AND (s.closes_on IS NULL OR s.closes_on >= current_date)
        ORDER BY s.updated_at DESC`, [customerId]);
    const invited = await this.tenant.query<any>(council,
      `SELECT i.token, s.title, s.closes_on AS "closesOn", i.created_at AS "invitedAt" FROM property.svy_invitation i JOIN property.svy_survey s ON s.id=i.survey_id
        WHERE i.customer_id=$1 AND i.status IN ('sent','pending') AND s.status='open' AND (s.closes_on IS NULL OR s.closes_on >= current_date)
        ORDER BY i.created_at DESC LIMIT 50`, [customerId]);
    return { surveys: open.map((s) => ({ ...s, translations: undefined })), invitations: invited };
  }
}

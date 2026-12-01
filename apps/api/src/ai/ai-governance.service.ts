import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CacheService, CACHE_NS } from '../common/cache.service';

/* =============================================================================
 * AI GOVERNANCE (the Market Leadership Requirements, ML-44; build 13e;
 * migration 0472)
 *
 * What a council's audit and risk committee asks about AI, answered from the
 * system itself rather than a policy document:
 *
 *   THE REGISTER   every place this product uses a language model, what it is
 *                  for, what is sent, how a person checks what comes back,
 *                  whether it is switched on, how often it was used in the last
 *                  ninety days (from the AI log), and the council's own review
 *                  of it: who, when and the risk they rated.
 *   ACCURACY       for triage, how often the officer kept, changed or accepted
 *                  each suggestion, from the decisions already recorded on
 *                  every triaged request (property.sr_triage.accepted), split
 *                  between suggestions from the model and from the on-device
 *                  rules, so the model can be judged against the alternative.
 *   RESIDENCY      where the provider keeps the data, as the council declares
 *                  it, and a switch that refuses every AI call unless that is
 *                  Australia. Nothing is sent while the switch is on and the
 *                  declared region is anything else; every feature then works
 *                  as it does with no AI at all.
 *
 * Nothing here sends anything anywhere. Every AI feature already degrades to
 * the on-device behaviour when there is no provider; the residency switch uses
 * that same path.
 * ===========================================================================*/
type Use = { key: string; name: string; purpose: string; sent: string; humanReview: string; switchColumn: string | null; logFeature: string | null };

export const AI_USES: Use[] = [
  { key: 'resident_intake', name: 'Resident service request intake', purpose: 'Reads what a resident typed ("pothole at 9 Poplar Avenue") and suggests the request type and address.', sent: 'The resident\'s description, with the address taken out before the request type is chosen.', humanReview: 'The resident confirms the type and address before submitting, and staff see the request as submitted.', switchColumn: null, logFeature: null },
  { key: 'triage', name: 'Service request triage', purpose: 'Suggests a priority, whether it is a hazard and a one line summary for a new request.', sent: 'The request type and the first 1,500 characters of the description.', humanReview: 'An officer accepts, keeps or changes each suggestion on the triage queue before it applies; nothing is changed without that decision.', switchColumn: 'triage', logFeature: 'triage' },
  { key: 'search_expansion', name: 'Related words in staff search', purpose: 'Adds words with the same meaning to a staff search so fewer records are missed.', sent: 'The words typed into the search box.', humanReview: 'The officer sees the results and the words added; nothing is written.', switchColumn: 'search_expansion', logFeature: 'search_expansion' },
  { key: 'suggested_reply', name: 'Suggested replies for staff', purpose: 'Drafts a reply to a customer for an officer to edit.', sent: 'The request or complaint and its recent correspondence.', humanReview: 'A draft only: the officer edits and sends it themselves.', switchColumn: 'suggested_replies', logFeature: 'suggested_reply' },
  { key: 'resident_assistant', name: 'Answering residents\' questions in the app', purpose: 'Answers a resident\'s question from the council\'s published knowledge base articles.', sent: 'The resident\'s question and the published articles it is answered from.', humanReview: 'Answers come only from published articles, which staff write and approve; the resident can always lodge a request instead.', switchColumn: 'resident_assistant', logFeature: null },
  { key: 'minutes_draft', name: 'Draft minutes from a meeting transcript', purpose: 'Drafts the minutes of each agenda item from the transcript.', sent: 'The transcript of the open part of the meeting, item by item.', humanReview: 'The minute taker confirms or rewrites every item, and the minutes are confirmed by the council at its next meeting.', switchColumn: null, logFeature: null },
  { key: 'kb_draft', name: 'Knowledge base article drafts', purpose: 'Drafts a help article from an officer\'s notes.', sent: 'The officer\'s notes for the article.', humanReview: 'A draft only: an officer edits and publishes it.', switchColumn: null, logFeature: null },
  { key: 'survey_sentiment', name: 'Sentiment of survey comments', purpose: 'Scores each free-text survey answer as positive, neutral or negative, with a score and up to three themes (build 44).', sent: 'The comments alone, numbered, in batches of twenty: no name, no address and no survey title.', humanReview: 'Each score says which engine produced it, and an officer reads the comments beside their scores; nothing is changed or sent on the strength of a score.', switchColumn: null, logFeature: 'survey_sentiment' },
  { key: 'document_reader', name: 'Reading supplier invoices and scanned timesheets (optional cloud reader)', purpose: 'Reads the lines of a supplier invoice, or the cells of a scanned timesheet, when the council switches the cloud reader on in place of the reader on its own server (build 46).', sent: 'The text read from the page on the council\'s own server; the image itself is not sent.', humanReview: 'Every reading is a draft: an officer checks each line or cell against the image beside it, and low-confidence cells are flagged, before anything is saved.', switchColumn: null, logFeature: null },
  { key: 'staff_assist', name: 'Ask iConcierge', purpose: 'Finds the screen for what an officer wants to do and the steps to do it.', sent: 'The officer\'s question and the names of the screens on the menu.', humanReview: 'It opens a screen and lists the steps; the officer does the work and nothing is changed by the assistant.', switchColumn: null, logFeature: null },
];

const D = /^\d{4}-\d{2}-\d{2}$/;
const txt = (v: any, n = 500) => String(v ?? '').trim().slice(0, n) || null;

@Injectable()
export class AiGovernanceService {
  constructor(private readonly tenant: TenantService, private readonly cache: CacheService) {}

  private async cfg(council: string) {
    const [c] = await this.tenant.query<any>(council,
      `SELECT enabled, provider, endpoint, model, data_region AS "dataRegion", require_australia AS "requireAustralia", region_note AS "regionNote" FROM property.sr_ai_config WHERE id=1`);
    return c || { enabled: false, provider: 'builtin', endpoint: null, model: null, dataRegion: 'unknown', requireAustralia: false, regionNote: null };
  }

  async register(council: string) {
    const c = await this.cfg(council);
    const [sw] = await this.tenant.query<any>(council, `SELECT * FROM property.ai_feature_setting WHERE id=1`).catch(() => [] as any[]);
    const usage = await this.tenant.query<any>(council,
      `SELECT feature, count(*)::int AS n, max(created_at) AS last FROM property.ai_audit_log WHERE created_at >= now() - interval '90 days' GROUP BY feature`).catch(() => [] as any[]);
    const reviews = await this.tenant.query<any>(council,
      `SELECT feature, reviewed_name AS "reviewedName", reviewed_role AS "reviewedRole", reviewed_on::text AS "reviewedOn", risk, note FROM property.ai_use_review`);
    const providerOn = c.enabled && c.provider && c.provider !== 'builtin';
    const blocked = providerOn && c.requireAustralia && c.dataRegion !== 'au';
    const uses = AI_USES.map((u) => {
      const switchedOn = u.switchColumn ? (sw ? sw[u.switchColumn] !== false : true) : true;
      const used = u.logFeature ? usage.find((x) => x.feature === u.logFeature) : null;
      const review = reviews.find((r) => r.feature === u.key) || null;
      const reviewDue = !review || (Date.now() - new Date(review.reviewedOn).getTime()) > 366 * 86_400_000;
      return { ...u, switchedOn, active: !!providerOn && switchedOn && !blocked, usedLast90Days: used ? used.n : null, lastUsedAt: used?.last || null, logged: !!u.logFeature, review, reviewDue };
    });
    return {
      provider: { configured: !!providerOn, name: c.provider, model: c.model || null, endpoint: c.endpoint || null, dataRegion: c.dataRegion, requireAustralia: c.requireAustralia, regionNote: c.regionNote,
        blocked, text: !providerOn ? 'No AI provider is set up, so every feature below works on this server without one.'
          : blocked ? 'Only an Australian-hosted provider is allowed, and this provider is not declared as one, so nothing is sent: every feature works as it does with no AI.'
          : c.dataRegion === 'au' ? 'The provider is declared as keeping the council\'s data in Australia.'
          : c.dataRegion === 'overseas' ? 'The provider keeps the council\'s data outside Australia.' : 'Where the provider keeps the council\'s data has not been declared.' },
      uses, reviewed: uses.filter((u) => u.review && !u.reviewDue).length,
    };
  }

  /** How often officers kept, changed or accepted triage suggestions, model against rules. */
  async triageAccuracy(council: string, days = 90) {
    const d = Math.min(730, Math.max(7, Math.floor(Number(days) || 90)));
    const rows = await this.tenant.query<any>(council,
      `SELECT source, k.key AS field, k.value #>> '{}' AS outcome, count(*)::int AS n
         FROM property.sr_triage t CROSS JOIN LATERAL jsonb_each(COALESCE(t.accepted, '{}'::jsonb)) k
        WHERE t.decided_at IS NOT NULL AND t.decided_at >= now() - make_interval(days => $1::int) AND k.key IN ('type','priority','hazard','team')
        GROUP BY source, k.key, k.value #>> '{}'`, [d]);
    const [tot] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE decided_at IS NOT NULL)::int AS decided, count(*) FILTER (WHERE decided_at IS NULL)::int AS waiting
         FROM property.sr_triage WHERE created_at >= now() - make_interval(days => $1::int)`, [d]);
    const out: any = {};
    for (const source of ['ai', 'on_device']) {
      const key = source === 'ai' ? 'ai' : 'onDevice';
      out[key] = {};
      for (const field of ['type', 'priority', 'hazard', 'team']) {
        const pick = (o: string) => rows.find((r) => r.source === source && r.field === field && r.outcome === o)?.n || 0;
        const accepted = pick('accepted'), changed = pick('changed'), kept = pick('kept');
        const judged = accepted + changed;
        out[key][field] = { accepted, changed, kept, acceptedRate: judged ? Math.round((accepted / judged) * 1000) / 10 : null };
      }
    }
    return { days: d, decided: tot?.decided || 0, waiting: tot?.waiting || 0, bySource: out,
      note: 'Accepted means the officer applied the suggestion; changed means they chose something else; kept means they left the request as the resident lodged it. The rate is accepted out of accepted and changed.' };
  }

  async saveReview(council: string, user: string | null, feature: string, b: any) {
    if (!AI_USES.some((u) => u.key === feature)) throw new NotFoundException(`There is no AI use called ${feature}.`);
    const name = txt(b?.reviewedName, 120);
    if (!name) throw new BadRequestException('Give the name of the person who reviewed it.');
    if (!D.test(String(b?.reviewedOn || ''))) throw new BadRequestException('Give the date of the review.');
    if (b.reviewedOn > new Date().toISOString().slice(0, 10)) throw new BadRequestException('A review cannot be dated in the future.');
    if (!['low', 'medium', 'high'].includes(b?.risk)) throw new BadRequestException('Rate the risk: low, medium or high.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.ai_use_review (feature, reviewed_by, reviewed_name, reviewed_role, reviewed_on, risk, note) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (feature) DO UPDATE SET reviewed_by=EXCLUDED.reviewed_by, reviewed_name=EXCLUDED.reviewed_name, reviewed_role=EXCLUDED.reviewed_role,
         reviewed_on=EXCLUDED.reviewed_on, risk=EXCLUDED.risk, note=EXCLUDED.note, recorded_at=now()`,
      [feature, user, name, txt(b?.reviewedRole, 120), b.reviewedOn, b.risk, txt(b?.note, 2000)]));
    return this.register(council);
  }

  async saveResidency(council: string, user: string | null, b: any) {
    const region = String(b?.dataRegion || '');
    if (!['au', 'overseas', 'unknown'].includes(region)) throw new BadRequestException('Say where the provider keeps the data: Australia, overseas or not known.');
    const c = await this.cfg(council);
    /* The providers' own public endpoints (api.anthropic.com, api.openai.com)
       are not Australian, so Australia can only be declared for a provider
       reached at an endpoint the council named: for example Azure OpenAI in
       Australia East, or a model gateway in AWS Sydney. */
    if (region === 'au' && !c.endpoint) throw new BadRequestException('Australia can only be declared for a provider reached at its own address (for example Azure OpenAI in Australia East). The default public addresses keep data overseas. Set the address in AI Intake Settings first.');
    const require = b?.requireAustralia === true;
    await this.tenant.withUser(council, user, (q) => q.query(
      `UPDATE property.sr_ai_config SET data_region=$1, require_australia=$2, region_note=$3, updated_at=now() WHERE id=1`, [region, require, txt(b?.regionNote, 300)]));
    await this.cache.bump(council, CACHE_NS.AI_CONFIG).catch(() => undefined);
    return this.register(council);
  }
}

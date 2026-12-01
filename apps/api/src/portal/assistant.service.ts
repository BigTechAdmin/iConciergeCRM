/* =============================================================================
 * THE ASSISTANT (CRM-15)
 *
 * For a signed-in resident, in the app and portal:
 *   - when a bin is collected, for the resident's own property, from the same
 *     calendar the Bin Days screen reads
 *   - questions answered from the council's published help articles, with the
 *     article named, and nothing else
 *   - a problem reported in conversation, classified by the same AI intake the
 *     Report a Problem screen uses, confirmed by the resident, then lodged; the
 *     answer is the request number
 *   - "talk to a person" puts the conversation in front of customer service
 *
 * For staff: a summary of a customer's history and open items.
 *
 * GUARDRAILS, in code rather than in a prompt:
 *   - Every reply says it is automated (`automated: true`, and the screens say so).
 *   - Answers come only from council content: articles, the resident's own
 *     properties and calendar, and the request catalogue. Nothing is invented;
 *     with nothing to answer from, it says so and offers a person.
 *   - Rates, balances and payments are never discussed in chat, signed in or
 *     not; the resident is pointed at the Rates screen, which has its own
 *     checks.
 *   - Every message both ways is logged with what was understood and what it
 *     answered from (assistant_message).
 *   - Only the signed-in resident's own properties and requests are ever read:
 *     the property list is the portal's own, scoped to their customer record.
 * ===========================================================================*/
import { htmlToPlainText } from '../common/html-sanitize';
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CollectionService } from '../waste/collection.service';
import { PortalService, PortalPrincipal } from './portal.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YES = /^\s*(yes|yep|yeah|yup|sure|ok|okay|please( do)?|do it|lodge it|send it|go ahead|correct|that'?s right|confirm)\b/i;
const NO = /^\s*(no|nope|nah|cancel|don'?t|stop|never mind|wrong)\b/i;
const PERSON = /\b(talk|speak|chat) (to|with) (a |an )?(person|human|someone|officer|staff|real person)|\b(call me|ring me|phone me|human please|real person|customer service)\b/i;
const PAY = /\b(pay|paying|payment|make a payment|settle)\b/i;
const RATES = /\brates?\b/i;
const MONEY = /\b(rates?|balance|owe|owing|arrears?|instal+ments?|payment|pay my|refund|debt|account balance|how much do i)\b/i;
const MISSED = /\b(miss(ed|ing)|skipped|forgot|wasn'?t (collected|emptied|picked up|taken)|was not (collected|emptied|picked up|taken)|not (been )?(collected|emptied|picked up|taken)|didn'?t (get )?(collect|empty|pick)|did not (get )?(collect|empty|pick)|never (came|collected))\b/i;
const BINS = /\b(bins?|collect(ed|ion)?|pick ?up|rubbish|garbage|recycl\w*|fogo|organics?|green waste|garden waste|glass|waste day|bin day|landfill)\b/i;
const WHEN = /\b(when|what day|which day|next|day|tomorrow|this week|put out|goes out|collected)\b/i;
const QUESTION = /^\s*(how|what|where|when|why|who|can|could|do|does|is|are|should|will|which)\b|\?\s*$/i;
const STREAMS: Array<{ re: RegExp; match: RegExp; say: string }> = [
  { re: /\bglass\b/i, match: /glass/i, say: 'glass' },
  { re: /\brecycl/i, match: /recycl/i, say: 'recycling' },
  { re: /\b(fogo|organics?|green waste|garden|food)\b/i, match: /fogo|organic|garden|green waste|food/i, say: 'food and garden organics' },
  { re: /\b(general|rubbish|garbage|landfill|red)\b/i, match: /general|rubbish|garbage|landfill|waste/i, say: 'general waste' },
];
const longDate = (iso: string) => new Date(`${String(iso).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Sydney' });
const firstSentences = (html: string, n = 2) => String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
  .split(/(?<=[.!?])\s+/).slice(0, n).join(' ');

export interface AssistantReply {
  conversationId: string;
  reply: string;
  automated: true;
  intent: string;
  sources: Array<{ kind: string; id?: string; title: string }>;
  awaiting?: 'confirm_request' | 'address' | null;
  request?: { id: string; reference: string } | null;
  suggestions?: string[];
  /** Screens the reply offers to open (9 November). A suggestion is words the
   *  resident can send; an action is a button that opens one of the app's own
   *  screens, from this fixed list only, never a web address. The screen it
   *  opens runs its own checks: Pay Rates confirms it is the resident before it
   *  shows an amount, so nothing about money ever passes through the chat. */
  actions?: AssistantAction[];
}
export type AssistantAction = { label: string; screen: 'PayRates' | 'Properties' | 'HelpArticle'; params?: Record<string, string> };

@Injectable()
export class AssistantService {
  private readonly log = new Logger('Assistant');
  constructor(private readonly tenant: TenantService, private readonly portal: PortalService, private readonly collections: CollectionService) {}

  private async enabled(council: string) {
    const [f] = await this.tenant.query<any>(council, `SELECT resident_assistant FROM property.ai_feature_setting WHERE id=1`).catch(() => [] as any[]);
    return f ? f.resident_assistant !== false : true;
  }

  private async conversation(council: string, p: PortalPrincipal, id?: string) {
    if (id && UUID.test(String(id))) {
      const [c] = await this.tenant.query<any>(council, `SELECT * FROM property.assistant_conversation WHERE id=$1 AND customer_id=$2`, [id, p.customerId]);
      if (c) return c;
    }
    return (await this.tenant.query<any>(council, `INSERT INTO property.assistant_conversation (customer_id) VALUES ($1) RETURNING *`, [p.customerId]))[0];
  }

  private async say(council: string, conv: any, role: 'resident' | 'assistant', text: string, extra: { intent?: string; sources?: any[]; requestId?: string | null } = {}) {
    await this.tenant.query(council,
      `INSERT INTO property.assistant_message (conversation_id, role, text, intent, sources, request_id) VALUES ($1,$2,$3,$4,$5::jsonb,$6)`,
      [conv.id, role, text.slice(0, 4000), extra.intent || null, JSON.stringify(extra.sources || []), extra.requestId || null]);
  }
  private async setState(council: string, conv: any, state: any) {
    await this.tenant.query(council, `UPDATE property.assistant_conversation SET state=$2::jsonb, updated_at=now() WHERE id=$1`, [conv.id, JSON.stringify(state || {})]);
  }

  /** One turn. */
  async chat(council: string, p: PortalPrincipal, dto: any): Promise<AssistantReply> {
    if (!(await this.enabled(council))) throw new ForbiddenException('The Concierge is switched off for this council.');
    const text = String(dto?.message || '').trim().slice(0, 1000);
    if (!text) throw new BadRequestException('Type a message.');
    const conv = await this.conversation(council, p, dto?.conversationId);
    await this.say(council, conv, 'resident', text);
    const out = await this.answer(council, p, conv, text).catch((e: any) => {
      this.log.warn(`Assistant turn failed: ${e?.message || e}`);
      return { reply: 'Sorry, something went wrong on our side. You can try again, report it from Report a Problem, or say "talk to a person".', intent: 'error', sources: [] } as any;
    });
    await this.say(council, conv, 'assistant', out.reply, { intent: out.intent, sources: out.sources, requestId: out.request?.id || null });
    return { conversationId: conv.id, automated: true, awaiting: null, request: null, ...out, kind: AssistantService.kindOf(out.intent) };
  }

  /* INFORMATION OR ACTION (11 November, Changes for Claude v1: the Concierge
     "should have the ability to distinguish between information provision and
     actions such as report a pothole as a Service Request"). Every reply says
     which it is, so the app can label it: an answer to read, or something done
     (or being done) on the resident's behalf. */
  static kindOf(intent: string | undefined): 'information' | 'action' | 'other' {
    const i = String(intent || '');
    if (/^request_|^handoff$|^not_lodgeable$|_redirect$/.test(i)) return 'action';
    if (/^bins|^article$|_refused$/.test(i)) return 'information';
    return 'other';
  }

  private async answer(council: string, p: PortalPrincipal, conv: any, text: string): Promise<Omit<AssistantReply, 'conversationId' | 'automated'>> {
    const state = conv.state || {};

    // 1. Waiting on the resident: a request to confirm, or the address for one.
    if (state.pending) {
      if (state.awaiting === 'confirm_request' && YES.test(text)) return this.lodge(council, p, conv, state.pending);
      if (state.awaiting === 'confirm_request' && NO.test(text)) {
        await this.setState(council, conv, {});
        return { reply: 'No problem, I have not lodged anything. Tell me again in your own words, or use Report a Problem to choose it yourself.', intent: 'request_cancelled', sources: [] };
      }
      if (state.awaiting === 'address' && !NO.test(text)) return (await this.report(council, p, conv, `${state.pending.text} at ${text}`, true))!;
      if (NO.test(text)) { await this.setState(council, conv, {}); return { reply: 'All right, I have stopped. What else can I help with?', intent: 'request_cancelled', sources: [] }; }
    }

    // 2. A person.
    if (PERSON.test(text)) {
      await this.tenant.query(council, `UPDATE property.assistant_conversation SET handoff_requested_at=COALESCE(handoff_requested_at, now()), handoff_handled_at=NULL WHERE id=$1`, [conv.id]);
      await this.setState(council, conv, {});
      return { reply: 'I have passed this conversation to our customer service team. Someone will get back to you, usually within one business day. If it is urgent or dangerous, please phone the council.', intent: 'handoff', sources: [] };
    }

    // 3. Money: never in chat. Paying rates opens the Pay Rates screen, which
    //    checks it is the resident before it shows what is owing or takes a
    //    payment; anything else about rates or balances opens Rates.
    if (PAY.test(text) && RATES.test(text) && !BINS.test(text)) {
      return { reply: 'You can pay your rates on the Pay my rates screen. It checks it is you, then shows what is owing and takes the payment. I do not show amounts or take payments in chat.', intent: 'rates_pay_redirect', sources: [],
        actions: [{ label: 'Pay my rates', screen: 'PayRates' as const }], suggestions: ['Talk to a person'] };
    }
    if (MONEY.test(text) && !BINS.test(text)) {
      return { reply: 'I cannot discuss rates, balances or payments in chat. My Rates shows your notices, what is owing and how to pay, and checks it is you first. For anything else about your rates, say "talk to a person".', intent: 'rates_refused', sources: [],
        actions: [{ label: 'Open my rates', screen: 'PayRates' as const }], suggestions: ['Talk to a person'] };
    }

    // 3b. A bin that was not collected (26 November testing): offer to report
    //     a missed collection at the resident's property, with the next date.
    if (MISSED.test(text) && BINS.test(text)) {
      const missed = await this.missedBin(council, p, conv, text);
      if (missed) return missed;
    }

    // 4. Bin days, for the resident's own property.
    if (BINS.test(text) && (WHEN.test(text) || QUESTION.test(text))) return this.bins(council, p, text);

    // 5. A question the help articles answer.
    if (QUESTION.test(text)) {
      const kb = await this.fromArticles(council, text);
      if (kb) return kb;
    }

    // 6. A problem to report. A wh- question ("who will win...", "what time
    //    does the pool open") is never read as a report: it asks, it does not tell.
    if (!/^\s*(who|why|will|when|what|which|how|where)\b/i.test(text)) {
      const reported = await this.report(council, p, conv, text, false);
      if (reported) return reported;
    }

    // 7. A statement the articles might still answer.
    const kb = await this.fromArticles(council, text);
    if (kb) return kb;
    return {
      reply: 'I am not sure I can help with that. I answer from the council\'s published information and your own account: try asking when a bin is collected, or tell me about a problem to report. Or say "talk to a person".',
      intent: 'unknown', sources: [], suggestions: ['When is my glass bin collected?', 'Report a pothole', 'Talk to a person'],
    };
  }

  /** A missed collection: the council's missed bin request type, at the
   *  resident's own property, confirmed before it is lodged. */
  private async missedBin(council: string, p: PortalPrincipal, conv: any, text: string) {
    const props = await this.portal.properties(council, p).catch(() => [] as any[]);
    if (!props.length) return null;
    const lower = text.toLowerCase();
    const prop = props.find((x: any) => String(x.address || x.formattedAddress || '').toLowerCase().split(/[ ,]+/).filter((w: string) => w.length > 2 && /\d|[a-z]{4,}/.test(w)).some((w: string) => lower.includes(w))) || props[0];
    const [t] = await this.tenant.query<any>(council,
      `SELECT t.id, t.name FROM property.sr_request_type t
        WHERE t.is_active AND COALESCE(t.kind,'service')='service' AND COALESCE(t.is_public, true)
          AND (t.code ILIKE '%MISSED%' OR t.name ILIKE '%missed%bin%' OR t.name ILIKE '%missed%collection%')
        ORDER BY (t.name ILIKE '%missed%bin%') DESC, t.name LIMIT 1`).catch(() => [] as any[]);
    if (!t) return null;
    const stream = STREAMS.find((s) => s.re.test(text));
    const where = prop.address || prop.formattedAddress || 'your property';
    let next = '';
    try {
      const cal = await this.collections.forProperty(council, prop.propertyId);
      const n = stream ? cal.next.find((x: any) => stream.match.test(`${x.code} ${x.shortName} ${x.name}`)) : null;
      if (n) next = ` Its next collection is ${longDate(n.date)}.`; else if (!stream && cal.next[0]) next = ` The next collection is ${longDate(cal.next[0].date)}.`;
    } catch { /* the date is a courtesy */ }
    const description = `${stream ? `The ${stream.say} bin` : 'The bin'} was not collected${/last week/i.test(text) ? ' last week' : /this week|today|yesterday/i.test(text) ? ' this week' : ''}.`;
    const pending = { text, typeId: t.id, typeName: t.name, description, address: where, locationKind: 'address', fields: {} };
    await this.setState(council, conv, { awaiting: 'confirm_request', pending });
    return {
      reply: `Sorry about that. I can report a ${t.name} at ${where} for you: ${description.charAt(0).toLowerCase()}${description.slice(1)}${next} Shall I lodge it? Say yes or no.`,
      intent: 'request_confirm', sources: [{ kind: 'request_type', id: t.id, title: t.name }], awaiting: 'confirm_request' as const, suggestions: ['Yes', 'No'],
    };
  }

  private async bins(council: string, p: PortalPrincipal, text: string) {
    const props = await this.portal.properties(council, p).catch(() => [] as any[]);
    if (!props.length) {
      return { reply: 'I cannot see a property on your account yet. Add yours in My Properties and I can tell you your bin days.', intent: 'bins_no_property', sources: [], actions: [{ label: 'Open My Properties', screen: 'Properties' as const }] };
    }
    const lower = text.toLowerCase();
    const prop = props.find((x: any) => String(x.address || x.formattedAddress || '').toLowerCase().split(/[ ,]+/).filter((w: string) => w.length > 2 && /\d|[a-z]{4,}/.test(w)).some((w: string) => lower.includes(w))) || props[0];
    const cal = await this.collections.forProperty(council, prop.propertyId);
    const where = cal.address || prop.address || 'your property';
    const sources = [{ kind: 'property', id: prop.propertyId, title: where }, { kind: 'bin_calendar', title: 'The council\'s collection calendar' }];
    if (cal.unserviced || !cal.next.length) return { reply: `The council has no kerbside collection recorded for ${where}. If that seems wrong, say "talk to a person".`, intent: 'bins_unserviced', sources };
    const stream = STREAMS.find((s) => s.re.test(text));
    const describe = (n: any) => `${n.name || n.shortName}${n.lidColourName ? ` (${n.lidColourName} lid)` : ''} is next collected on ${longDate(n.date)}${n.movedFrom ? `, moved from ${longDate(n.movedFrom)}${n.changeReason ? ` because of ${n.changeReason}` : ''}` : ''}`;
    if (stream) {
      const n = cal.next.find((x: any) => stream.match.test(`${x.code} ${x.shortName} ${x.name}`));
      if (!n) return { reply: `${where} does not have a ${stream.say} bin collection recorded. Its bins are: ${cal.next.map((x: any) => x.shortName || x.name).join(', ')}.`, intent: 'bins_none_of_that_kind', sources };
      return { reply: `Your ${describe(n)}, at ${where}. Put it out the night before.`, intent: 'bins', sources };
    }
    return { reply: `At ${where}: ${cal.next.map((n: any) => `the ${describe(n)}`).join('; ')}.`, intent: 'bins', sources };
  }

  /** The best community article, if one really answers: at least two of the
   *  question's words, stemmed, in the article, or one in its title. */
  private async fromArticles(council: string, text: string) {
    const rows = await this.tenant.query<any>(council,
      `WITH q AS (SELECT array_agg(lexeme) AS w FROM unnest(to_tsvector('english', $1)))
       SELECT a.id, a.title, a.summary, a.external_body AS body,
              (SELECT count(*) FROM unnest((SELECT w FROM q)) x WHERE x = ANY(tsvector_to_array(to_tsvector('english', coalesce(a.title,'') || ' ' || coalesce(a.summary,'') || ' ' || coalesce(a.external_body,''))))) AS hits,
              (SELECT count(*) FROM unnest((SELECT w FROM q)) x WHERE x = ANY(tsvector_to_array(to_tsvector('english', coalesce(a.title,''))))) AS title_hits
         FROM property.kb_article a
        WHERE a.status='published' AND a.community_visible AND COALESCE(a.external_body,'') <> ''
        ORDER BY 5 DESC, 4 DESC, a.title LIMIT 3`, [text]);
    const best = rows.find((r: any) => Number(r.hits) >= 2 || Number(r.title_hits) >= 1);
    if (!best) return null;
    const gist = firstSentences(best.summary || best.body, 2) || firstSentences(best.body, 2);
    return {
      reply: `From the council's help article "${best.title}": ${gist} Open the article for the full details.`,
      intent: 'article', sources: [{ kind: 'kb_article', id: best.id, title: best.title }], actions: [{ label: 'Open the article', screen: 'HelpArticle' as const, params: { id: String(best.id) } }],
    };
  }

  /** Read a problem with the same intake as Report a Problem. Null when the
   *  words do not name a problem it can classify. */
  private async report(council: string, p: PortalPrincipal, conv: any, text: string, force: boolean): Promise<Omit<AssistantReply, 'conversationId' | 'automated'> | null> {
    const r: any = await this.portal.aiCreateRequest(council, p, { text }).catch(() => null);
    if (!r) return null;
    if (r.notLodgeableOnline) {
      const n = r.notLodgeableOnline;
      return { reply: `That sounds like ${n.typeName || 'something'} the council does not take online. ${htmlToPlainText(n.customerInstructions || n.instructions || '') || 'Please phone the council.'}`.trim(), intent: 'not_lodgeable', sources: [{ kind: 'request_type', id: n.typeId, title: n.typeName }] };
    }
    if (!r.confident || !r.typeId) {
      if (!force) return null;
      await this.setState(council, conv, {});
      return { reply: 'I could not tell what kind of problem that is. Use Report a Problem to choose it yourself, or say "talk to a person".', intent: 'request_unclear', sources: [] };
    }
    const pending = { text: r.descriptionOriginal || text, typeId: r.typeId, typeName: r.typeName, description: r.description, address: r.address, locationKind: r.locationKind, fields: r.fields || {} };
    if (!r.address) {
      await this.setState(council, conv, { awaiting: 'address', pending });
      return { reply: `I can report that as ${r.typeName}. Where is it? Give me the street address.`, intent: 'request_needs_address', sources: [{ kind: 'request_type', id: r.typeId, title: r.typeName }], awaiting: 'address' as const };
    }
    await this.setState(council, conv, { awaiting: 'confirm_request', pending });
    return {
      reply: `I can report a ${r.typeName} at ${r.address}: "${r.description}". Shall I lodge it? Say yes or no.`,
      intent: 'request_confirm', sources: [{ kind: 'request_type', id: r.typeId, title: r.typeName }], awaiting: 'confirm_request' as const, suggestions: ['Yes', 'No'],
    };
  }

  private async lodge(council: string, p: PortalPrincipal, conv: any, pending: any) {
    const res: any = await this.portal.createServiceRequest(council, p, {
      typeId: pending.typeId, description: pending.description, location: pending.address, locationKind: pending.locationKind || 'address',
      intakeData: Object.keys(pending.fields || {}).length ? pending.fields : null,
    });
    await this.setState(council, conv, {});
    const reference = res?.referenceNumber || res?.reference_number || res?.reference || '';
    return {
      reply: `Done. Your ${pending.typeName} request is lodged and its number is ${reference}. You can follow it in My Requests.`,
      intent: 'request_lodged', sources: [{ kind: 'request_type', id: pending.typeId, title: pending.typeName }], request: { id: res.id, reference },
    };
  }

  async history(council: string, p: PortalPrincipal, id: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('Conversation not found');
    const [c] = await this.tenant.query<any>(council, `SELECT id FROM property.assistant_conversation WHERE id=$1 AND customer_id=$2`, [id, p.customerId]);
    if (!c) throw new NotFoundException('Conversation not found');
    return this.tenant.query(council, `SELECT role, text, intent, sources, created_at AS "at" FROM property.assistant_message WHERE conversation_id=$1 ORDER BY id`, [id]);
  }

  // ===========================================================================
  //  STAFF
  // ===========================================================================
  handoffs(council: string, q: any) {
    const all = q?.status === 'all';
    return this.tenant.query(council,
      `SELECT c.id, c.customer_id AS "customerId", cu.full_name AS "customerName", c.handoff_requested_at AS "requestedAt", c.handoff_handled_at AS "handledAt",
              c.handoff_note AS note, (SELECT json_agg(json_build_object('role', m.role, 'text', m.text, 'at', m.created_at) ORDER BY m.id) FROM property.assistant_message m WHERE m.conversation_id=c.id) AS messages
         FROM property.assistant_conversation c LEFT JOIN property.customer cu ON cu.id=c.customer_id
        WHERE c.handoff_requested_at IS NOT NULL ${all ? '' : 'AND c.handoff_handled_at IS NULL'}
        ORDER BY c.handoff_requested_at LIMIT 200`);
  }

  async handled(council: string, user: string | null, id: string, note: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('Conversation not found');
    if (!String(note || '').trim()) throw new BadRequestException('Say what was done.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.assistant_conversation SET handoff_handled_at=now(), handoff_handled_by=$2, handoff_note=$3 WHERE id=$1 AND handoff_requested_at IS NOT NULL RETURNING customer_id`,
      [id, user, String(note).trim().slice(0, 2000)]));
    if (!r.rowCount) throw new NotFoundException('Conversation not found');
    return { ok: true };
  }

  /** A customer's history and open items, in a few sentences, from the
   *  records themselves. */
  async customerSummary(council: string, customerId: string) {
    if (!UUID.test(String(customerId))) throw new NotFoundException('Customer not found');
    const [c] = await this.tenant.query<any>(council, `SELECT full_name, created_at FROM property.customer WHERE id=$1 AND erased_at IS NULL`, [customerId]);
    if (!c) throw new NotFoundException('Customer not found');
    const open = await this.tenant.query<any>(council,
      `SELECT sr.id, sr.reference_number AS reference, t.name AS type, st.name AS status, sr.due_date AS "dueDate", (sr.due_date < now()) AS overdue
         FROM property.service_request sr JOIN property.sr_status st ON st.id=sr.status_id LEFT JOIN property.sr_request_type t ON t.id=sr.type_id
        WHERE sr.customer_id=$1 AND sr.deleted_at IS NULL AND NOT sr.is_draft AND st.is_open ORDER BY sr.received_date`, [customerId]);
    const [counts] = await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.service_request WHERE customer_id=$1 AND deleted_at IS NULL AND NOT is_draft) AS requests,
              (SELECT count(*)::int FROM property.service_request WHERE customer_id=$1 AND received_date > now() - interval '12 months' AND deleted_at IS NULL AND NOT is_draft) AS "lastYear",
              (SELECT count(*)::int FROM property.complaint WHERE customer_id=$1 AND stage <> 'closed') AS "openComplaints",
              (SELECT round(avg(score),1)::float FROM property.sr_survey WHERE customer_id=$1 AND status='responded') AS "surveyAverage",
              (SELECT count(*)::int FROM property.sr_survey_followup f JOIN property.service_request s ON s.id=f.request_id WHERE s.customer_id=$1 AND f.status='open') AS "openFollowups"`, [customerId]).catch(() => [{}] as any[]);
    const recent = await this.tenant.query<any>(council,
      `SELECT kind, direction, subject, occurred_at AS "at" FROM property.communication WHERE entity_code='customer' AND record_id=$1 ORDER BY occurred_at DESC LIMIT 5`, [customerId]);
    const parts: string[] = [];
    parts.push(`${c.full_name} has ${counts?.requests ?? 0} request${counts?.requests === 1 ? '' : 's'} on record, ${counts?.lastYear ?? 0} in the last year.`);
    if (open.length) parts.push(`${open.length} ${open.length === 1 ? 'is' : 'are'} open: ${open.slice(0, 5).map((o: any) => `${o.reference} ${o.type} (${o.status}${o.overdue ? ', overdue' : ''})`).join('; ')}.`);
    else parts.push('None is open.');
    if (counts?.openComplaints) parts.push(`${counts.openComplaints} complaint${counts.openComplaints === 1 ? ' is' : 's are'} open.`);
    if (counts?.surveyAverage != null) parts.push(`Their average survey score is ${counts.surveyAverage} out of 5${counts.openFollowups ? `, with ${counts.openFollowups} low score follow up open` : ''}.`);
    if (recent.length) parts.push(`Last contact: ${recent[0].kind} ${recent[0].direction === 'outbound' ? 'to' : 'from'} them, "${recent[0].subject || ''}".`);
    return { summary: parts.join(' '), open, counts, recent, generated: 'From the records, on this server; no AI provider was used.' };
  }
}

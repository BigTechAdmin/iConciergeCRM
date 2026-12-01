/* =============================================================================
 * search.service.ts: search by meaning, and suggested replies (CRM-06).
 *
 * HOW A SEARCH FINDS THINGS THAT DO NOT CONTAIN ITS WORDS
 *   1. The words are stemmed and grouped into CONCEPTS with a council
 *      thesaurus: "bins" is a concept that also means waste, rubbish, garbage,
 *      recycling and collection; "picked up" means collected, emptied, missed;
 *      "rain" means weather, storm, wet. A request that says "garbage not
 *      collected during the storm" shares none of the words of "bins not
 *      picked up in the rain" and every one of its concepts.
 *   2. Where the council has an AI provider and has left the switch on, the
 *      model adds related terms of its own. Only the QUERY goes to the model,
 *      never a record, and the call is logged.
 *   3. PostgreSQL full-text search with a GIN index over search_document finds
 *      the candidates, and ranking rewards the documents that match the most
 *      concepts, then the ts_rank of the match.
 *
 * WHY NOT VECTOR EMBEDDINGS. pgvector is not part of a standard PostgreSQL
 * install on a council's Windows server, and this product adds no
 * dependencies a council has to install. Concept expansion over a GIN index
 * meets the same acceptance test, runs offline, and over a hundred thousand
 * documents answers in well under the two seconds required.
 *
 * WHAT A USER MAY SEE. Every result is checked against the user's own
 * permissions: requests need requests.view; a complaint needs complaints.view
 * and the restricted-complaint rule (property.complaint_can_read); articles
 * need kb.view; a document needs the permission of the record it is on. A
 * result the user may not read is not counted, not hinted at, not returned.
 * ===========================================================================*/
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { AiService } from '../ai/ai.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { hasPermission } from '../auth/auth.decorators';
import { CollectionService } from '../waste/collection.service';

/** The council thesaurus: each line is one concept. Words are matched on
 *  their English stem, so "bins", "bin" and "binned" are one word here. */
export const CONCEPTS: string[][] = [
  ['bin', 'bins', 'waste', 'rubbish', 'garbage', 'trash', 'recycling', 'recycle', 'fogo', 'organics', 'kerbside', 'wheelie', 'refuse', 'litter'],
  ['pick up', 'picked up', 'pickup', 'collect', 'collected', 'collection', 'empty', 'emptied', 'missed', 'skipped', 'not taken'],
  ['rain', 'raining', 'rainy', 'weather', 'storm', 'stormy', 'wet', 'downpour', 'flood', 'flooding', 'wind', 'heat'],
  ['pothole', 'hole', 'crack', 'cracked', 'road damage', 'surface', 'bitumen', 'asphalt'],
  ['road', 'street', 'lane', 'carriageway', 'avenue'],
  ['footpath', 'pavement', 'sidewalk', 'path', 'kerb', 'gutter', 'trip'],
  ['tree', 'branch', 'limb', 'foliage', 'pruning', 'prune', 'roots', 'vegetation', 'hedge'],
  ['drain', 'stormwater', 'pit', 'blocked', 'blockage', 'overflow', 'overflowing', 'pipe'],
  ['dog', 'dogs', 'puppy', 'barking', 'bark', 'animal', 'pet', 'cat', 'attack', 'wandering'],
  ['park', 'parking', 'parked', 'vehicle', 'car', 'truck', 'abandoned', 'driveway'],
  ['noise', 'noisy', 'loud', 'music', 'party', 'construction'],
  ['graffiti', 'tagging', 'vandalism', 'vandalised', 'damage', 'damaged', 'broken'],
  ['dumped', 'dumping', 'illegal', 'mattress', 'furniture', 'hard waste', 'hard rubbish'],
  ['light', 'streetlight', 'lamp', 'lighting', 'dark'],
  ['rates', 'rate', 'notice', 'instalment', 'payment', 'pay', 'overdue', 'arrears'],
  ['complaint', 'complain', 'unhappy', 'dissatisfied', 'rude', 'poor service'],
  ['late', 'delay', 'delayed', 'slow', 'waiting', 'still', 'again', 'repeated', 'weeks'],
  // IT Service Management (build 41)
  ['laptop', 'computer', 'pc', 'desktop', 'notebook', 'device', 'machine', 'workstation'],
  ['password', 'login', 'log in', 'sign in', 'locked out', 'lockout', 'account', 'reset', 'mfa', 'authenticator'],
  ['printer', 'printing', 'print', 'scanner', 'toner', 'paper jam'],
  ['email', 'outlook', 'mailbox', 'inbox', 'calendar'],
  ['network', 'wifi', 'wi-fi', 'internet', 'vpn', 'connection', 'offline', 'disconnected'],
  ['crash', 'crashed', 'freeze', 'frozen', 'error', 'not responding', 'bug', 'fault', 'outage', 'down'],
  ['install', 'installation', 'software', 'application', 'app', 'licence', 'update', 'upgrade'],
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'in', 'on', 'at', 'to', 'for', 'is', 'are', 'was', 'were', 'not', 'no', 'my', 'our', 'it', 'its', 'with', 'by', 'from', 'be', 'been', 'this', 'that', 'there', 'please']);

export interface Actor { id: string | null; permissions?: string[] }

function words(s: string): string[] {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));
}

@Injectable()
export class SearchService implements OnModuleInit {
  private readonly log = new Logger('Search');
  private readonly expansionCache = new Map<string, { at: number; terms: string[] }>();
  constructor(private readonly tenant: TenantService, private readonly ai: AiService, private readonly maintenance: MaintenanceService,
              private readonly collections: CollectionService) {}

  onModuleInit() {
    this.maintenance.onCouncilTick('search.index', async (council) => { await this.drain(council, 5000); });
  }

  /** Build the documents for whatever changed. Background work. */
  async drain(council: string, limit = 5000): Promise<number> {
    return this.tenant.withUser(council, null, async (c) => {
      const rows = (await c.query(
        `DELETE FROM property.search_queue WHERE (entity, record_id) IN
           (SELECT entity, record_id FROM property.search_queue ORDER BY queued_at LIMIT $1 FOR UPDATE SKIP LOCKED)
         RETURNING entity, record_id`, [limit])).rows;
      for (const r of rows) await c.query(`SELECT property.search_refresh($1, $2)`, [r.entity, r.record_id]);
      return rows.length;
    });
  }

  async status(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.search_document) AS indexed, (SELECT count(*)::int FROM property.search_queue) AS queued,
              (SELECT max(updated_at) FROM property.search_document) AS "lastIndexed"`))[0];
  }

  async features(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT search_expansion AS "searchExpansion", suggested_replies AS "suggestedReplies", triage, resident_assistant AS "residentAssistant"
         FROM property.ai_feature_setting WHERE id=1`))[0];
  }

  async saveFeatures(council: string, user: string | null, dto: any) {
    const b = (v: any) => (typeof v === 'boolean' ? v : null);
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.ai_feature_setting SET search_expansion=COALESCE($1,search_expansion), suggested_replies=COALESCE($2,suggested_replies),
              triage=COALESCE($3,triage), resident_assistant=COALESCE($4,resident_assistant), updated_at=now(), updated_by=$5 WHERE id=1`,
      [b(dto?.searchExpansion), b(dto?.suggestedReplies), b(dto?.triage), b(dto?.residentAssistant), user]));
    return this.features(council);
  }

  /** The concepts a query touches, each a set of tsquery-safe terms. */
  private concepts(q: string, extra: string[]): string[][] {
    const text = ' ' + words(q).join(' ') + ' ';
    const groups: string[][] = [];
    const used = new Set<string>();
    for (const concept of CONCEPTS) {
      const hit = concept.find((t) => text.includes(' ' + t + ' ') || text.includes(' ' + t + 's '));
      if (hit) { groups.push(concept); concept.forEach((t) => t.split(' ').forEach((w) => used.add(w))); }
    }
    for (const w of words(q)) if (!used.has(w) && w.length > 2) groups.push([w]);
    if (extra.length) groups.push(extra);
    return groups;
  }

  private async expand(council: string, q: string, actor: Actor | null): Promise<string[]> {
    const f = await this.features(council).catch(() => null);
    if (!f?.searchExpansion || !(await this.ai.isConfigured(council).catch(() => false))) return [];
    const key = `${council}:${q.toLowerCase()}`;
    const hit = this.expansionCache.get(key);
    if (hit && Date.now() - hit.at < 600_000) return hit.terms;
    const system = 'You expand a council customer service search query into related search words. Reply with a JSON array of at most 12 single words or short phrases, lowercase, no explanation.';
    const out = await this.ai.completeJson<string[]>(council, system, q, { maxTokens: 120 }).catch(() => null);
    const terms = Array.isArray(out) ? out.map((x) => String(x).toLowerCase().replace(/[^a-z\s]/g, '').trim()).filter(Boolean).slice(0, 12) : [];
    await this.audit(council, 'search_expansion', null, null, null, actor?.id ?? null, `${system}\n\n${q}`, JSON.stringify(terms));
    this.expansionCache.set(key, { at: Date.now(), terms });
    return terms;
  }

  async audit(council: string, feature: string, entity: string | null, recordId: string | null, customerId: string | null, userId: string | null, prompt: string, response: string | null) {
    await this.tenant.query(council,
      `INSERT INTO property.ai_audit_log (feature, entity, record_id, customer_id, user_id, prompt, response,
              provider, model)
       SELECT $1,$2,$3,$4,$5,$6,$7, provider, model FROM property.sr_ai_config WHERE id=1
       UNION ALL SELECT $1,$2,$3,$4,$5,$6,$7, NULL, NULL WHERE NOT EXISTS (SELECT 1 FROM property.sr_ai_config WHERE id=1)`,
      [feature, entity, recordId, customerId, userId, prompt.slice(0, 20000), response ? response.slice(0, 20000) : null]).catch(() => undefined);
  }

  async search(council: string, actor: Actor, q: string, opts: { entity?: string; limit?: number } = {}) {
    const query = String(q || '').trim().slice(0, 300);
    if (query.length < 2) throw new BadRequestException('Type at least two letters to search.');
    const can = (p: string) => hasPermission(actor?.permissions, p);
    const allowed = ['service_request', 'complaint', 'kb_article', 'itsm_record', 'attachment'].filter((e) =>
      e === 'service_request' ? can('requests.view') : e === 'complaint' ? can('complaints.view') : e === 'kb_article' ? can('kb.view') : e === 'itsm_record' ? can('itsm.view') : true);
    const kinds = opts.entity && allowed.includes(opts.entity) ? [opts.entity] : allowed;
    if (!kinds.length) throw new ForbiddenException('You have no access to anything this search covers.');
    const started = Date.now();
    const extra = await this.expand(council, query, actor);
    const groups = this.concepts(query, extra);
    if (!groups.length) return { query, results: [], concepts: [], tookMs: 0 };
    /* One tsquery per concept (its terms ORed) and the union of all of them
       for the index lookup. plainto_tsquery stems and escapes each term, so
       nothing a person types can be tsquery syntax. */
    const groupSql = (i: number) => `(SELECT string_agg('(' || plainto_tsquery('english', t)::text || ')', ' | ') FROM unnest($${i}::text[]) t WHERE plainto_tsquery('english', t)::text <> '')`;
    const params: any[] = [kinds, uuidOr(actor?.id), can('complaints.restricted'), can('customers.view'), can('requests.view'), can('complaints.view')];
    const gIdx: number[] = [];
    for (const g of groups) { params.push(g); gIdx.push(params.length); }
    /* Each query is built ONCE, in a materialised CTE, then referenced by
       name: written inline, to_tsquery ran again for every candidate row. */
    const gDefs = gIdx.map((i, k) => `to_tsquery('english', COALESCE(${groupSql(i)}, '')) AS g${k}`);
    const gq = gIdx.map((_i, k) => `q.g${k}`);
    const anyQ = 'q.qa';
    const qCte = `q AS MATERIALIZED (SELECT z.*, (${gIdx.map((_i, k) => `z.g${k}`).join(' || ')}) AS qa FROM (SELECT ${gDefs.join(', ')}) z)`;
    const coverage = gq.map((g) => `(d.tsv @@ ${g})::int`).join(' + ');
    const limit = Math.min(Math.max(Number(opts.limit) || 25, 1), 100);
    params.push(limit);
    const rows = await this.tenant.query<any>(council,
      `WITH ${qCte}, hit AS (
         SELECT d.entity, d.record_id, d.parent_entity, d.parent_id, d.title, d.body,
                (${coverage}) AS concepts, ts_rank_cd(d.tsv, q.qa) AS rank, q.qa
           FROM q, property.search_document d
          WHERE d.entity = ANY($1) AND d.tsv @@ (${anyQ})
          -- By the output names, so each is computed once per row, not twice.
          ORDER BY concepts DESC, rank DESC
          LIMIT 400)
       SELECT h.entity, h.record_id, h.parent_entity, h.parent_id, h.title, h.body, h.concepts, h.rank,
              ts_headline('english', left(h.body, 4000), h.qa, 'MaxWords=30, MinWords=12, StartSel=«, StopSel=»') AS snippet
         FROM hit h
        WHERE CASE h.entity
                WHEN 'complaint' THEN property.complaint_can_read(h.record_id, $2, $3)
                WHEN 'attachment' THEN CASE h.parent_entity
                    WHEN 'service_request' THEN $5
                    WHEN 'complaint' THEN $6 AND property.complaint_can_read(h.parent_id, $2, $3)
                    WHEN 'customer' THEN $4 ELSE false END
                ELSE true END
        ORDER BY h.concepts DESC, h.rank DESC
        LIMIT $${params.length}`, params);
    const label: Record<string, string> = { service_request: 'Service request', complaint: 'Complaint or feedback', kb_article: 'Knowledge article', itsm_record: 'IT record', attachment: 'Document' };
    return {
      query, concepts: groups.map((g) => g[0]), expandedByAi: extra.length > 0, tookMs: Date.now() - started,
      results: rows.map((r) => ({
        entity: r.entity, id: r.record_id, title: r.title, snippet: r.snippet, matched: Number(r.concepts),
        source: r.entity === 'attachment' ? `${label.attachment} on a ${String(r.parent_entity).replace('_', ' ')}` : label[r.entity],
        parentEntity: r.parent_entity || null, parentId: r.parent_id || null,
      })),
    };
  }

  // ===========================================================================
  //  SUGGESTED REPLY
  // ===========================================================================
  async suggestReply(council: string, actor: Actor, dto: any) {
    const entity = String(dto?.entity || '');
    const id = String(dto?.id || '');
    if (!UUID.test(id) || !['service_request', 'complaint'].includes(entity)) throw new BadRequestException('Choose a service request or a complaint.');
    const can = (p: string) => hasPermission(actor?.permissions, p);
    let subject = '', text = '', customerId: string | null = null, propertyId: string | null = null, typeName = '';
    if (entity === 'service_request') {
      if (!can('requests.edit')) throw new ForbiddenException('Drafting a reply needs requests.edit.');
      const r = (await this.tenant.query<any>(council,
        `SELECT sr.reference_number, sr.description, sr.customer_id, sr.property_id, t.name AS type FROM property.service_request sr
           LEFT JOIN property.sr_request_type t ON t.id=sr.type_id WHERE sr.id=$1 AND sr.deleted_at IS NULL`, [id]))[0];
      if (!r) throw new NotFoundException('Service request not found');
      subject = `${r.reference_number} ${r.type || ''}`; text = `${r.type || ''} ${r.description || ''}`; customerId = r.customer_id; propertyId = r.property_id; typeName = r.type || '';
    } else {
      if (!can('complaints.edit')) throw new ForbiddenException('Drafting a reply needs complaints.edit.');
      const r = (await this.tenant.query<any>(council,
        `SELECT reference_number, subject, description, customer_id, property_id FROM property.complaint
          WHERE id=$1 AND property.complaint_can_read(id, $2, $3)`, [id, uuidOr(actor?.id), can('complaints.restricted')]))[0];
      if (!r) throw new NotFoundException('Complaint not found');
      subject = `${r.reference_number} ${r.subject}`; text = `${r.subject} ${r.description || ''}`; customerId = r.customer_id; propertyId = r.property_id;
    }
    /* Grounding: published articles a resident may read, and the property's
       own collection days. Nothing else. */
    const groups = this.concepts(text, []);
    const params: any[] = [];
    const gIdx = groups.map((g) => { params.push(g); return params.length; });
    const anyQ = gIdx.map((i) => `to_tsquery('english', COALESCE((SELECT string_agg('(' || plainto_tsquery('english', t)::text || ')', ' | ') FROM unnest($${i}::text[]) t WHERE plainto_tsquery('english', t)::text <> ''), ''))`).join(' || ') || `to_tsquery('english','')`;
    const articles = await this.tenant.query<any>(council,
      `SELECT a.id, a.title, a.summary, property.search_strip(a.external_body) AS body
         FROM property.kb_article a JOIN property.search_document d ON d.entity='kb_article' AND d.record_id=a.id
        WHERE a.status='published' AND a.community_visible AND COALESCE(a.external_body,'') <> '' AND d.tsv @@ (${anyQ})
        ORDER BY ts_rank_cd(d.tsv, (${anyQ})) DESC LIMIT 3`, params).catch(() => []);
    const cust = customerId ? (await this.tenant.query<any>(council, `SELECT first_name, full_name FROM property.customer WHERE id=$1 AND erased_at IS NULL`, [customerId]))[0] : null;
    const prop = propertyId ? (await this.tenant.query<any>(council, `SELECT formatted_address FROM property.property WHERE id=$1`, [propertyId]))[0] : null;
    const cal = propertyId ? await this.collections.forProperty(council, propertyId).catch(() => null) : null;
    const bins = (cal?.next || []).map((n: any) => ({ stream: `${n.shortName} (${n.lidColourName} lid)`, day: longDate(n.date) }));
    const sources = [
      ...articles.map((a: any) => ({ kind: 'kb_article', id: a.id, title: a.title })),
      ...(prop ? [{ kind: 'property', id: propertyId, title: prop.formatted_address }] : []),
    ];
    const greeting = `Dear ${cust?.first_name || cust?.full_name || 'Resident'}`;
    let draft: string | null = null; let usedAi = false;
    const f = await this.features(council).catch(() => null);
    if (f?.suggestedReplies && (await this.ai.isConfigured(council).catch(() => false))) {
      const system = 'You draft a short, polite reply from an Australian council to a resident, in Australian English. Use ONLY the facts in the sources given. If the sources do not answer the question, say the council is looking into it. Never invent dates, fees or commitments. No long dashes. Plain text, under 180 words, starting with the greeting given.';
      const user = `Greeting: ${greeting}\nAbout: ${subject}\nWhat the resident said: ${text.slice(0, 1500)}\n\nSources:\n`
        + articles.map((a: any, i: number) => `[${i + 1}] ${a.title}: ${String(a.summary || '')} ${String(a.body || '').slice(0, 1200)}`).join('\n')
        + (prop ? `\nProperty: ${prop.formatted_address}` : '') + (bins.length ? `\nNext collections: ${bins.map((b: any) => `${b.stream} ${b.day}`).join(', ')}` : '');
      draft = await this.ai.complete(council, system, user, { maxTokens: 400 }).catch(() => null);
      usedAi = !!draft;
      await this.audit(council, 'suggested_reply', entity, id, customerId, actor?.id ?? null, `${system}\n\n${user}`, draft);
    }
    if (!draft) {
      /* No model, or the switch is off: a reply put together from the best
         matching article, so the officer still has something grounded to edit. */
      const a = articles[0];
      draft = `${greeting}\n\nThank you for contacting the council about ${typeName || 'your enquiry'}.`
        + (a ? ` ${String(a.summary || '').trim()} ${String(a.body || '').replace(/\s+/g, ' ').trim().slice(0, 400)}` : ' We are looking into it and will be in touch.')
        + (bins.length ? `\n\nYour next collections: ${bins.map((b: any) => `${b.stream} on ${b.day}`).join(', ')}.` : '')
        + `\n\nKind regards\nThe council`;
    }
    return { draft, sources, usedAi, needsReview: true, note: 'A draft for you to check and edit. Nothing is sent until you send it.' };
  }
}

export function longDate(isoDate: string): string {
  const d = new Date(`${String(isoDate).slice(0, 10)}T00:00:00Z`);
  return d.toLocaleDateString('en-AU', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
}

function uuidOr(v: any): string | null { return v && UUID.test(String(v)) ? String(v) : null; }

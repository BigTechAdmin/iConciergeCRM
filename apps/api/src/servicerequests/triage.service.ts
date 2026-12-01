/* =============================================================================
 * triage.service.ts: what a new request probably is, and who should have it
 * (CRM-07).
 *
 * For every new request: a suggested type, priority, hazard flag, team and a
 * one-line summary, each with a confidence and the reason for it, and a likely
 * duplicate within the council's distance and time window. An officer accepts
 * or changes each suggestion, and what they accepted is recorded, so a council
 * can see how often the suggestions are right.
 *
 * RULES ALWAYS WIN. Where the council's own configuration answers the
 * question, that answer is the suggestion and it says so: the team comes from
 * the request type's routing when the type has one, and the hazard flag is on
 * whenever the type is configured as a possible hazard. The model, or the
 * on-device reading, only fills what the rules leave open.
 *
 * ON-DEVICE FIRST, MODEL WHEN THERE IS ONE. With no AI provider (or the switch
 * off) the suggestions come from the words of the request: hazard and urgency
 * words, the type's own name and synonyms. With a provider, the model's reading
 * of the description is asked for and recorded with its source.
 * ===========================================================================*/
import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { AiService } from '../ai/ai.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SrAssignmentService } from './sr-assignment.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];

const URGENT = /\b(injur\w*|bleed\w*|unconscious|fire|smoke|gas leak|live wire|power line|electrocut\w*|collapse\w*|trapped|emergency)\b/i;
const HIGH = /\b(danger\w*|hazard\w*|unsafe|fall(en|ing)?|tripp?\w*|flood\w*|sinkhole|attack\w*|bit(e|ten)|sharp|asbestos|blocking|blocked road|deep|child(ren)?|school)\b/i;
const LOW = /\b(enquir\w*|question|suggest\w*|whenever|no rush|not urgent|minor|small)\b/i;
const HAZARD = /\b(danger\w*|hazard\w*|unsafe|trip\w*|fall(en|ing)?|live wire|power line|flood\w*|sinkhole|sharp|needle|syringe|asbestos|collapse\w*|deep hole|exposed)\b/i;

function stems(s: string): Set<string> {
  return new Set(String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 2).map((w) => w.replace(/(ing|ed|es|s)$/, '')));
}
function summarise(desc: string): string {
  const t = String(desc || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const first = (t.match(/^.*?[.!?](\s|$)/) || [t])[0].trim();
  return first.length > 140 ? first.slice(0, 137).replace(/\s+\S*$/, '') + '...' : first;
}

@Injectable()
export class TriageService {
  private readonly log = new Logger('Triage');
  constructor(private readonly tenant: TenantService, private readonly ai: AiService, private readonly notifications: NotificationsService,
    @Optional() private readonly assignment?: SrAssignmentService) {}

  async settings(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT duplicate_distance_m AS "duplicateDistanceM", duplicate_days AS "duplicateDays" FROM property.sr_triage_settings WHERE id=1`))[0];
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const m = dto?.duplicateDistanceM === undefined ? null : Number(dto.duplicateDistanceM);
    const d = dto?.duplicateDays === undefined ? null : Number(dto.duplicateDays);
    if (m !== null && (!Number.isInteger(m) || m < 1 || m > 5000)) throw new BadRequestException('The duplicate distance is 1 to 5,000 metres.');
    if (d !== null && (!Number.isInteger(d) || d < 1 || d > 365)) throw new BadRequestException('The duplicate window is 1 to 365 days.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.sr_triage_settings SET duplicate_distance_m=COALESCE($1,duplicate_distance_m), duplicate_days=COALESCE($2,duplicate_days),
              updated_at=now(), updated_by=$3 WHERE id=1`, [m, d, user]));
    return this.settings(council);
  }

  /** Work out and record the suggestions for one request. Never throws:
   *  triage is advice, and a request must lodge whether or not it is triaged. */
  async triage(council: string, requestId: string): Promise<any | null> {
    try { return await this.triageInner(council, requestId); }
    catch (e: any) { this.log.warn(`Triage of ${requestId} failed: ${e?.message || e}`); return null; }
  }

  private async triageInner(council: string, requestId: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT sr.id, sr.description, sr.type_id, sr.priority, sr.property_id, sr.created_at, sr.is_draft,
              COALESCE(sr.latitude, CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>1)::numeric END) AS lat,
              COALESCE(sr.longitude, CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>0)::numeric END) AS lng,
              t.name AS type_name, t.synonyms, t.action_group_id, t.is_possible_hazard
         FROM property.service_request sr
         LEFT JOIN property.sr_request_type t ON t.id = sr.type_id
         LEFT JOIN property.property p ON p.id = sr.property_id
        WHERE sr.id=$1`, [requestId]))[0];
    if (!r || r.is_draft) return null;
    const desc = String(r.description || '');
    const confidence: Record<string, number> = {};
    const reasons: Record<string, string> = {};

    // ---- type: the type's own words against the description.
    const types = await this.tenant.query<any>(council,
      `SELECT id, name, synonyms, action_group_id, is_possible_hazard FROM property.sr_request_type WHERE is_active AND COALESCE(kind,'service')='service'`);
    const d = stems(desc + ' ' + (r.type_name || ''));
    let best: any = null, bestScore = 0;
    for (const t of types) {
      const ws = stems(`${t.name} ${t.synonyms || ''}`);
      let s = 0; for (const w of ws) if (d.has(w)) s++;
      const score = ws.size ? s / Math.min(ws.size, 4) : 0;
      if (score > bestScore) { best = t; bestScore = score; }
    }
    let suggestedType = r.type_id;
    if (best && best.id !== r.type_id && bestScore >= 0.75) {
      suggestedType = best.id; confidence.type = Math.min(0.9, bestScore); reasons.type = `The description reads like ${best.name}.`;
    } else { confidence.type = r.type_id ? 0.9 : 0.3; reasons.type = r.type_id ? 'The type chosen fits the description.' : 'No type was chosen.'; }
    const typeRow = types.find((t) => t.id === suggestedType) || r;

    // ---- priority and hazard: words, then the type's own configuration.
    let priority = 'normal';
    if (URGENT.test(desc)) { priority = 'urgent'; confidence.priority = 0.85; reasons.priority = `It mentions "${desc.match(URGENT)![0]}".`; }
    else if (HIGH.test(desc)) { priority = 'high'; confidence.priority = 0.7; reasons.priority = `It mentions "${desc.match(HIGH)![0]}".`; }
    else if (LOW.test(desc)) { priority = 'low'; confidence.priority = 0.6; reasons.priority = `It reads as "${desc.match(LOW)![0]}".`; }
    else { confidence.priority = 0.5; reasons.priority = 'Nothing in it suggests more or less than normal.'; }
    let hazard = HAZARD.test(desc);
    confidence.hazard = hazard ? 0.75 : 0.6;
    reasons.hazard = hazard ? `It mentions "${desc.match(HAZARD)![0]}".` : 'Nothing in it describes a hazard.';
    if (typeRow.is_possible_hazard) { hazard = true; confidence.hazard = 1; reasons.hazard = 'The council has configured this request type as a possible hazard.'; }

    // ---- team: the rules first.
    let team: string | null = typeRow.action_group_id || null;
    let teamSource: 'rules' | 'on_device' | 'ai' = 'rules';
    if (team) { confidence.team = 1; reasons.team = 'The request type routes to this team.'; }
    else { teamSource = 'on_device'; confidence.team = 0; reasons.team = 'The request type has no team set.'; }
    /* Build 32 (item 9): the request type's routing table, by suburb, ward or
       zone, decides first, and its reason is what the triage queue shows. */
    const routed = await this.assignment?.routeFor(council, r.id, suggestedType).catch(() => null);
    if (routed && (routed.actionGroupId || routed.officerUserId)) {
      if (routed.actionGroupId) team = routed.actionGroupId;
      teamSource = 'rules'; confidence.team = routed.matched ? 1 : confidence.team; reasons.team = routed.reason;
    }

    let summary = summarise(desc);
    let source: 'ai' | 'on_device' = 'on_device';

    // ---- the model, where there is one and the switch is on.
    const f = (await this.tenant.query<any>(council, `SELECT triage FROM property.ai_feature_setting WHERE id=1`))[0];
    if (f?.triage && desc.trim() && (await this.ai.isConfigured(council).catch(() => false))) {
      const system = 'You triage a council service request. Reply with JSON only: {"priority":"low|normal|high|urgent","hazard":true|false,"summary":"one sentence under 20 words","confidence":0.0-1.0,"reason":"short"}.';
      const out = await this.ai.completeJson<any>(council, system, `Type: ${typeRow.name || r.type_name || 'not chosen'}\nDescription: ${desc.slice(0, 1500)}`, { maxTokens: 200 }).catch(() => null);
      if (out && PRIORITIES.includes(out.priority)) {
        source = 'ai';
        priority = out.priority; confidence.priority = Math.max(0, Math.min(1, Number(out.confidence) || 0.7)); reasons.priority = String(out.reason || 'The model read it this way.').slice(0, 200);
        if (!typeRow.is_possible_hazard && typeof out.hazard === 'boolean') { hazard = out.hazard; confidence.hazard = confidence.priority; reasons.hazard = 'The model read it this way.'; }
        if (out.summary) summary = String(out.summary).slice(0, 200);
      }
      await this.tenant.query(council,
        `INSERT INTO property.ai_audit_log (feature, entity, record_id, customer_id, prompt, response)
         SELECT 'triage','service_request',$1, customer_id, $2, $3 FROM property.service_request WHERE id=$1`,
        [requestId, `${system}\n\n${desc.slice(0, 1500)}`, out ? JSON.stringify(out) : null]).catch(() => undefined);
    }

    // ---- a likely duplicate: same type, within the distance and the window.
    const s = await this.settings(council);
    const dup = (await this.tenant.query<any>(council,
      `SELECT o.id, CASE WHEN $3::numeric IS NULL OR o_lat IS NULL THEN NULL ELSE
                6371000 * 2 * asin(sqrt(power(sin(radians(o_lat - $3::numeric)/2),2) + cos(radians($3::numeric)) * cos(radians(o_lat)) * power(sin(radians(o_lng - $4::numeric)/2),2))) END AS dist
         FROM (SELECT o.id, o.property_id, o.created_at, o.finalised_date,
                      COALESCE(o.latitude, CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>1)::numeric END) AS o_lat,
                      COALESCE(o.longitude, CASE WHEN p.geometry->>'type'='Point' THEN (p.geometry->'coordinates'->>0)::numeric END) AS o_lng
                 FROM property.service_request o LEFT JOIN property.property p ON p.id=o.property_id
                WHERE o.id <> $1 AND o.type_id = $2 AND NOT o.is_draft AND o.deleted_at IS NULL AND o.group_parent_id IS NULL
                  AND o.created_at >= $6::timestamptz - make_interval(days => $7::int) AND o.created_at <= $6::timestamptz) o
        WHERE (o.property_id IS NOT NULL AND o.property_id = $5)
           OR ($3::numeric IS NOT NULL AND o_lat IS NOT NULL AND
               6371000 * 2 * asin(sqrt(power(sin(radians(o_lat - $3::numeric)/2),2) + cos(radians($3::numeric)) * cos(radians(o_lat)) * power(sin(radians(o_lng - $4::numeric)/2),2))) <= $8)
        ORDER BY o.created_at LIMIT 1`,
      [r.id, suggestedType, r.lat, r.lng, r.property_id, r.created_at, s.duplicateDays, s.duplicateDistanceM]))[0];

    await this.tenant.withUser(council, null, (c) => c.query(
      `INSERT INTO property.sr_triage (request_id, source, suggested_type_id, suggested_priority, suggested_hazard, suggested_team_id, team_source,
          summary, confidence, reasons, duplicate_of, duplicate_distance_m)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (request_id) DO UPDATE SET source=EXCLUDED.source, suggested_type_id=EXCLUDED.suggested_type_id, suggested_priority=EXCLUDED.suggested_priority,
          suggested_hazard=EXCLUDED.suggested_hazard, suggested_team_id=EXCLUDED.suggested_team_id, team_source=EXCLUDED.team_source, summary=EXCLUDED.summary,
          confidence=EXCLUDED.confidence, reasons=EXCLUDED.reasons, duplicate_of=EXCLUDED.duplicate_of, duplicate_distance_m=EXCLUDED.duplicate_distance_m
        WHERE property.sr_triage.decided_at IS NULL`,
      [r.id, source, suggestedType || null, priority, hazard, team, team ? teamSource : null, summary || null,
       JSON.stringify(confidence), JSON.stringify(reasons), dup?.id || null, dup?.dist == null ? null : Math.round(Number(dup.dist))]));
    return this.forRequest(council, r.id);
  }

  async forRequest(council: string, requestId: string) {
    return (await this.tenant.query<any>(council,
      `SELECT x.request_id AS "requestId", sr.reference_number AS reference, sr.description, x.source,
              x.suggested_type_id AS "suggestedTypeId", st.name AS "suggestedTypeName", sr.type_id AS "typeId", ct.name AS "typeName",
              x.suggested_priority AS "suggestedPriority", sr.priority, x.suggested_hazard AS "suggestedHazard", sr.is_possible_hazard AS hazard,
              x.suggested_team_id AS "suggestedTeamId", tg.name AS "suggestedTeamName", x.team_source AS "teamSource",
              sr.action_group_id AS "teamId", ag.name AS "teamName", x.summary, x.confidence, x.reasons,
              x.duplicate_of AS "duplicateOf", d.reference_number AS "duplicateReference", x.duplicate_distance_m AS "duplicateDistanceM",
              x.decided_at AS "decidedAt", x.accepted, x.created_at AS "createdAt"
         FROM property.sr_triage x JOIN property.service_request sr ON sr.id=x.request_id
         LEFT JOIN property.sr_request_type st ON st.id=x.suggested_type_id
         LEFT JOIN property.sr_request_type ct ON ct.id=sr.type_id
         LEFT JOIN property.sr_action_group tg ON tg.id=x.suggested_team_id
         LEFT JOIN property.sr_action_group ag ON ag.id=sr.action_group_id
         LEFT JOIN property.service_request d ON d.id=x.duplicate_of
        WHERE x.request_id=$1`, [requestId]))[0] || null;
  }

  async queue(council: string, q: any) {
    const all = q?.scope === 'all';
    return this.tenant.query(council,
      `SELECT x.request_id AS "requestId", sr.reference_number AS reference, left(sr.description, 200) AS description, ct.name AS "typeName",
              x.suggested_priority AS "suggestedPriority", sr.priority, x.suggested_hazard AS "suggestedHazard", tg.name AS "suggestedTeamName",
              x.summary, x.confidence, x.source, d.reference_number AS "duplicateReference", x.decided_at AS "decidedAt", x.created_at AS "createdAt"
         FROM property.sr_triage x JOIN property.service_request sr ON sr.id=x.request_id
         LEFT JOIN property.sr_request_type ct ON ct.id=sr.type_id
         LEFT JOIN property.sr_action_group tg ON tg.id=x.suggested_team_id
         LEFT JOIN property.service_request d ON d.id=x.duplicate_of
        WHERE sr.deleted_at IS NULL ${all ? '' : 'AND x.decided_at IS NULL AND sr.finalised_date IS NULL'}
        ORDER BY x.created_at DESC LIMIT 300`);
  }

  /**
   * Accept or change each suggestion. `dto.fields` is { type, priority, hazard,
   * team, duplicate }, each true (accept), false (keep what is there), or for
   * type/priority/team a value of the officer's own choosing (override).
   */
  async decide(council: string, user: string | null, requestId: string, dto: any) {
    if (!UUID.test(String(requestId))) throw new NotFoundException('Not found');
    const x = (await this.tenant.query<any>(council, `SELECT * FROM property.sr_triage WHERE request_id=$1`, [requestId]))[0];
    if (!x) throw new NotFoundException('This request has no triage suggestions.');
    const f = dto?.fields || {};
    const accepted: Record<string, any> = {};
    const sets: string[] = []; const args: any[] = [requestId];
    const put = (col: string, v: any) => { args.push(v); sets.push(`${col}=$${args.length}`); };
    const pick = (k: string, suggested: any, valid: (v: any) => boolean) => {
      if (f[k] === true) { accepted[k] = 'accepted'; return suggested; }
      if (f[k] === false || f[k] === undefined) { accepted[k] = 'kept'; return undefined; }
      if (!valid(f[k])) throw new BadRequestException(`That is not a valid ${k}.`);
      accepted[k] = 'changed'; return f[k];
    };
    const p = pick('priority', x.suggested_priority, (v) => PRIORITIES.includes(v));
    if (p !== undefined) put('priority', p);
    const h = f.hazard === true ? x.suggested_hazard : f.hazard === false || f.hazard === undefined ? undefined : !!f.hazard;
    accepted.hazard = f.hazard === true ? 'accepted' : f.hazard === undefined || f.hazard === false ? 'kept' : 'changed';
    if (h !== undefined && h !== null) put('is_possible_hazard', h);
    const t = pick('team', x.suggested_team_id, (v) => UUID.test(String(v)));
    if (t !== undefined && t !== null) put('action_group_id', t);
    const ty = pick('type', x.suggested_type_id, (v) => UUID.test(String(v)));
    if (ty !== undefined && ty !== null) put('type_id', ty);
    let linked = false;
    if (f.duplicate === true && x.duplicate_of) { put('group_parent_id', x.duplicate_of); accepted.duplicate = 'accepted'; linked = true; }
    else accepted.duplicate = x.duplicate_of ? 'kept' : 'none';
    await this.tenant.withUser(council, user, async (c) => {
      if (sets.length) {
        args.push(user); sets.push(`updated_by=$${args.length}`);
        await c.query(`UPDATE property.service_request SET ${sets.join(', ')} WHERE id=$1`, args);
      }
      await c.query(`UPDATE property.sr_triage SET decided_at=now(), decided_by=$2, accepted=$3 WHERE request_id=$1`, [requestId, user, JSON.stringify(accepted)]);
      if (linked) {
        await c.query(`UPDATE property.service_request SET is_group=true WHERE id=$1`, [x.duplicate_of]);
        await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by)
                       SELECT id, status_id, status_id, 'Linked to an earlier report of the same problem', $2 FROM property.service_request WHERE id=$1`, [requestId, user]);
      }
    });
    if (linked) {
      /* The resident is told it is already being handled, by the reference of
         THEIR request; nothing of the earlier reporter's is shared. */
      const me = (await this.tenant.query<any>(council, `SELECT customer_id, reference_number, auto_messages_off FROM property.service_request WHERE id=$1`, [requestId]))[0];
      /* Build 33 (item 14): nothing automated while the request's switch is off. */
      if (me?.customer_id && !me.auto_messages_off) {
        await this.notifications.notifyCustomer(council, {
          customerId: me.customer_id, categoryCode: 'service_updates', topicCode: 'service_requests',
          title: `${me.reference_number}: already being handled`,
          body: 'Someone has already reported this and the council is working on it. We have joined your report to theirs, and you will hear when it is done.',
          linkScreen: 'ServiceRequestDetail', linkParams: { id: requestId, reference: me.reference_number }, moduleCode: 'service_request', sourceRecordId: requestId,
        }).catch(() => undefined);
      }
    }
    return { ok: true, accepted };
  }

  async report(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT k AS field, count(*) FILTER (WHERE v='accepted')::int AS accepted, count(*) FILTER (WHERE v='changed')::int AS changed,
              count(*) FILTER (WHERE v='kept')::int AS kept
         FROM property.sr_triage x CROSS JOIN LATERAL jsonb_each_text(COALESCE(x.accepted, '{}'::jsonb)) AS e(k, v)
        WHERE x.decided_at IS NOT NULL AND v <> 'none' GROUP BY k ORDER BY k`);
    const totals = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS suggested, count(*) FILTER (WHERE decided_at IS NOT NULL)::int AS decided,
              count(*) FILTER (WHERE source='ai')::int AS "byAi", count(*) FILTER (WHERE source='on_device')::int AS "onDevice",
              count(*) FILTER (WHERE duplicate_of IS NOT NULL)::int AS duplicates FROM property.sr_triage`))[0];
    return { totals, byField: rows.map((r) => ({ ...r, acceptanceRate: r.accepted + r.changed ? Math.round((1000 * r.accepted) / (r.accepted + r.changed)) / 10 : null })) };
  }
}

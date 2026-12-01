/* =============================================================================
 * OUTBOUND WEBHOOKS (CRM-16)
 *
 * The database queues an event for each subscriber the moment a request is
 * created, changes status or is finalised, a complaint is lodged, or a
 * customer is updated (migration 0448). This service delivers them.
 *
 * DELIVERY. A POST of the event as JSON, with:
 *   X-iConcierge-Event        the event name, for example request.status_changed
 *   X-iConcierge-Delivery     this delivery's id, the same on every retry, so a
 *                             subscriber can ignore one it has already had
 *   X-iConcierge-Timestamp    seconds since 1970 when this attempt was signed
 *   X-iConcierge-Signature    sha256=<hex HMAC-SHA256 of "<timestamp>.<body>"
 *                             with the subscription's secret>
 * A 2xx answer within ten seconds is delivered. Anything else is tried again
 * after 10 s, 30 s, 2 min, 10 min, 30 min, 2 h, 6 h and 12 h, and then given up
 * on, with every answer kept in the delivery log.
 *
 * The dispatcher looks every two seconds, which is what lets a subscriber hear
 * about a status change inside ten seconds. It reads one indexed row per council
 * when there is nothing to send.
 * ===========================================================================*/
import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHmac, randomBytes } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { secrets } from '../identity/secret-store';
import { assertConfiguredUrl, fetchWithTimeout } from '../common/http-client';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const WEBHOOK_EVENTS: Array<{ key: string; label: string }> = [
  { key: 'request.created', label: 'A service request is created' },
  { key: 'request.status_changed', label: 'A service request changes status' },
  { key: 'request.finalised', label: 'A service request is finalised' },
  { key: 'complaint.created', label: 'A complaint, compliment or suggestion is lodged' },
  { key: 'customer.updated', label: 'A customer record is updated (which fields, never their values)' },
];
const BACKOFF_S = [10, 30, 120, 600, 1800, 7200, 21600, 43200];
const HOOK = (council: string, id: string) => ({ council, table: 'property.webhook_subscription', column: 'secret', rowKey: id });

export function signWebhook(secret: string, timestamp: number, body: string) {
  return 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

@Injectable()
export class WebhooksService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Webhooks');
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  constructor(private readonly tenant: TenantService) {}

  onModuleInit() {
    if (process.env.WEBHOOK_DISPATCH === 'false') return;
    const every = Math.max(500, Number(process.env.WEBHOOK_POLL_MS || 2000));
    this.timer = setInterval(() => { void this.tick(); }, every);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      for (const council of this.tenant.councils()) {
        try { await this.dispatch(council); } catch (e: any) { if (!/does not exist/.test(String(e?.message))) this.log.warn(`${council}: ${e?.message || e}`); }
      }
    } finally { this.running = false; }
  }

  /** Deliver what is due for one council. Claims rows first, so two servers
   *  sharing a database never send the same attempt twice. */
  async dispatch(council: string, limit = 25) {
    const due = await this.tenant.query<any>(council,
      `SELECT 1 FROM property.webhook_delivery WHERE status IN ('pending','failed') AND next_attempt_at <= now() LIMIT 1`);
    if (!due.length) return { sent: 0 };
    const rows = await this.tenant.query<any>(council,
      `UPDATE property.webhook_delivery d SET next_attempt_at = now() + interval '2 minutes'
        WHERE d.id IN (SELECT id FROM property.webhook_delivery WHERE status IN ('pending','failed') AND next_attempt_at <= now()
                        ORDER BY next_attempt_at LIMIT ${Math.min(100, limit)} FOR UPDATE SKIP LOCKED)
        RETURNING d.*`);
    let sent = 0;
    for (const d of rows) { if (await this.attempt(council, d)) sent++; }
    return { sent };
  }

  private async attempt(council: string, d: any): Promise<boolean> {
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.webhook_subscription WHERE id=$1`, [d.subscription_id]);
    const tries = Number(d.attempts) + 1;
    let status: number | null = null; let error: string | null = null;
    if (!s || !s.is_active) error = 'The subscription is switched off.';
    else {
      try {
        const secret = await secrets.readOrNull(this.tenant, council, HOOK(council, s.id), s.secret);
        if (!secret) throw new Error('The subscription has no signing secret.');
        await assertConfiguredUrl(s.url, 'webhook', { requireHttps: true, when: 'sending' });
        const body = JSON.stringify({ ...d.payload, deliveryId: d.id, attempt: tries });
        const ts = Math.floor(Date.now() / 1000);
        const res = await fetchWithTimeout(s.url, {
          method: 'POST', redirect: 'manual', timeoutMs: 10_000,
          headers: { 'Content-Type': 'application/json', 'User-Agent': 'iConciergeCRM-Webhooks/1',
            'X-iConcierge-Event': d.event, 'X-iConcierge-Delivery': d.id, 'X-iConcierge-Timestamp': String(ts),
            'X-iConcierge-Signature': signWebhook(secret, ts, body) },
          body,
        });
        status = res.status;
        try { await res.text(); } catch { /* the body is not ours to keep */ }
        if (status < 200 || status >= 300) error = `The endpoint answered ${status}.`;
      } catch (e: any) { error = String(e?.name === 'AbortError' ? 'No answer within ten seconds.' : e?.message || e).slice(0, 500); }
    }
    const ok = !error;
    const giveUp = !ok && (tries > BACKOFF_S.length || !s || !s.is_active);
    await this.tenant.query(council,
      `UPDATE property.webhook_delivery SET attempts=$2, last_attempt_at=now(), last_status=$3, last_error=$4,
              status=$5, delivered_at=CASE WHEN $5='delivered' THEN now() ELSE delivered_at END,
              next_attempt_at=now() + make_interval(secs => $6) WHERE id=$1`,
      [d.id, tries, status, error, ok ? 'delivered' : giveUp ? 'gave_up' : 'failed', ok || giveUp ? 0 : BACKOFF_S[tries - 1]]);
    return ok;
  }

  // ===========================================================================
  //  SUBSCRIPTIONS
  // ===========================================================================
  async list(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT s.id, s.name, s.url, s.events, s.is_active AS "isActive", (s.secret IS NOT NULL) AS "hasSecret", s.created_at AS "createdAt",
              (SELECT count(*)::int FROM property.webhook_delivery d WHERE d.subscription_id=s.id AND d.status='delivered') AS delivered,
              (SELECT count(*)::int FROM property.webhook_delivery d WHERE d.subscription_id=s.id AND d.status IN ('pending','failed')) AS waiting,
              (SELECT count(*)::int FROM property.webhook_delivery d WHERE d.subscription_id=s.id AND d.status='gave_up') AS "gaveUp"
         FROM property.webhook_subscription s ORDER BY s.name`);
    return { subscriptions: rows, events: WEBHOOK_EVENTS };
  }

  /** Create or change a subscription. A new one gets a secret made here and
   *  shown ONCE in the answer; after that only "replace" shows a new one. */
  async save(council: string, user: string | null, dto: any) {
    const name = String(dto?.name || '').trim();
    const events: string[] = Array.isArray(dto?.events) ? dto.events.map(String) : [];
    const unknown = events.filter((e) => e !== '*' && !WEBHOOK_EVENTS.some((w) => w.key === e));
    if (unknown.length) throw new BadRequestException(`Not an event this product sends: ${unknown.join(', ')}.`);
    const isNew = !dto?.id;
    if (isNew && !name) throw new BadRequestException('Give the subscription a name.');
    if (isNew && !events.length) throw new BadRequestException('Choose at least one event.');
    if (dto?.url !== undefined || isNew) await assertConfiguredUrl(String(dto?.url || ''), 'webhook', { requireHttps: true, when: 'saving' });
    if (!isNew && !UUID.test(String(dto.id))) throw new NotFoundException('Subscription not found');
    let secretShown: string | null = null;
    const id = await this.tenant.withUser(council, user, async (c) => {
      let sid: string;
      if (isNew) {
        sid = (await c.query(`INSERT INTO property.webhook_subscription (name, url, events, is_active, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$5) RETURNING id`,
          [name, String(dto.url).trim(), events, dto?.isActive !== false, user])).rows[0].id;
      } else {
        const r = await c.query(`UPDATE property.webhook_subscription SET name=COALESCE(NULLIF($2,''),name), url=COALESCE($3,url), events=COALESCE($4,events),
            is_active=COALESCE($5,is_active), updated_at=now(), updated_by=$6 WHERE id=$1 RETURNING id`,
          [dto.id, name, dto?.url ? String(dto.url).trim() : null, events.length ? events : null, typeof dto?.isActive === 'boolean' ? dto.isActive : null, user]);
        if (!r.rowCount) throw new NotFoundException('Subscription not found');
        sid = dto.id;
      }
      if (isNew || dto?.replaceSecret === true) {
        secretShown = 'whsec_' + randomBytes(24).toString('base64url');
        await c.query(`UPDATE property.webhook_subscription SET secret=$2 WHERE id=$1`, [sid, await secrets.seal(this.tenant, council, HOOK(council, sid), secretShown)]);
      }
      /* Audited by hand: the table holds a sealed secret, so it has no audit
         trigger. The row says what changed and never the secret. */
      const shown: any = { name: name || undefined, url: dto?.url, events: events.length ? events : undefined, isActive: dto?.isActive };
      if (secretShown) shown.secret = '(replaced)';
      await c.query(`INSERT INTO audit.audit_log (entity_schema, entity_table, record_id, action, changed_by, new_data, changed_keys)
                     VALUES ('property','webhook_subscription',$1,$2,$3,$4::jsonb,$5::text[])`,
        [sid, isNew ? 'insert' : 'update', user, JSON.stringify(shown), Object.keys(shown).filter((k) => shown[k] !== undefined)]);
      return sid;
    });
    const out = (await this.list(council)).subscriptions.find((s: any) => s.id === id);
    return { ...out, ...(secretShown ? { secret: secretShown, secretNote: 'Copy this secret now. It is not shown again.' } : {}) };
  }

  async remove(council: string, user: string | null, id: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('Subscription not found');
    await this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.webhook_subscription WHERE id=$1 RETURNING name`, [id]);
      if (!r.rowCount) throw new NotFoundException('Subscription not found');
      await c.query(`INSERT INTO audit.audit_log (entity_schema, entity_table, record_id, action, changed_by, old_data)
                     VALUES ('property','webhook_subscription',$1,'delete',$2,$3::jsonb)`, [id, user, JSON.stringify({ name: r.rows[0].name })]);
    });
    return { ok: true };
  }

  /** Send a test event to one subscriber now. */
  async ping(council: string, id: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('Subscription not found');
    const [d] = await this.tenant.query<any>(council,
      `INSERT INTO property.webhook_delivery (subscription_id, event, entity, payload)
       SELECT id, 'ping', 'subscription', jsonb_build_object('id', gen_random_uuid(), 'event', 'ping', 'occurredAt', now(), 'entity', 'subscription', 'recordId', id, 'data', '{}'::jsonb)
         FROM property.webhook_subscription WHERE id=$1 RETURNING *`, [id]);
    if (!d) throw new NotFoundException('Subscription not found');
    await this.dispatch(council);
    return this.delivery(council, d.id);
  }

  async deliveries(council: string, q: any) {
    const where: string[] = ['1=1']; const p: any[] = [];
    if (q?.subscriptionId && UUID.test(String(q.subscriptionId))) { p.push(q.subscriptionId); where.push(`d.subscription_id=$${p.length}`); }
    if (q?.status) { p.push(String(q.status)); where.push(`d.status=$${p.length}`); }
    return this.tenant.query(council,
      `SELECT d.id, d.subscription_id AS "subscriptionId", s.name AS subscription, d.event, d.entity, d.record_id AS "recordId", d.status,
              d.attempts, d.last_status AS "lastStatus", d.last_error AS "lastError", d.last_attempt_at AS "lastAttemptAt",
              d.next_attempt_at AS "nextAttemptAt", d.delivered_at AS "deliveredAt", d.created_at AS "createdAt", d.payload
         FROM property.webhook_delivery d JOIN property.webhook_subscription s ON s.id=d.subscription_id
        WHERE ${where.join(' AND ')} ORDER BY d.created_at DESC LIMIT 300`, p);
  }

  async delivery(council: string, id: string) {
    const [d] = (await this.deliveries(council, {})).filter((x: any) => x.id === id) as any[];
    if (d) return d;
    const rows = await this.tenant.query<any>(council, `SELECT id, status, attempts, last_status AS "lastStatus", last_error AS "lastError" FROM property.webhook_delivery WHERE id=$1`, [id]);
    if (!rows[0]) throw new NotFoundException('Delivery not found');
    return rows[0];
  }

  /** Try a delivery again now, including one that was given up on. */
  async redeliver(council: string, user: string | null, id: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('Delivery not found');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.webhook_delivery SET status='pending', next_attempt_at=now(), attempts=CASE WHEN status='gave_up' THEN 0 ELSE attempts END WHERE id=$1 AND status <> 'delivered' RETURNING id`, [id]));
    if (!r.rowCount) throw new BadRequestException('That delivery has already been delivered.');
    await this.dispatch(council);
    return this.delivery(council, id);
  }
}

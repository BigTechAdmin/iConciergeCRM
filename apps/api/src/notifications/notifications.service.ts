import { BadRequestException, Injectable, NotFoundException, Logger, OnModuleInit } from '@nestjs/common';
import { SmsService } from '../sms/sms.service';
import { LetterheadService } from '../brand/letterhead.service';
import { TenantService } from '../database/tenant.service';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { EmailService } from '../email/email.service';
import { PushService, lockScreenPayload } from '../push/push.service';
import { BrandService } from '../brand/brand.service';
import { MessageTemplateService } from '../messaging/message-template.service';
import { brandedEmail, esc as escHtml } from '../common/email-template';
import { RegisterCount } from '../common/register-cap';

/* The row ceiling the composed-messages register applies, named once so the list
   read and the count endpoint beside it cannot drift apart. */
const MESSAGES_CAP = 300;

/* How many deliveries one page of the "who did we tell?" drawer holds, and the
   most one request may ask for. This list is PAGED rather than capped: a
   council-wide notice is one row per resident per channel, so on the scale
   database a single notice is tens of thousands of rows and an officer opens the
   drawer to find ONE resident in it. 100 is a screenful to scroll; the ceiling
   exists so a caller cannot ask for the whole send in one payload by accident. */
const DELIVERY_PAGE = 100;
const DELIVERY_PAGE_MAX = 500;
import {
  Channel, CHANNELS, OPTIONAL_CHANNELS, ALWAYS_ON, ALWAYS_DELIVERED, CHANNEL_LABEL, CHANNEL_REQUIRES,
  normaliseChannels, smsBody,
} from './notification-channels';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';
import {
  bodyMarkingForEvent, bodyWithheldNote, mayReadMessageBody, readableBodyMarkings,
} from './message-sensitivity';

/**
 * THE DELIVERY STATUSES A RETRY MUST NOT WALK PAST.
 *
 * `notification_delivery.status` has exactly six values, fixed by
 * notification_delivery_status_chk in migration 0252, and each one is either
 * terminal or not. Terminal means a further attempt cannot produce a different
 * answer, so running the handler again can only do harm.
 *
 *   'delivered'  it reached them. Terminal.
 *   'simulated'  it was recorded against them and no phone rang, because this
 *                build has no SMS gateway. TERMINAL: the gateway does not exist,
 *                so a retry reaches nobody and writes the resident a second
 *                identical entry on their communications timeline.
 *   'skipped'    there was nowhere to send: no mobile, no email, no device.
 *                Terminal, because a retry cannot conjure one.
 *   'withheld'   a test environment refused to send (migration 0237). Terminal,
 *                because the environment will refuse again, and four retries per
 *                resident turn one blocked broadcast into four times as many
 *                dead-lettered jobs.
 *   'queued'     not attempted yet. NOT terminal.
 *   'failed'     an attempt threw. NOT terminal, and this is the one that has to
 *                stay out of the set: `deliverOne` writes 'failed' to the row
 *                before it rethrows, so treating it as terminal disables the
 *                retry machinery for every channel at once. That is exactly what
 *                the old `!== 'queued'` test did, and a transient SMTP or push
 *                outage permanently lost the message while the queue reported
 *                success.
 *
 * This is a named set rather than a chain of comparisons because the chain was
 * how 'simulated' came to be missing from it: the status was added to the
 * database vocabulary and to the screens, and the one line that decides whether
 * a reclaimed job runs again was three `||`s that nobody thought to extend.
 * Anything added to the check constraint has to be classified HERE, and a value
 * that belongs in neither list is an omission somebody has to make a decision
 * about rather than one that defaults to "retry it".
 */
const TERMINAL_DELIVERY_STATUSES = new Set(['delivered', 'simulated', 'skipped', 'withheld']);

/**
 * Notifications — the council's messages to residents, and the residents'
 * consent about which of them they want.
 *
 * The two rules the whole module is built around:
 *
 *  1. **Consent is checked at SEND time, and the delivery is what is stored.**
 *     Working the audience out when the resident opens their inbox would look
 *     simpler and be wrong twice over: someone who unsubscribes on Tuesday would
 *     lose Monday's notice out of their inbox, and staff could never answer "who
 *     received this?" — which is the first question asked about any notice that
 *     turns out to have been wrong.
 *
 *  2. **An absent preference is not "no".** Preferences are stored only where a
 *     resident has actually decided something; everything else falls back to the
 *     default the category or topic ships with. That is what lets a council add
 *     a topic later without either silently subscribing everybody or silently
 *     excluding them.
 */
@Injectable()
export class NotificationsService implements OnModuleInit {
  private readonly log = new Logger(NotificationsService.name);

  constructor(
    private readonly sms: SmsService,
    private readonly tenant: TenantService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
    private readonly email: EmailService,
    // Push is a channel, not a second notification system: this service still
    // owns consent, the delivery rows and the job. PushService owns only the
    // council's VAPID identity, the resident's device subscriptions and the
    // RFC 8291 encryption — the three things this file has no business knowing.
    private readonly push: PushService,
    // The council's colour, for the email band. Cached; see brand/brand.service.ts.
    private readonly brand: BrandService,
    // The council's own WORDING, where it has written any. Asked at delivery
    // time and null when it has not, so a council that configures nothing keeps
    // exactly the notices it gets today. See messaging/message-template.service.
    private readonly templates: MessageTemplateService,
    // The council's crest and contact block. @Global, like the brand.
    private readonly letterhead: LetterheadService,
  ) {}

  /**
   * Email and SMS go out through the JOB QUEUE, not inline.
   *
   * A broadcast can be thousands of recipients, and sending them from inside the
   * HTTP request that pressed Send would serialise thousands of SMTP round trips
   * into one call that eventually times out — with no way to tell how far it
   * got. This is the same lesson the AR dunning run already learned. One job per
   * delivery, each retried and each recording its own outcome, so a failed
   * address is a failed row rather than a failed broadcast.
   */
  onModuleInit(): void {
    this.registry.register('notify.send', async ({ council, payload }) => this.deliverOne(council, payload));
  }

  // =========================================================================
  //  Catalogue — categories and topics (staff administration)
  // =========================================================================
  async categories(council: string, opts: { activeOnly?: boolean } = {}) {
    const cats = await this.tenant.query<any>(council,
      `SELECT id, code, name, description, icon, tone, sort_order AS "sortOrder",
              default_enabled AS "defaultEnabled", default_channels AS "defaultChannels",
              is_system AS "isSystem", is_active AS "isActive"
         FROM property.notification_category
        ${opts.activeOnly ? 'WHERE is_active' : ''}
        ORDER BY sort_order, name`);
    if (!cats.length) return [];
    const topics = await this.tenant.query<any>(council,
      `SELECT id, category_id AS "categoryId", code, name, description, sort_order AS "sortOrder",
              default_enabled AS "defaultEnabled", is_active AS "isActive"
         FROM property.notification_topic
        ${opts.activeOnly ? 'WHERE is_active' : ''}
        ORDER BY sort_order, name`);
    for (const c of cats) c.topics = topics.filter((t) => t.categoryId === c.id);
    return cats;
  }

  async saveCategory(council: string, user: string | null, dto: any) {
    if (!dto?.name || !String(dto.name).trim()) throw new BadRequestException('A category needs a name');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        // `code` is deliberately not updatable. The software raises system
        // messages by looking a category up by code, so letting an administrator
        // rename the code would quietly break service updates with no error
        // anywhere. The NAME is theirs to change, and that is what residents see.
        const r = await c.query(
          `UPDATE property.notification_category
              SET name=$2, description=$3, icon=$4, tone=$5, sort_order=$6, default_enabled=$7, is_active=$8,
                  default_channels=$9::text[]
            WHERE id=$1 RETURNING id`,
          [dto.id, String(dto.name).trim(), dto.description || null, dto.icon || null, dto.tone || 'teal',
           Number(dto.sortOrder) || 100, dto.defaultEnabled !== false, dto.isActive !== false,
           this.categoryChannels(dto.defaultChannels)]);
        if (!r.rowCount) throw new NotFoundException('Category not found');
        return { id: dto.id };
      }
      const code = String(dto.code || dto.name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
      if (!code) throw new BadRequestException('A category needs a code');
      const ins = await c.query(
        `INSERT INTO property.notification_category (code, name, description, icon, tone, sort_order, default_enabled, is_active, default_channels)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::text[]) RETURNING id`,
        [code, String(dto.name).trim(), dto.description || null, dto.icon || null, dto.tone || 'teal',
         Number(dto.sortOrder) || 100, dto.defaultEnabled !== false, dto.isActive !== false,
         this.categoryChannels(dto.defaultChannels)]);
      return { id: ins.rows[0].id };
    });
  }

  async deleteCategory(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const cat = (await c.query(`SELECT is_system FROM property.notification_category WHERE id=$1`, [id])).rows[0];
      if (!cat) throw new NotFoundException('Category not found');
      // A system category is where the software puts service updates. Deleting it
      // would leave that code with nowhere to write and no way to say so.
      if (cat.is_system) throw new BadRequestException('This category is used by the system and can’t be deleted. Switch it off instead if you don’t want residents to see it.');
      const used = (await c.query(`SELECT 1 FROM property.notification_message WHERE category_id=$1 LIMIT 1`, [id])).rows[0];
      if (used) throw new BadRequestException('Notifications have already been sent in this category, so it can’t be deleted. Switch it off instead.');
      await c.query(`DELETE FROM property.notification_category WHERE id=$1`, [id]);
      return { id, deleted: true };
    });
  }

  async saveTopic(council: string, user: string | null, dto: any) {
    if (!dto?.categoryId) throw new BadRequestException('Choose which category this topic belongs to');
    if (!dto?.name || !String(dto.name).trim()) throw new BadRequestException('A topic needs a name');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.notification_topic SET name=$2, description=$3, sort_order=$4, default_enabled=$5, is_active=$6
            WHERE id=$1 RETURNING id`,
          [dto.id, String(dto.name).trim(), dto.description || null, Number(dto.sortOrder) || 100,
           dto.defaultEnabled !== false, dto.isActive !== false]);
        if (!r.rowCount) throw new NotFoundException('Topic not found');
        return { id: dto.id };
      }
      const code = String(dto.code || dto.name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
      if (!code) throw new BadRequestException('A topic needs a code');
      const ins = await c.query(
        `INSERT INTO property.notification_topic (category_id, code, name, description, sort_order, default_enabled, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [dto.categoryId, code, String(dto.name).trim(), dto.description || null,
         Number(dto.sortOrder) || 100, dto.defaultEnabled !== false, dto.isActive !== false]);
      return { id: ins.rows[0].id };
    });
  }

  async deleteTopic(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const used = (await c.query(`SELECT 1 FROM property.notification_message WHERE topic_id=$1 LIMIT 1`, [id])).rows[0];
      if (used) throw new BadRequestException('Notifications have already been sent on this topic, so it can’t be deleted. Switch it off instead.');
      const r = await c.query(`DELETE FROM property.notification_topic WHERE id=$1 RETURNING id`, [id]);
      if (!r.rowCount) throw new NotFoundException('Topic not found');
      return { id, deleted: true };
    });
  }

  // =========================================================================
  //  Preferences — what a resident has decided
  // =========================================================================
  /**
   * The categories and topics as ONE resident sees them, with their own
   * subscription state resolved: their explicit choice where they made one,
   * otherwise the default.
   */
  async preferencesFor(council: string, customerId: string) {
    const cats = await this.categories(council, { activeOnly: true });
    const prefs = await this.tenant.query<any>(council,
      `SELECT category_id AS "categoryId", topic_id AS "topicId", enabled
         FROM property.notification_preference WHERE customer_id=$1`, [customerId]);
    const catPref = new Map(prefs.filter((p) => !p.topicId).map((p) => [p.categoryId, p.enabled]));
    const topicPref = new Map(prefs.filter((p) => p.topicId).map((p) => [p.topicId, p.enabled]));
    // How they want to be told, resolved the same way: their choice for this
    // category, then their account-wide choice, then what the category ships
    // with. Returned per category because that is the level the resident sets
    // it at — per topic would be over-fine, one global switch too blunt.
    const chanRows = await this.tenant.query<any>(council,
      `SELECT category_id AS "categoryId", channel, enabled
         FROM property.notification_channel_preference WHERE customer_id=$1`, [customerId]);
    const accountChan = new Map(chanRows.filter((r) => !r.categoryId).map((r) => [r.channel, r.enabled]));
    const catChan = new Map(chanRows.filter((r) => r.categoryId).map((r) => [`${r.categoryId}:${r.channel}`, r.enabled]));
    // Whether a channel can physically reach them. A toggle that silently never
    // sends is worse than one that says "we don't have your mobile number".
    const contact = (await this.tenant.query<any>(council,
      `SELECT NULLIF(email::text,'') AS email, NULLIF(mobile,'') AS mobile FROM property.customer WHERE id=$1`, [customerId]))[0] || {};
    // Push is "reachable" only once a browser has actually subscribed. Unlike
    // email and SMS there is nothing for the resident to type in — they grant
    // the permission on the device they want alerts on, and the settings screen
    // says so rather than offering a switch that could never send anything.
    const pushDevices = await this.push.deviceCount(council, customerId);
    const reachable: Record<string, boolean> = {
      inapp: true, email: !!contact.email, sms: !!contact.mobile, push: pushDevices > 0,
    };
    // "Receive email notifications" on My Account vetoes every email copy at send
    // time. A switch here that reads "on" while that one is off would be a lie, so
    // the veto travels with the channel and the screen can say where it lives —
    // otherwise a resident switches email on here, gets nothing, and has no way to
    // find out why.
    const emailOptOut = !!(await this.tenant.query<any>(council,
      `SELECT 1 FROM property.portal_account
        WHERE customer_id=$1 AND receive_email_notifications=false LIMIT 1`, [customerId]))[0];

    return cats.map((c: any) => ({
      id: c.id, code: c.code, name: c.name, description: c.description,
      icon: c.icon, tone: c.tone,
      channels: OPTIONAL_CHANNELS.map((ch) => {
        const own = catChan.has(`${c.id}:${ch}`) ? catChan.get(`${c.id}:${ch}`)
          : accountChan.has(ch) ? accountChan.get(ch)
          : normaliseChannels(c.defaultChannels).includes(ch);
        return {
          channel: ch,
          label: CHANNEL_LABEL[ch],
          enabled: !!own,
          chosen: catChan.has(`${c.id}:${ch}`) || accountChan.has(ch),
          // Set when the council could not reach them this way even if they
          // asked — the app explains rather than lying about it.
          unreachable: !reachable[ch],
          needs: CHANNEL_REQUIRES[ch],
          // Reachable, chosen, and still not sent: the master switch on My Account
          // is off. Named separately from `unreachable` because the fix is a
          // different one — a tick box, not a missing email address.
          blockedByAccount: ch === 'email' && emailOptOut,
        };
      }),
      enabled: catPref.has(c.id) ? !!catPref.get(c.id) : c.defaultEnabled,
      // `chosen` says whether this is the resident's own decision or the default
      // they simply have not touched. The app does not need it, but the staff
      // subscriber view does — "1,200 subscribed" means something quite different
      // when 1,190 of them have never opened the screen.
      chosen: catPref.has(c.id),
      topics: (c.topics || []).map((t: any) => ({
        id: t.id, code: t.code, name: t.name, description: t.description,
        subscribed: topicPref.has(t.id) ? !!topicPref.get(t.id) : t.defaultEnabled,
        chosen: topicPref.has(t.id),
      })),
    }));
  }

  /** In-app is never optional (it is the record), so it is always present in a
   *  category's channel set no matter what a caller sends. */
  private categoryChannels(v: any): string[] {
    const set = new Set(normaliseChannels(v));
    set.add(ALWAYS_ON);
    return CHANNELS.filter((c) => set.has(c));
  }

  /**
   * Record how a resident wants to be told about one category — or, with no
   * category, their account-wide default for that channel.
   *
   * Kept apart from `setPreference` because they answer different questions:
   * that one is "do I want this?", this one is "how?". A resident can want every
   * service update and still not want to be texted about any of them.
   */
  async setChannelPreference(council: string, customerId: string, dto: { categoryId?: string | null; channel: string; enabled: boolean }) {
    const channel = String(dto?.channel || '');
    if (!OPTIONAL_CHANNELS.includes(channel as Channel)) {
      // in-app lands here if a client ever tries to switch it off. It is not a
      // channel you opt out of — switching the CATEGORY off is how you stop
      // hearing about something, and that stops every channel at once.
      throw new BadRequestException(`${CHANNEL_LABEL[ALWAYS_ON]} can’t be turned off on its own — switch the whole category off instead.`);
    }
    const enabled = dto?.enabled === true;
    return this.tenant.withUser(council, null, async (c) => {
      if (dto.categoryId) {
        const cat = (await c.query(`SELECT id FROM property.notification_category WHERE id=$1 AND is_active`, [dto.categoryId])).rows[0];
        if (!cat) throw new NotFoundException('That category is not available');
        await c.query(
          `INSERT INTO property.notification_channel_preference (customer_id, category_id, channel, enabled)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (customer_id, category_id, channel) WHERE category_id IS NOT NULL
           DO UPDATE SET enabled=EXCLUDED.enabled, updated_at=now()`,
          [customerId, dto.categoryId, channel, enabled]);
        return { categoryId: dto.categoryId, channel, enabled };
      }
      await c.query(
        `INSERT INTO property.notification_channel_preference (customer_id, category_id, channel, enabled)
         VALUES ($1,NULL,$2,$3)
         ON CONFLICT (customer_id, channel) WHERE category_id IS NULL
         DO UPDATE SET enabled=EXCLUDED.enabled, updated_at=now()`,
        [customerId, channel, enabled]);
      return { categoryId: null, channel, enabled };
    });
  }

  /** Record one decision. A category switch and a topic switch are the same
   *  operation with and without a topic. */
  async setPreference(council: string, customerId: string, dto: { categoryId?: string; topicId?: string; enabled: boolean }) {
    const enabled = dto?.enabled === true;
    return this.tenant.withUser(council, null, async (c) => {
      if (dto?.topicId) {
        const t = (await c.query(`SELECT category_id FROM property.notification_topic WHERE id=$1 AND is_active`, [dto.topicId])).rows[0];
        if (!t) throw new NotFoundException('That topic is not available');
        await c.query(
          `INSERT INTO property.notification_preference (customer_id, category_id, topic_id, enabled)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (customer_id, topic_id) WHERE topic_id IS NOT NULL
           DO UPDATE SET enabled=EXCLUDED.enabled, updated_at=now()`,
          [customerId, t.category_id, dto.topicId, enabled]);
        return { topicId: dto.topicId, enabled };
      }
      if (!dto?.categoryId) throw new BadRequestException('Choose a category or a topic');
      const cat = (await c.query(`SELECT id FROM property.notification_category WHERE id=$1 AND is_active`, [dto.categoryId])).rows[0];
      if (!cat) throw new NotFoundException('That category is not available');
      await c.query(
        `INSERT INTO property.notification_preference (customer_id, category_id, topic_id, enabled)
         VALUES ($1,$2,NULL,$3)
         ON CONFLICT (customer_id, category_id) WHERE topic_id IS NULL
         DO UPDATE SET enabled=EXCLUDED.enabled, updated_at=now()`,
        [customerId, dto.categoryId, enabled]);
      return { categoryId: dto.categoryId, enabled };
    });
  }

  // =========================================================================
  //  The resident's inbox
  // =========================================================================
  /**
   * The resident's inbox — the IN-APP copy of each message and nothing else.
   *
   * One message raises one delivery row per channel: the in-app copy, plus an
   * email row and an SMS row for whoever asked to be told those ways as well.
   * They are all the same notice. Reading every row back meant a resident who
   * had email switched on saw every notification twice — two cards with the same
   * text and two different ids — marking one read left the other bold, and
   * removing one left its twin sitting there. The in-app copy is the one the app
   * is showing, so it is the only one this reads.
   */
  inbox(council: string, customerId: string, opts: { unreadOnly?: boolean; limit?: number } = {}) {
    const limit = Math.min(200, Math.max(1, Number(opts.limit) || 100));
    return this.tenant.query<any>(council,
      `SELECT d.id, d.read_at AS "readAt", d.created_at AS "receivedAt",
              m.id AS "messageId", m.message_number AS "reference", m.title, m.body,
              m.link_screen AS "linkScreen", m.link_params AS "linkParams",
              m.source, m.module_code AS "moduleCode", m.source_record_id AS "sourceRecordId",
              c.code AS "categoryCode", c.name AS "category", c.icon, c.tone,
              t.code AS "topicCode", t.name AS "topic"
         FROM property.notification_delivery d
         JOIN property.notification_message m ON m.id = d.message_id
         JOIN property.notification_category c ON c.id = m.category_id
         LEFT JOIN property.notification_topic t ON t.id = m.topic_id
        WHERE d.customer_id = $1 AND d.channel = 'inapp' AND d.dismissed_at IS NULL ${opts.unreadOnly ? 'AND d.read_at IS NULL' : ''}
        ORDER BY d.created_at DESC
        LIMIT ${limit}`, [customerId]);
  }

  /** The badge number, counted over the same rows the inbox shows. Counting every
   *  channel's row made the badge say four when the inbox held two notices. */
  async unreadCount(council: string, customerId: string): Promise<number> {
    const r = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.notification_delivery
        WHERE customer_id=$1 AND channel='inapp' AND read_at IS NULL AND dismissed_at IS NULL`, [customerId]);
    return Number(r[0]?.n || 0);
  }

  /** Mark one of the resident's OWN deliveries read. Scoped by customer_id in the
   *  WHERE clause, so a guessed id reads nothing and changes nothing. */
  async markRead(council: string, customerId: string, deliveryId: string) {
    const r = await this.tenant.query<any>(council,
      `UPDATE property.notification_delivery SET read_at=COALESCE(read_at, now())
        WHERE id=$1 AND customer_id=$2 AND dismissed_at IS NULL RETURNING id, read_at AS "readAt"`, [deliveryId, customerId]);
    if (!r.length) throw new NotFoundException('That notification is not on your account');
    return r[0];
  }

  /** Mark everything in the inbox read. Scoped to the in-app rows for the same
   *  reason the inbox is: an email row's read_at describes nothing a resident did,
   *  and counting it made "Mark all as read" report twice the number it cleared. */
  async markAllRead(council: string, customerId: string) {
    const r = await this.tenant.query<any>(council,
      `UPDATE property.notification_delivery SET read_at=now()
        WHERE customer_id=$1 AND channel='inapp' AND read_at IS NULL AND dismissed_at IS NULL RETURNING id`, [customerId]);
    return { marked: r.length };
  }

  /**
   * Clear one notification from the resident's own inbox.
   *
   * It is DISMISSED, not deleted. The delivery row is also the council's record
   * that this person was told — and "who did we tell?" is the first question
   * asked about any notice that turns out to have been wrong. A resident tidying
   * their inbox must not be able to erase that. It is gone from their app, which
   * is what they asked for and all they can see.
   */
  async deleteDelivery(council: string, customerId: string, deliveryId: string) {
    const r = await this.tenant.query<any>(council,
      `UPDATE property.notification_delivery SET dismissed_at=now()
        WHERE id=$1 AND customer_id=$2 AND dismissed_at IS NULL RETURNING id`, [deliveryId, customerId]);
    if (!r.length) throw new NotFoundException('That notification is not on your account');
    return { id: deliveryId, deleted: true };
  }

  // =========================================================================
  //  Composing and sending (staff)
  // =========================================================================
  /**
   * One predicate for the register and the count beside it.
   *
   * ---- WHY THE SEARCH KNOWS WHO IS ASKING ---------------------------------
   *
   * `q` has always searched the title OR the body. A notice whose body is
   * withheld from this reader (notifications/message-sensitivity.ts) must not be
   * findable BY that body, or the count endpoint beside this register becomes an
   * oracle for the thing that was withheld: type a guess, read the number, and
   * the wording is reconstructed a word at a time without the body ever being
   * rendered. Hiding a field on a screen while leaving it searchable is the
   * commonest way a redaction turns out not to be one.
   *
   * So a marked row's body is in the `q` predicate only for a reader who may read
   * it. The title is always searched, for everybody: it says an application was
   * decided, not why, which is the tier `rates.view` already carries.
   *
   * ONE ARRAY PARAMETER, and no second copy of `hasPermission` written in SQL.
   * The markings are a closed vocabulary (BODY_MARKINGS), the caller filters them
   * through the one `hasPermission` in the product, and the database is asked only
   * whether the row's marking is in the resulting set. Cost: nothing measurable —
   * `body_permission` is NULL on essentially every row, so the added disjunct is
   * a null test the planner resolves before it looks at the array.
   */
  private messagesWhere(
    opts: { status?: string; categoryId?: string; q?: string },
    readableMarkings: string[] = [],
  ) {
    const params: any[] = []; const where: string[] = [];
    if (opts.status) { params.push(opts.status); where.push(`m.status=$${params.length}`); }
    if (opts.categoryId) { params.push(opts.categoryId); where.push(`m.category_id=$${params.length}`); }
    if (opts.q) {
      params.push(`%${opts.q}%`);
      const like = `$${params.length}`;
      params.push(readableMarkings);
      const mine = `$${params.length}::text[]`;
      where.push(`(m.title ILIKE ${like}`
        + ` OR (m.body ILIKE ${like} AND (m.body_permission IS NULL OR m.body_permission = ANY(${mine}))))`);
    }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  /**
   * Take the wording off a row this reader may not read it on, and say so in
   * place of it.
   *
   * Applied in TypeScript on the way out rather than as a CASE in the SELECT,
   * because the sentence that replaces the body is written once, beside the
   * table that decides the marking, and because the rule about who holds a
   * permission is `hasPermission` and lives in one place. The register returns at
   * most 300 rows and the detail returns one, so this is a loop over a page.
   */
  private redactBody<T extends { body?: string | null; bodyPermission?: string | null }>(row: T, user: any): T {
    const marking = row?.bodyPermission ?? null;
    /* `bodyPermission` is scaffolding for this decision and not something any
       screen asked for, so it does not travel. What travels is the answer. */
    delete (row as any).bodyPermission;
    if (!row || mayReadMessageBody(user?.permissions, marking)) return row;
    (row as any).body = null;
    (row as any).bodyWithheld = true;
    (row as any).bodyWithheldNote = bodyWithheldNote(marking as string);
    return row;
  }

  /**
   * How many messages the filters really match, against the 300 the register
   * shows.
   *
   * Most of what is in this table is not something anybody composed. Every
   * module in the product raises notifications: a service request changing
   * status, a bin collection changed by a public holiday, a permit approaching
   * expiry, an invoice falling due. A council pushing a few dozen a day fills
   * three hundred rows inside a fortnight, and the composed messages an officer
   * actually came here to find are then buried under machine traffic they cannot
   * page past, because the grid filters only the three hundred it was given.
   *
   * The count is honest about which three hundred, and the screen's status and
   * category controls are the ones that reach the rest: both filter on the
   * server. The read-through count on each row is already per-message and is not
   * affected by any of this.
   *
   * Measured on the scale database (2,000 messages against a 400,000-row delivery
   * table): 10 ms for the count, against 54 to 99 ms for the 300-row list read
   * beside it, which carries a correlated read-through subquery per row. The
   * count is a bare count over one table and never touches deliveries at all.
   */
  async messagesCount(council: string, opts: { status?: string; categoryId?: string; q?: string } = {},
                      user?: any): Promise<RegisterCount> {
    const { wsql, params } = this.messagesWhere(opts, readableBodyMarkings(user?.permissions));
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.notification_message m ${wsql}`, params);
    return { total: Number(r?.n || 0), cap: MESSAGES_CAP };
  }

  async messages(council: string, opts: { status?: string; categoryId?: string; q?: string } = {}, user?: any) {
    const { wsql, params } = this.messagesWhere(opts, readableBodyMarkings(user?.permissions));
    const rows = await this.tenant.query<any>(council,
      `SELECT m.id, m.message_number AS "reference", m.title, m.body, m.status, m.audience, m.source,
              m.body_permission AS "bodyPermission",
              m.sent_at AS "sentAt", m.sent_count AS "sentCount", m.scheduled_for AS "scheduledFor",
              m.created_at AS "createdAt", m.link_screen AS "linkScreen",
              c.id AS "categoryId", c.name AS "category", c.icon, c.tone,
              t.id AS "topicId", t.name AS "topic",
              cust.full_name AS "customer",
              -- Read-through, the number that says whether a notice landed.
              (SELECT count(*) FROM property.notification_delivery d WHERE d.message_id=m.id AND d.read_at IS NOT NULL)::int AS "readCount"
         FROM property.notification_message m
         JOIN property.notification_category c ON c.id = m.category_id
         LEFT JOIN property.notification_topic t ON t.id = m.topic_id
         LEFT JOIN property.customer cust ON cust.id = m.customer_id
        ${wsql}
        ORDER BY COALESCE(m.sent_at, m.created_at) DESC
        LIMIT ${MESSAGES_CAP}`, params);
    return rows.map((r) => this.redactBody(r, user));
  }

  async message(council: string, id: string, user?: any) {
    const m = (await this.tenant.query<any>(council,
      `SELECT m.id, m.message_number AS "reference", m.title, m.body, m.status, m.audience, m.source,
              m.body_permission AS "bodyPermission",
              m.category_id AS "categoryId", m.topic_id AS "topicId",
              m.link_screen AS "linkScreen", m.link_params AS "linkParams",
              m.customer_id AS "customerId", m.module_code AS "moduleCode", m.source_record_id AS "sourceRecordId",
              m.scheduled_for AS "scheduledFor", m.sent_at AS "sentAt", m.sent_count AS "sentCount",
              m.created_at AS "createdAt",
              c.name AS "category", t.name AS "topic", cust.full_name AS "customer"
         FROM property.notification_message m
         JOIN property.notification_category c ON c.id = m.category_id
         LEFT JOIN property.notification_topic t ON t.id = m.topic_id
         LEFT JOIN property.customer cust ON cust.id = m.customer_id
        WHERE m.id=$1`, [id]))[0];
    if (!m) throw new NotFoundException('Notification not found');
    m.stats = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS delivered,
              count(*) FILTER (WHERE read_at IS NOT NULL)::int AS read,
              count(*) FILTER (WHERE dismissed_at IS NOT NULL)::int AS dismissed
         FROM property.notification_delivery WHERE message_id=$1`, [id]))[0] || { delivered: 0, read: 0, dismissed: 0 };
    /* LAST, so the counts and the delivery figures are unaffected: who a notice
       went to and whether it was read are facts about the SEND, not about its
       wording, and withholding them would answer a question nobody asked. */
    return this.redactBody(m, user);
  }

  async saveMessage(council: string, user: string | null, dto: any) {
    if (!dto?.categoryId) throw new BadRequestException('Choose a category');
    if (!dto?.title || !String(dto.title).trim()) throw new BadRequestException('Give the notification a title');
    const audience = ['subscribers', 'all', 'customer'].includes(dto.audience) ? dto.audience : 'subscribers';
    if (audience === 'customer' && !dto.customerId) throw new BadRequestException('Choose the resident this is for');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        // A sent notification is a record of what people were told. Editing the
        // words afterwards would make the copy in somebody's inbox disagree with
        // the copy on file, and there would be no way to tell which they read.
        const cur = (await c.query(`SELECT status FROM property.notification_message WHERE id=$1`, [dto.id])).rows[0];
        if (!cur) throw new NotFoundException('Notification not found');
        if (cur.status === 'sent') throw new BadRequestException('This notification has already been sent, so it can’t be edited. Send a follow-up instead.');
        await c.query(
          `UPDATE property.notification_message
              SET category_id=$2, topic_id=$3, title=$4, body=$5, audience=$6, customer_id=$7,
                  link_screen=$8, link_params=$9::jsonb, scheduled_for=$10
            WHERE id=$1`,
          [dto.id, dto.categoryId, dto.topicId || null, String(dto.title).trim(), dto.body || null,
           audience, audience === 'customer' ? dto.customerId : null,
           dto.linkScreen || null, JSON.stringify(dto.linkParams || {}), dto.scheduledFor || null]);
        return { id: dto.id };
      }
      const ref = (await c.query(`SELECT meta.next_ref('seq_notification','NOT-',5) AS v`)).rows[0].v;
      const ins = await c.query(
        `INSERT INTO property.notification_message
           (message_number, category_id, topic_id, title, body, audience, customer_id, link_screen, link_params, scheduled_for, source, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,'staff','draft',$11) RETURNING id`,
        [ref, dto.categoryId, dto.topicId || null, String(dto.title).trim(), dto.body || null,
         audience, audience === 'customer' ? dto.customerId : null,
         dto.linkScreen || null, JSON.stringify(dto.linkParams || {}), dto.scheduledFor || null, user]);
      return { id: ins.rows[0].id, reference: ref };
    });
  }

  async deleteMessage(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT status FROM property.notification_message WHERE id=$1`, [id])).rows[0];
      if (!cur) throw new NotFoundException('Notification not found');
      if (cur.status === 'sent') throw new BadRequestException('A sent notification can’t be deleted — it is what residents were told.');
      await c.query(`DELETE FROM property.notification_message WHERE id=$1`, [id]);
      return { id, deleted: true };
    });
  }

  /**
   * How many residents a notice would reach, without sending it.
   *
   * Staff should be able to see "this goes to 1,240 people" BEFORE they press
   * send, because the difference between 1,240 and 4 is usually a mis-set
   * audience and there is no way to un-send.
   */
  async audiencePreview(council: string, dto: { categoryId?: string; topicId?: string; audience?: string; customerId?: string }) {
    if (dto?.audience === 'customer') return { count: dto.customerId ? 1 : 0 };
    if (!dto?.categoryId) throw new BadRequestException('Choose a category');
    const r = await this.tenant.query<any>(council, this.audienceSql('count(*)::int AS n'),
      [dto.categoryId, dto.topicId || null, dto.audience === 'all']);
    return { count: Number(r[0]?.n || 0) };
  }

  /**
   * The audience, as one SQL expression used by both the preview and the send —
   * deliberately the same text, because a preview that does not match the send
   * is worse than no preview.
   *
   * $1 category, $2 topic (or NULL), $3 "ignore subscriptions" (audience 'all').
   *
   * The COALESCE pair is the consent rule: the resident's own decision where
   * they made one, otherwise the default that category or topic ships with.
   */
  private audienceSql(select: string) {
    return `
      SELECT ${select}
        FROM property.portal_account pa
        JOIN property.notification_category c ON c.id = $1::uuid AND c.is_active
        LEFT JOIN property.notification_topic t ON t.id = $2::uuid AND t.is_active
       WHERE pa.customer_id IS NOT NULL
         AND ($3::boolean OR (
              COALESCE((SELECT p.enabled FROM property.notification_preference p
                         WHERE p.customer_id = pa.customer_id AND p.category_id = c.id AND p.topic_id IS NULL),
                       c.default_enabled)
              AND ($2::uuid IS NULL OR
                   COALESCE((SELECT p.enabled FROM property.notification_preference p
                              WHERE p.customer_id = pa.customer_id AND p.topic_id = t.id),
                            t.default_enabled))
         ))
         -- A category switched off stops everything in it, including a broadcast
         -- addressed to 'all'. "All residents" means all residents who are
         -- willing to hear from us, not everybody regardless.
         AND COALESCE((SELECT p.enabled FROM property.notification_preference p
                        WHERE p.customer_id = pa.customer_id AND p.category_id = c.id AND p.topic_id IS NULL),
                      c.default_enabled)`;
  }

  /**
   * Send a notification: work out who has consented, write one delivery row per
   * person, and stamp the message as sent. All in one transaction, so a send
   * either reaches its whole audience or nobody, and can never be half-sent.
   */
  async sendMessage(council: string, user: string | null, id: string) {
    const result = await this.tenant.withUser(council, user, async (c) => {
      // FOR UPDATE so two people pressing Send at the same moment cannot both
      // fan out the same notice and deliver it twice.
      const m = (await c.query(`SELECT * FROM property.notification_message WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!m) throw new NotFoundException('Notification not found');
      if (m.status === 'sent') throw new BadRequestException('This notification has already been sent.');
      if (m.status === 'cancelled') throw new BadRequestException('This notification was cancelled.');

      // The in-app copy goes to everyone who consented, in one statement, in the
      // same transaction as the "sent" stamp — it is the record, so a message can
      // never be marked sent with nobody's inbox updated.
      let delivered = 0;
      if (m.audience === 'customer') {
        // A message about somebody's own record still respects the switch: if
        // they have turned service updates off, they have said they do not want
        // to be told, and that applies to their own requests too.
        const r = await c.query(
          `INSERT INTO property.notification_delivery (message_id, customer_id, channel, status)
           SELECT $1, $2, 'inapp', 'delivered'
            WHERE COALESCE((SELECT p.enabled FROM property.notification_preference p
                             WHERE p.customer_id=$2 AND p.category_id=$3 AND p.topic_id IS NULL),
                           (SELECT default_enabled FROM property.notification_category WHERE id=$3))
              AND ($4::uuid IS NULL OR
                   COALESCE((SELECT p.enabled FROM property.notification_preference p
                              WHERE p.customer_id=$2 AND p.topic_id=$4),
                            (SELECT default_enabled FROM property.notification_topic WHERE id=$4)))
           ON CONFLICT (message_id, customer_id, channel) DO NOTHING
           RETURNING id`,
          [id, m.customer_id, m.category_id, m.topic_id]);
        delivered = r.rowCount || 0;
      } else {
        const r = await c.query(
          `INSERT INTO property.notification_delivery (message_id, customer_id, channel, status)
           ${this.audienceSql(`$4::uuid, pa.customer_id, 'inapp', 'delivered'`)}
           ON CONFLICT (message_id, customer_id, channel) DO NOTHING
           RETURNING id`,
          [m.category_id, m.topic_id, m.audience === 'all', id]);
        delivered = r.rowCount || 0;
      }

      await c.query(
        `UPDATE property.notification_message SET status='sent', sent_at=now(), sent_count=$2 WHERE id=$1`,
        [id, delivered]);
      return { id, status: 'sent', delivered };
    });

    // Email and SMS afterwards, outside that transaction. They are additional
    // ways of saying the same thing, so they must never be able to hold up — or
    // roll back — the delivery that is the record.
    const queued = await this.queueOtherChannels(council, id);
    return { ...result, ...queued };
  }

  /**
   * Work out who also wants this by email or text, write a queued delivery row
   * for each, and hand the sending to the job queue.
   *
   * Rows first, jobs second, both keyed on the delivery id: the row IS the
   * record that we intend to send, so a crash between the two leaves something
   * a later run can pick up rather than a silent gap.
   */
  private async queueOtherChannels(council: string, messageId: string, mustDeliver = false): Promise<{ emailQueued: number; smsQueued: number; pushQueued: number }> {
    try {
      const m = (await this.tenant.query<any>(council,
        // The message's OWN channels, uncoalesced. Folding the category default
        // in here would make the override look permanently set, and the "no
        // override, so consider every channel" branch below would never run —
        // which is exactly what happened, and it silently disabled email and SMS
        // for every notice that did not name its channels explicitly.
        `SELECT m.id, m.category_id AS "categoryId", m.channels
           FROM property.notification_message m
          WHERE m.id=$1`, [messageId]))[0];
      if (!m) return { emailQueued: 0, smsQueued: 0, pushQueued: 0 };
      // Every optional channel is CONSIDERED; whether it is used for a given
      // resident is then decided per person below. A category's
      // `default_channels` is the default for RESIDENTS, not a gate on the
      // fan-out — reading it as a gate meant somebody who explicitly asked to be
      // emailed about a category got nothing, because the category's own default
      // did not happen to list email. A message-level `channels` IS a gate: it
      // exists so one notice can be narrowed or widened (an emergency that
      // should text people even though the category normally only emails).
      let wanted = m.channels
        ? normaliseChannels(m.channels).filter((ch) => ch !== ALWAYS_ON)
        : OPTIONAL_CHANNELS.slice();
      // Push, on a council where push does not exist — switched off, not
      // migrated, or simply nobody has ever subscribed a device — is dropped
      // here rather than fanned out into a `skipped` row per recipient. See
      // PushService.channelInUse for why that distinction is worth a query.
      if (wanted.includes('push') && !(await this.push.channelInUse(council))) {
        wanted = wanted.filter((ch) => ch !== 'push');
      }
      if (!wanted.length) return { emailQueued: 0, smsQueued: 0, pushQueued: 0 };

      const counts: Record<string, number> = { email: 0, sms: 0, push: 0 };
      for (const channel of wanted) {
        // A channel with nowhere to go is recorded as SKIPPED, not silently
        // dropped. "We had no mobile number for them" is what staff need when
        // somebody says they were never told, and it is also the list a council
        // works through to collect the missing numbers.
        //
        // For push, "where it went" is deliberately a COUNT OF DEVICES and never
        // the endpoint. An endpoint is a bearer capability — anyone holding it
        // can put a notification on that resident's lock screen — and this column
        // is read straight back out by the staff recipients view. "2 devices" is
        // the whole of what staff need in order to answer "were they told?".
        const contact = channel === 'push'
          // `v_push_target`, not the subscription table. It is the ONE definition
          // of who a resident is actually reached on — a store-app registration
          // and the PWA on the same handset are one device, not two (migration
          // 0211) — and this count has to be the same number the send goes on to
          // use, or "2 devices" appears against a notice that went to one.
          ? `(SELECT CASE WHEN count(*) = 0 THEN NULL
                          WHEN count(*) = 1 THEN '1 device'
                          ELSE count(*)::text || ' devices' END
                FROM platform.v_push_target t
               WHERE t.customer_id = d.customer_id)`
          : CHANNEL_REQUIRES[channel] === 'mobile' ? 'cu.mobile' : 'cu.email::text';
        // "Receive email notifications" on the resident's My Account screen is a
        // master switch over every email copy. It was stored and never read, so a
        // resident who unticked it went on being emailed exactly as before — the
        // one control on that screen that did nothing at all. It gates only email:
        // it is the switch beside their email address, and reading it as a veto on
        // text messages too would silence a channel they never touched.
        /* An unconditional message (see ALWAYS_DELIVERED) reaches the EMAIL
           channel whatever the resident has switched off, and only the email
           channel: email is the address of record a debtor gave the council,
           while a text message and a lock-screen alert are conveniences they
           chose and a demand for money is not made more lawful by buzzing a
           phone. Text and push still go through every preference below. */
        const unconditionalEmail = mustDeliver && channel === 'email';
        const accountOptOut = channel === 'email' && !unconditionalEmail
          ? `AND NOT EXISTS (SELECT 1 FROM property.portal_account pa
                              WHERE pa.customer_id = d.customer_id AND pa.receive_email_notifications = false)`
          : '';
        const rows = await this.tenant.query<any>(council,
          `INSERT INTO property.notification_delivery (message_id, customer_id, channel, status, sent_to)
           SELECT d.message_id, d.customer_id, $2,
                  CASE WHEN COALESCE(ct.v, '') = '' THEN 'skipped' ELSE 'queued' END,
                  NULLIF(ct.v, '')
             FROM property.notification_delivery d
             JOIN property.customer cu ON cu.id = d.customer_id
             -- Computed once per resident rather than twice. It was written
             -- inline in both the CASE and the value, which for push is a
             -- correlated count over the subscription table and a broadcast is
             -- thousands of recipients.
             LEFT JOIN LATERAL (SELECT ${contact} AS v) ct ON true
            WHERE d.message_id = $1 AND d.channel = 'inapp'
              ${accountOptOut}
              -- The resident's choice for this category, then their account-wide
              -- choice, then what the category ships with.
              -- Parenthesised as ONE term. Written as "AND true OR COALESCE(...)"
              -- it would parse as "(everything above AND true) OR COALESCE(...)",
              -- because AND binds tighter than OR, and an unconditional email to
              -- one debtor would have queued a copy to every resident in the
              -- database who had the channel switched on.
              AND (${unconditionalEmail ? 'true' : 'false'} OR COALESCE(
                    (SELECT p.enabled FROM property.notification_channel_preference p
                      WHERE p.customer_id = d.customer_id AND p.category_id = $3 AND p.channel = $2),
                    (SELECT p.enabled FROM property.notification_channel_preference p
                      WHERE p.customer_id = d.customer_id AND p.category_id IS NULL AND p.channel = $2),
                    -- EXISTS, not "= ANY(subquery)": PostgreSQL reads ANY over
                    -- a subquery as the SET form and expects a set of values, so
                    -- comparing against a subquery that returns an ARRAY is a
                    -- type error — one that this method's own catch swallowed,
                    -- leaving email and SMS silently never sending.
                    EXISTS (SELECT 1 FROM property.notification_category nc
                             WHERE nc.id = $3 AND $2 = ANY(nc.default_channels))))
           ON CONFLICT (message_id, customer_id, channel) DO NOTHING
           RETURNING id, status`,
          [messageId, channel, m.categoryId]);
        const sendable = rows.filter((r: any) => r.status === 'queued');
        counts[channel] = sendable.length;
        /* ONE STATEMENT, NOT ONE PER RECIPIENT.
           This awaited an enqueue per delivery, measured at about 0.8 ms each and
           perfectly linear, inside the HTTP request that raised the notice. A
           council-wide notice to forty thousand residents was thirty seconds for
           the email copies alone and about ninety with text and push - and the
           request times out at thirty. The staff member was shown a failure, the
           loop carried on invisibly, and the message was already marked sent, so
           pressing the button again was the obvious thing to do and the only
           thing that could not help.
           The dedupe key is unchanged, so a retry still cannot double-send. */
        if (sendable.length) {
          await this.jobs.enqueueMany(council, 'notify.send',
            sendable.map((r: any) => ({ payload: { deliveryId: r.id }, dedupeKey: `notify:${r.id}` })),
            { maxAttempts: Number(process.env.NOTIFY_MAX_ATTEMPTS ?? 4) });
        }
      }
      return { emailQueued: counts.email, smsQueued: counts.sms, pushQueued: counts.push };
    } catch (e: any) {
      // The in-app copy is already delivered and the message is marked sent.
      // Failing the whole send because the email fan-out stumbled would undo the
      // part that worked.
      // error, not warn: the in-app copy went out so the send "succeeded", and a
      // quiet warning is how this stayed invisible the first time. Nobody
      // receiving their email is a real failure even when the broadcast is fine.
      this.log.error(`Could not queue the email/SMS/push copies of notification ${messageId}: ${e?.message || e}`);
      return { emailQueued: 0, smsQueued: 0, pushQueued: 0 };
    }
  }

  /**
   * Send one queued delivery. Run by the job worker, one row at a time.
   *
   * Every outcome is written back to the row — sent, or failed with the reason —
   * because "did they get the text?" is a question a council gets asked, and
   * "we think so" is not an answer.
   */
  private async deliverOne(council: string, payload: any) {
    const deliveryId = payload?.deliveryId;
    if (!deliveryId) return { skipped: true };
    const d = (await this.tenant.query<any>(council,
      `SELECT d.id, d.channel, d.status, d.sent_to AS "sentTo", d.customer_id AS "customerId",
              m.id AS "messageId", m.title, m.body, m.audience,
              m.link_screen AS "linkScreen", m.link_params AS "linkParams",
              m.event_key AS "eventKey", m.merge, m.attachments,
              -- THE MARKING THIS SEND CARRIES ONTO THE RESIDENT'S TIMELINE.
              -- Read here, on a row this method already loads, because both
              -- channels that write a property.communication entry write it from
              -- inside this method and the words they write are THIS message's
              -- body. Migration 0278 captured the marking on the message at the
              -- moment the notice was raised; this carries that captured value
              -- onto the timeline entry rather than asking the events table a
              -- second time - a sent notice is a record of what the council said,
              -- and the two copies of it must not be able to disagree because a
              -- table was edited between them. Costs nothing: one more column on
              -- a join this query already performs. See migration 0280.
              m.body_permission AS "bodyPermission",
              c.name AS category
         FROM property.notification_delivery d
         JOIN property.notification_message m ON m.id = d.message_id
         JOIN property.notification_category c ON c.id = m.category_id
        WHERE d.id=$1`, [deliveryId]))[0];
    if (!d) return { skipped: true };
    /**
     * Another attempt already got there. Not an error — the dedupe key makes it
     * rare, but a retry after a lost response is exactly what the job queue is
     * for, and sending twice is worse than doing nothing.
     *
     * Only DELIVERED and SKIPPED are terminal, and the distinction matters more
     * than it looks. This used to read `!== 'queued'`, which quietly disabled
     * the retry machinery for every channel: a failed attempt writes 'failed' to
     * the row before it rethrows, so the next attempt found a non-queued row,
     * returned "already handled", and completed the job successfully without
     * sending anything. Every configured retry ran and none of them did any
     * work — a transient SMTP or push-service outage permanently lost the
     * message, and the job queue reported success. Found by making the mock push
     * service answer 500 once and watching the recovery never happen.
     *
     * 'skipped' is terminal because it means there was nowhere to send: no
     * mobile number, no email address, no device. Retrying cannot conjure one.
     *
     * Which statuses those are is now stated once, in
     * TERMINAL_DELIVERY_STATUSES at the top of this file, next to the reason
     * each one is or is not in the set. It was three `||` comparisons, and
     * 'simulated' was never added to them when migration 0252 introduced it, so
     * a reclaimed notify.send job read a simulated SMS as unfinished and fell
     * straight back through into `sendSms`, giving the resident a second
     * identical entry on their communications timeline for one broadcast.
     */
    if (TERMINAL_DELIVERY_STATUSES.has(d.status)) {
      return { alreadyHandled: true, status: d.status };
    }

    /*
     * ---- NOTHING LEAVES A TEST ENVIRONMENT ---------------------------------
     *
     * This is the exact line where the disaster would happen. `d.sentTo` is a
     * real resident's real email address or real mobile number, restored from a
     * production backup an hour ago, and the row above it is one of four
     * thousand the fan-out just queued because somebody wanted to see what an
     * overdue-rates reminder looked like.
     *
     * The channel senders below each carry their own gate — email in
     * EmailService.send, push in PushService.sendToCustomer, SMS in sendSms —
     * because a guard that only lives in the caller protects only that caller.
     * This one is here as well, and it earns its place by producing a DIFFERENT
     * and better outcome: it writes the delivery row as `withheld` rather than
     * letting it come back as a generic failure, so the recipients screen can
     * say "withheld — the Test environment does not send text messages" against
     * every one of the four thousand rows, by name, and staff can see exactly
     * who WOULD have been contacted.
     *
     * 'withheld' is terminal (see the note in migration 0237): retrying cannot
     * change the answer, and four retries per resident would turn one blocked
     * broadcast into sixteen thousand dead-lettered jobs.
     */
    const gate = await outboundGateFor(council, d.channel, d.sentTo);
    if (!gate.allowed) {
      await recordWithheld(council, gate, { target: d.sentTo, summary: d.title });
      await this.tenant.query(council,
        `UPDATE property.notification_delivery SET status='withheld', error=$2 WHERE id=$1`,
        [deliveryId, gate.reason.slice(0, 500)]);
      return { withheld: true, channel: d.channel, environment: gate.environment, reason: gate.reason };
    }

    const councilName = await this.councilName(council);
    /*
     * Set by a channel that got as far as it can get and still reached nobody.
     *
     * Today that is SMS and only SMS: `sendSms` is a simulator in every install
     * of this product, so a text is written to the resident's communications
     * timeline and nothing leaves the machine. The row used to be marked
     * 'delivered' regardless, and the recipients screen counted it under a green
     * "Delivered" heading, which answered the one question staff ask of that
     * screen — did the texts go out? — with a tick and a falsehood.
     *
     * It is a local variable rather than a return value from each sender because
     * exactly one line writes the final status, and a second UPDATE inside the
     * SMS branch is how the two answers drift apart.
     */
    let simulated = false;
    try {
      if (d.channel === 'email') {
        /*
         * ---- THE COUNCIL'S OWN WORDING, IF IT HAS WRITTEN ANY ---------------
         *
         * This is the ONE place a template replaces what the code says, for
         * every one of the twenty-five events that raise a notice. Rendering
         * here rather than at compose time is deliberate: a delivery is queued
         * and sent later, so this is the moment the email actually exists, and
         * it means SMS and push go on using the short title and body while the
         * email carries the long form.
         *
         * `null` means the council has written nothing for this event, and the
         * line below it is then exactly what this product has always sent. A
         * template is a fallback, never a requirement.
         */
        const tpl = d.eventKey
          ? await this.templates.render(council, d.eventKey, d.merge || {}).catch(() => null)
          : null;
        // An attachment that belongs to the notice rather than to its wording -
        // today only the calendar invite on a confirmed appointment. It rides
        // the email whether or not the council has written a template, because
        // it is not wording: a council rewriting the sentence must not silently
        // drop the invite out of the message.
        const atts = Array.isArray(d.attachments) && d.attachments.length
          ? d.attachments.filter((a: any) => a?.filename
            && (typeof a.content === 'string' || typeof a.contentBase64 === 'string'))
          : undefined;
        const res: any = await this.email.send(council, {
          to: d.sentTo,
          subject: tpl ? tpl.subject : d.title,
          html: tpl ? tpl.html : await this.emailHtml(council, d.title, d.body, d.category, councilName),
          text: tpl ? tpl.text : `${d.title}\n\n${d.body || ''}\n\n— ${councilName}`.trim(),
          ...(atts && atts.length ? { attachments: atts } : {}),
        }, {
          logComms: true, commsKind: 'email',
          /* THE DELIVERY THIS EMAIL COPY IS.
             The SMS branch below has passed the delivery id since 0255 and this
             branch never did, so the resident's timeline entry for an EMAIL had no
             link to the row that says whether it arrived — and email is the
             channel a resident actually asks about. Two screens, two answers, and
             nothing to line them up with.
             It also closes the same window `sendSms` closes: a notify.send job
             reclaimed after the timeline INSERT and before the status UPDATE runs
             again, and `uq_communication_notification_delivery` is what stops the
             resident's file growing a second identical entry for one email. */
          notificationDeliveryId: deliveryId,
          notificationCustomerId: d.customerId,
        });
        if (res && res.sent === false) throw new Error(res.reason || 'Email is not set up.');
      } else if (d.channel === 'sms') {
        // The delivery id goes down with it: it is what makes the timeline entry
        // written below idempotent, so the one window the terminal-status check
        // above cannot close (killed after the INSERT, before the status UPDATE)
        // still leaves the resident with one text rather than two.
        /* The marking goes down with it too. What `sendSms` writes onto the
           resident's timeline is the TEXT OF THE MESSAGE — in this build that is
           the whole of the send — so the timeline entry is as disclosing as the
           notice it came from and has to carry the same marking. See
           communications/body-marking.ts and migration 0280. */
        const sms = await this.sendSms(council, d.customerId, d.sentTo, smsBody(d.title, d.body, councilName),
                                       deliveryId, d.bodyPermission || null);
        simulated = sms.simulated;
      } else if (d.channel === 'push') {
        /**
         * Push is the one channel where WHAT IS SENT is not the notice.
         *
         * `lockScreenPayload` decides what may render on a locked screen, and it
         * is called here — inside the send — rather than at compose time, so
         * there is exactly one place where a resident's own correspondence can
         * be turned into something a stranger holding their phone could read.
         * See its comment in push.service.ts for the rule and the reasoning.
         */
        const r = await this.push.sendToCustomer(council, d.customerId, lockScreenPayload({
          councilName,
          categoryName: d.category,
          title: d.title,
          audience: d.audience,
          messageId: d.messageId,
          linkScreen: d.linkScreen,
          linkParams: d.linkParams,
        }));
        if (r.delivered === 0) {
          // Retryable: throw, so the job backs off and tries again. A push
          // service having a bad ten minutes must not lose the notice.
          if (r.retryable) throw new Error(r.error || 'The push service could not be reached');
          // Every device was gone (404/410 — deleted as we found them), or the
          // subscriptions were unusable. Nothing was delivered and nothing is
          // retryable, so this is SKIPPED, in the same sense as a resident with
          // no mobile number: we had no way to reach them. Marking it 'failed'
          // would put a red mark against a notice with nowhere to go, and the
          // in-app copy is sitting in their inbox regardless.
          await this.tenant.query(council,
            `UPDATE property.notification_delivery
                SET status='skipped', error=$2 WHERE id=$1`,
            [deliveryId, r.removed ? 'The device was no longer registered for alerts' : 'No device registered for alerts']);
          return { skipped: true, channel: 'push' };
        }
      }
      // `sent_at` is still stamped on a simulated row. It is when the send RAN,
      // which is what a staff member is looking for when they ask what happened
      // at 4pm on Tuesday; the status column is what says whether it arrived.
      await this.tenant.query(council,
        `UPDATE property.notification_delivery SET status=$2, sent_at=now(), error=$3 WHERE id=$1`,
        [deliveryId, simulated ? 'simulated' : 'delivered',
         simulated ? 'iConciergeCRM has no SMS gateway, so this text was written to the resident’s communications timeline and not sent to their phone.' : null]);
      return simulated
        ? { simulated: true, channel: d.channel }
        : { delivered: true, channel: d.channel };
    } catch (e: any) {
      // Written to the row AND rethrown: the row is what staff read, the throw is
      // what makes the job queue retry and eventually dead-letter.
      await this.tenant.query(council,
        `UPDATE property.notification_delivery SET status='failed', error=$2 WHERE id=$1`,
        [deliveryId, String(e?.message || e).slice(0, 500)]);
      throw e;
    }
  }

  /**
   * Send one SMS.
   *
   * Simulator by default: nothing leaves the building, and the message is
   * written to the customer's communications timeline so the whole flow is
   * visible and testable without a paid gateway. Flipping
   * `messaging_settings.gateway_mode` to 'live' is where a real provider goes;
   * it fails loudly rather than pretending, because a council that believes it is
   * texting people when it is not is worse off than one that knows it is in
   * simulator mode.
   *
   * The return value carries `simulated` for exactly that reason, and the caller
   * writes it into the delivery row. Being honest inside this method while the
   * row above it says 'delivered' is not being honest: the officer never reads
   * this method, they read the recipients screen.
   */
  private async sendSms(council: string, customerId: string, to: string, text: string,
                        deliveryId: string | null = null,
                        /** The marking the notice this text came from carries, or
                         *  null for ordinary council business. Passed in rather
                         *  than looked up: the caller already has the message row,
                         *  and the value it holds was CAPTURED when the notice was
                         *  raised (migration 0278), so carrying it is copying a
                         *  captured fact rather than asking the events table a
                         *  second question at a second moment. */
                        bodyPermission: string | null = null): Promise<{ simulated: boolean }> {
    /*
     * The gate is here as well as in `deliverOne`, and it is not redundant.
     *
     * Today this method is a simulator: it writes the text to the customer's
     * communications timeline and nothing leaves the machine, so a council
     * cannot text anybody by accident whatever environment it is in. That is
     * true RIGHT NOW and it is exactly the kind of true that stops being true
     * quietly — the moment somebody wires a real gateway into the `live` branch
     * below, this method starts costing money and reaching phones, and whoever
     * writes that code will be thinking about the gateway's API, not about test
     * environments. The check that has to be already here is this one.
     */
    const gate = await outboundGateFor(council, 'sms', to);
    if (!gate.allowed) {
      await recordWithheld(council, gate, { target: to, summary: text.slice(0, 120) });
      throw new Error(gate.reason);
    }
    /* BR-E03 (migration 0352): the council's provider sends it when texts are
       live; otherwise it is simulated exactly as before. Either way the text is
       written to the timeline once, below, and the delivery says which. An
       already-recorded delivery is not sent twice: the timeline row is the
       record of the send, so it is checked first. */
    if (deliveryId) {
      const done = (await this.tenant.query<any>(council, `SELECT 1 FROM property.communication WHERE notification_delivery_id=$1`, [deliveryId]))[0];
      if (done) return { simulated: !(await this.sms.settings(council)).live };
    }
    const sent = await this.sms.send(council, to, text);
    const settings = { sender: sent.from };
    /*
     * ---- WRITTEN ONCE PER DELIVERY, NOT ONCE PER ATTEMPT -------------------
     *
     * This INSERT is the only thing this method does, so it IS the send, and it
     * used to be a bare INSERT with nothing to stop it running twice. The job
     * queue's contract is at-least-once: a worker killed between this line and
     * the status UPDATE in `deliverOne` has its notify.send job reclaimed by
     * `reapStale` and run again. On an overdue-rates broadcast to four thousand
     * residents that is four thousand people opening Customer 360 and finding
     * they were texted twice about a debt, and it repeats up to max_attempts.
     *
     * `notification_delivery_id` is the natural key for that: one timeline entry
     * per delivery row, enforced by `uq_communication_notification_delivery`
     * (migration 0255), so a second attempt writes nothing and says so by
     * conflicting rather than by anybody remembering to check. A council that
     * genuinely sends the same words twice makes two delivery rows, and gets two
     * entries, which is correct.
     *
     * ON CONFLICT DO NOTHING and not an error: the resident already has the
     * entry, which is precisely the outcome this method exists to produce, and
     * failing the job here would dead-letter work that is complete.
     */
    await this.tenant.query(council,
      `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, notification_delivery_id, body_permission)
       VALUES ('customer',$1,'sms','outbound',$2,$3,$4,$5)
       ON CONFLICT (notification_delivery_id) WHERE notification_delivery_id IS NOT NULL DO NOTHING`,
      [customerId, `SMS to ${to} (from ${settings.sender})${sent.simulated ? '' : ', sent'}`, text, deliveryId, bodyPermission]);
    return { simulated: sent.simulated };
  }

  private async councilName(council: string): Promise<string> {
    const r = await this.tenant.query<any>(council, `SELECT name FROM platform.council WHERE code=$1`, [council]);
    return r[0]?.name || 'Your council';
  }

  /**
   * A plain, readable email — now THE email, for every sender in the product.
   *
   * This was the closest thing the API had to a house style, and it was one of
   * five: waste, venue, appointments and the knowledge base each hand-rolled
   * their own, with their own greys and, in the KB's case, the abandoned legacy
   * purple. They now all render through `brandedEmail`, so a resident who books
   * a venue and reports a pothole gets two emails from the same council.
   *
   * Still deliberately no images, no tracking pixel and no external stylesheet:
   * a council notice should render in any client, including the ones that block
   * everything. What is new is that the band is the COUNCIL's colour rather than
   * the supplier's teal, resolved per council at send time — a mail client
   * cannot resolve a CSS variable, so the hex has to be real by the time it
   * leaves here.
   */
  private async emailHtml(council: string, title: string, body: string | null, category: string, councilName: string) {
    return this.letterhead.render(council, {
      title,
      eyebrow: category,
      bodyHtml: escHtml(body || '').replace(/\n/g, '<br>'),
      footer: `Sent by ${councilName}. You can change which notifications you receive, and how, under `
        + `Notification Settings in the council app.`,
    });
  }

  /* =========================================================================
   * WHO DID WE TELL? — and why this one got real paging rather than an honest cap.
   *
   * THE DEFECT. This returned the first 1,000 deliveries of one message and the
   * drawer above it did all the rest in the browser: it split them by channel and
   * printed, per channel, how many were delivered, queued, failed and skipped.
   * Those four numbers were `rows.filter(...).length` over the capped page.
   *
   * A council-wide notice goes to every subscribed resident. On the scale database
   * that is 45,000 customers and 400,000 delivery rows; one ordinary "roadworks on
   * Thursday" notice is tens of thousands of deliveries on its own. So the screen a
   * council opens the moment a notice turns out to have been WRONG - the screen
   * that answers "how many people did we text this to?" - reported the composition
   * of the first thousand rows as the composition of the send. Eight hundred
   * delivered and three failed, out of forty-five thousand.
   *
   * And the sentence under the table read "Showing the first 500 deliveries" while
   * the endpoint returned 1,000, so between those two numbers the screen was
   * wrong about its own cap as well.
   *
   * WHY PAGING AND NOT A NOTICE. The three tests in the brief all hold here and
   * hold harder than anywhere else in this pass. The table grows without bound
   * (one row per resident per channel, on every notice for ever). An officer needs
   * to reach a PARTICULAR resident - "did Mrs Kelly at 14 Bindera Road get the
   * boil-water notice?" is the question, and no amount of honesty about a cap
   * answers it. And the drawer is a plain table with its own controls rather than a
   * DataGrid, so there is no column-filter row to contradict and nothing to migrate
   * halfway.
   *
   * So: a keyset-free OFFSET page (this list is historical and does not change
   * underneath the reader the way the EDRMS queue does, which is why that one is
   * keyset and this one is not), a server-side search over the resident's name,
   * customer number and the address it was sent to, and channel and status filters
   * - all four of them predicates on the SAME `deliveriesWhere` the tallies use, so
   * the figures above the table always describe the rows in it.
   *
   * PRIVACY. Scoped to one message id, exactly as tightly as the list was, and the
   * tally endpoint carries the same predicate rather than a second copy of it. It
   * discloses nothing a caller could not already read: the staff notifications
   * permission gates both, and neither reaches outside the one message. The
   * resident's own app never calls either.
   *
   * WHAT THE PAGING COSTS, AND WHY THE SEARCH IS NOT INDEXED AWAY. Measured on the
   * 90,000-delivery council-wide send in the scale database: 62 ms for the first
   * page, 126 ms for a page forty thousand rows in, 80 ms to search for a name, and
   * 20 ms for the tally beside them. The deep page and the name search are both
   * sequential scans - the sort has to pass through the join to get the resident's
   * name, and the search's OR reaches across that join, which is the same shape
   * migrations 0265 and 0273 each answered by denormalising the searched values
   * onto the row and indexing them with gin_trgm_ops.
   *
   * That remedy is deliberately NOT used here, and for a privacy reason rather than
   * a performance one. It would write every resident's NAME onto every one of the
   * 400,000 delivery rows: a second copy of the council's name list, on a table
   * nothing else needs it on, to make a drawer that is opened occasionally faster.
   * Enlarging where personal data lives is not a trade this product makes for eighty
   * milliseconds on a screen somebody opens deliberately. If these figures ever do
   * become a problem, the answer is to narrow first - the channel and status filters
   * are index-only by migration 0272 - rather than to spread the names.
   * ======================================================================= */

  /** One predicate for the page and for the tallies beside it. A count with its
   *  own copy of the filters is a second bug waiting: the figures would then mean
   *  something different from the rows. */
  private deliveriesWhere(messageId: string, opts: { channel?: string; status?: string; q?: string }) {
    const params: any[] = [messageId];
    const where: string[] = ['d.message_id = $1'];
    /* THE CUSTOMER JOIN IS THE ONLY THING THAT REACHES OUTSIDE notification_delivery,
       and only the free-text search needs it. The tally asked for it
       unconditionally, and on the 90,000-delivery council-wide send in the scale
       database that turned an index scan into a parallel sequential scan of the
       whole 490,000-row table hash-joined against 45,000 customers: 60 ms of work
       for a GROUP BY that needs neither the names nor the heap. Measured after:
       21 ms. Reported so the page read can leave it out too. */
    const needsCustomer = !!String(opts.q ?? '').trim();
    const ch = String(opts.channel ?? '').trim();
    const st = String(opts.status ?? '').trim();
    const q = String(opts.q ?? '').trim();
    if (ch) { params.push(ch); where.push(`d.channel = $${params.length}`); }
    if (st) { params.push(st); where.push(`d.status = $${params.length}`); }
    /* ONE parameter searching three things, and the screen's one search box says
       so in its placeholder. Three boxes would each look like they narrowed their
       own column and in fact all widen the same search. */
    if (q) {
      params.push(`%${q}%`);
      where.push(`(cu.full_name ILIKE $${params.length} OR cu.customer_number ILIKE $${params.length} OR d.sent_to ILIKE $${params.length})`);
    }
    return { wsql: where.join(' AND '), params, needsCustomer };
  }

  /** Who received a notice, and whether they have read it. The question every
   *  council asks the moment a notice turns out to have been wrong.
   *
   *  One page of it. `total` and the per-channel figures come from
   *  `recipientsTally` below, on its own call, so paging through a 45,000-delivery
   *  send does not re-count it on every click. */
  async recipients(council: string, id: string, opts: { channel?: string; status?: string; q?: string; limit?: number; offset?: number } = {}) {
    const limit = Math.min(Math.max(Number(opts.limit) || DELIVERY_PAGE, 1), DELIVERY_PAGE_MAX);
    const offset = Math.max(Number(opts.offset) || 0, 0);
    const { wsql, params } = this.deliveriesWhere(id, opts);
    const rows = await this.tenant.query<any>(council,
      `SELECT d.id, d.read_at AS "readAt", d.created_at AS "receivedAt",
              -- Shown, not hidden. Somebody who cleared it from their app was
              -- still told, and staff answering "who did we tell?" need that.
              (d.dismissed_at IS NOT NULL) AS "dismissed",
              d.channel, d.status, d.sent_at AS "sentAt", d.sent_to AS "sentTo", d.error,
              cu.id AS "customerId", cu.full_name AS "customer", cu.customer_number AS "customerNumber"
         FROM property.notification_delivery d
         JOIN property.customer cu ON cu.id = d.customer_id
        WHERE ${wsql}
        -- Problems first: anything that failed or had nowhere to go is the part
        -- of this list somebody has to act on. 'skipped' rows are the residents
        -- the council has no mobile number or email address for — a work list,
        -- not an incident. d.id is the tie-break and it is what makes the
        -- paging safe: without a total order, two rows with the same name and
        -- channel can swap places between pages, which shows one twice and hides
        -- the other, and an off-by-one in a paged list is invisible until
        -- somebody notices a missing resident.
        ORDER BY (d.status IN ('failed','skipped')) DESC, (d.read_at IS NULL) DESC, cu.full_name, d.channel, d.id
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]);
    return { rows, limit, offset };
  }

  /**
   * How many deliveries the filters really match, and what happened to all of
   * them — per channel, counted in the database.
   *
   * These four numbers per channel are what a council reads off the screen and
   * quotes: how many residents were emailed, how many texts failed, how many
   * people the council had no mobile number for. Every one of them used to be
   * counted over the page. Taken over the whole send they are the answer to the
   * question; taken over the first thousand rows of a forty-five-thousand-delivery
   * notice they are a different and much more comfortable number.
   *
   * One GROUP BY over the same predicate, so it is one scan of
   * idx_notification_delivery_message rather than one query per channel.
   */
  async recipientsTally(council: string, id: string, opts: { channel?: string; status?: string; q?: string } = {}) {
    const { wsql, params, needsCustomer } = this.deliveriesWhere(id, opts);
    const rows = await this.tenant.query<any>(council,
      `SELECT d.channel, d.status,
              count(*)::int AS n,
              count(*) FILTER (WHERE d.read_at IS NOT NULL)::int AS read
         FROM property.notification_delivery d
         ${needsCustomer ? 'JOIN property.customer cu ON cu.id = d.customer_id' : ''}
        WHERE ${wsql}
        GROUP BY d.channel, d.status`, params);
    let total = 0;
    const byChannel: Record<string, { total: number; read: number; byStatus: Record<string, number> }> = {};
    for (const r of rows) {
      /* Rows written before delivery was recorded per channel carry neither
         field. They are in-app copies that were delivered, which is what the
         screen reads them as — so the tally reads them the same way rather than
         dropping them out of a total whose whole job is completeness. */
      const ch = r.channel || 'inapp';
      const st = r.status || 'delivered';
      const n = Number(r.n || 0);
      total += n;
      const c = byChannel[ch] || (byChannel[ch] = { total: 0, read: 0, byStatus: {} });
      c.total += n;
      c.read += Number(r.read || 0);
      c.byStatus[st] = (c.byStatus[st] || 0) + n;
    }
    return { total, cap: DELIVERY_PAGE_MAX, byChannel };
  }

  /** How many residents are subscribed to each category and topic — the staff
   *  view of consent, and the number that says whether a topic is worth having. */
  async subscriberCounts(council: string) {
    const cats = await this.categories(council, { activeOnly: true });
    const accounts = Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.portal_account WHERE customer_id IS NOT NULL`))[0]?.n || 0);
    for (const c of cats as any[]) {
      const r = await this.tenant.query<any>(council, this.audienceSql('count(*)::int AS n'), [c.id, null, false]);
      c.subscribers = Number(r[0]?.n || 0);
      for (const t of c.topics || []) {
        const rt = await this.tenant.query<any>(council, this.audienceSql('count(*)::int AS n'), [c.id, t.id, false]);
        t.subscribers = Number(rt[0]?.n || 0);
      }
    }
    return { accounts, categories: cats };
  }

  // =========================================================================
  //  System notifications — "something happened to your record"
  // =========================================================================
  /**
   * Raise and immediately deliver a notification to ONE resident about their own
   * record. Called from the modules when something changes.
   *
   * **It never throws.** A notification is a courtesy on top of the thing that
   * actually happened; failing a status change because the courtesy could not be
   * written would be the tail wagging the dog. Failures are logged and swallowed.
   */
  async notifyCustomer(council: string, opts: {
    customerId?: string | null;
    categoryCode?: string;
    topicCode?: string;
    title: string;
    body?: string | null;
    linkScreen?: string | null;
    linkParams?: Record<string, any>;
    moduleCode?: string | null;
    sourceRecordId?: string | null;
    /** The catalogue key for this event, e.g. 'service_request.finalised'. When
     *  a council has written wording for it, that wording is what the EMAIL
     *  carries; the in-app notice, the text and the lock screen go on using the
     *  title and body below. */
    eventKey?: string | null;
    /** The values the wording merges in, captured NOW. Captured rather than
     *  looked up again at send time because a status that has since changed
     *  again must not rewrite the email that told somebody about the earlier
     *  one. */
    merge?: Record<string, any> | null;
    /** Small attachments carried by the EMAIL channel only - see the column
     *  comment in migration 0259. Not a general attachment pipeline.
     *  `content` is for text (a calendar invite); `contentBase64` is for BYTES (a
     *  PDF statement of account). The column is jsonb, so bytes cannot travel in
     *  `content`: a Buffer put in there comes back as an object and the transport
     *  sends the characters of its JSON. EmailService.send decodes the base64 on
     *  the way out, once, for every sender. */
    attachments?: Array<{ filename: string; content?: string; contentBase64?: string; contentType?: string }> | null;
  }): Promise<{ sent: boolean }> {
    if (!opts?.customerId || !opts?.title) return { sent: false };
    /* THE ONE EXEMPTION FROM CONSENT, AND WHY IT IS HERE RATHER THAN IN THE
       MODULE THAT WANTS IT.
       =======================================================================
       A demand for money somebody owes the council is not a subscription. They
       did not opt in to it, so there is nothing for them to opt out of, and a
       council that cannot tell a debtor their account is overdue because the
       debtor switched off "Service updates" in an app has lost the thing the
       module is for.
       That was ALREADY true of these three: they went out through the mail
       service directly, so no preference of any kind was consulted, nothing was
       written to the resident's app, and nothing linked the email to the
       customer. The fix is not to make them switchable - it is to bring them
       INSIDE this method so the resident gets the in-app record, the council
       gets the communication on the customer's file and the wording comes from
       the council's own template, while the delivery itself stays unconditional.
       It is enumerated rather than a boolean a caller passes, so a module cannot
       exempt itself: the key has to be added to this list, in this file, next to
       the reason. `messagingtest.js` asserts the list, so a fourth key arriving
       quietly fails the build. Everything not on it goes through consent, and
       "the officer is on the phone to them" is not a reason to be on it. */
    const mustDeliver = !!opts.eventKey && ALWAYS_DELIVERED.has(opts.eventKey);
    try {
      return await this.tenant.withUser(council, null, async (c) => {
        const cat = (await c.query(
          `SELECT id FROM property.notification_category WHERE code=$1 AND is_active`,
          [opts.categoryCode || 'service_updates'])).rows[0];
        if (!cat) return { sent: false };
        const topic = opts.topicCode
          ? (await c.query(`SELECT id FROM property.notification_topic WHERE category_id=$1 AND code=$2 AND is_active`,
              [cat.id, opts.topicCode])).rows[0]
          : null;

        // Consent first: if they have switched this off there is nothing to
        // write, and writing it anyway "so it is on file" is how an inbox fills
        // with things somebody asked not to receive.
        const allowed = (await c.query(
          `SELECT COALESCE((SELECT p.enabled FROM property.notification_preference p
                             WHERE p.customer_id=$1 AND p.category_id=$2 AND p.topic_id IS NULL),
                           (SELECT default_enabled FROM property.notification_category WHERE id=$2))
              AND ($3::uuid IS NULL OR
                   COALESCE((SELECT p.enabled FROM property.notification_preference p
                              WHERE p.customer_id=$1 AND p.topic_id=$3),
                            (SELECT default_enabled FROM property.notification_topic WHERE id=$3))) AS ok`,
          [opts.customerId, cat.id, topic?.id || null])).rows[0];
        if (!allowed?.ok && !mustDeliver) return { sent: false };

        /* `customerName` is offered on every event, so the renderer has to be able
           to resolve it on every event. Captured here, with the rest of the merge
           values, rather than looked up at send time: a resident who changes
           their name next year must not have the email that was sent to them
           this year re-addressed. A value the caller supplied wins, because a
           caller closer to the record knows better than a name column. */
        const who = (await c.query(`SELECT full_name FROM property.customer WHERE id=$1`, [opts.customerId])).rows[0];
        const merge = { customerName: who?.full_name || 'there', ...(opts.merge || {}) };

        const ref = (await c.query(`SELECT meta.next_ref('seq_notification','NOT-',5) AS v`)).rows[0].v;
        /* IS THE BODY OF THIS NOTICE MORE THAN THE NOTICE?
         *
         * Decided from the event, once, HERE, and written onto the row — not
         * looked up when somebody opens the register. A sent notice is the record
         * of what the council said; a table of events edited next year must not
         * retrospectively re-mark or unmark what has already gone out, which is
         * the same rule `merge` above is captured under. See
         * notifications/message-sensitivity.ts for the three options and why this
         * is the one, and for what it gives up. */
        const bodyMarking = bodyMarkingForEvent(opts.eventKey);
        const ins = await c.query(
          `INSERT INTO property.notification_message
             (message_number, category_id, topic_id, title, body, audience, customer_id,
              link_screen, link_params, module_code, source_record_id, source, status, sent_at, sent_count,
              event_key, merge, attachments, body_permission)
           VALUES ($1,$2,$3,$4,$5,'customer',$6,$7,$8::jsonb,$9,$10,'system','sent',now(),1,$11,$12::jsonb,$13::jsonb,$14) RETURNING id`,
          [ref, cat.id, topic?.id || null, opts.title, opts.body || null, opts.customerId,
           opts.linkScreen || null, JSON.stringify(opts.linkParams || {}),
           opts.moduleCode || null, opts.sourceRecordId || null,
           opts.eventKey || null, JSON.stringify(merge),
           JSON.stringify((opts.attachments || []).slice(0, 3)), bodyMarking]);
        await c.query(
          `INSERT INTO property.notification_delivery (message_id, customer_id, channel, status)
           VALUES ($1,$2,'inapp','delivered')
           ON CONFLICT (message_id, customer_id, channel) DO NOTHING`, [ins.rows[0].id, opts.customerId]);
        return { sent: true, messageId: ins.rows[0].id as string };
      }).then(async (r: any) => {
        // A service update reaches email and SMS by exactly the same rules as a
        // staff broadcast — one code path, so a resident's channel choices mean
        // the same thing wherever the message came from.
        if (r?.messageId) await this.queueOtherChannels(council, r.messageId, mustDeliver);
        return { sent: r.sent };
      });
    } catch (e: any) {
      this.log.warn(`Could not raise a notification for ${opts.moduleCode || 'a record'}: ${e?.message || e}`);
      return { sent: false };
    }
  }
}

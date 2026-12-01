import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { LetterheadService, LOGO_CID } from '../brand/letterhead.service';
import { TenantService } from '../database/tenant.service';
import { CommunicationsService } from '../communications/communications.service';
import { SentMessageService } from '../communications/sent-message.service';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { TtlCache } from '../common/ttl-cache';
import { fetchWithTimeout } from '../common/http-client';
import { SECRET, secrets } from '../identity/secret-store';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const nodemailer = require('nodemailer');

/**
 * Every outbound leg gets a ceiling. Before this, a hung SMTP server or a
 * Microsoft endpoint that stopped answering would hold the HTTP request — and
 * the database connection behind it — until the operating system gave up on the
 * TCP socket, which can be minutes. A handful of those exhausts the pool and the
 * whole API stops responding for reasons that look nothing like email.
 */
const SMTP_TIMEOUT_MS = Number(process.env.EMAIL_SMTP_TIMEOUT_MS ?? 15_000);
const GRAPH_TIMEOUT_MS = Number(process.env.EMAIL_GRAPH_TIMEOUT_MS ?? 15_000);

export type EmailConfig = {
  enabled: boolean;
  /** 'smtp' (default, back-compat with configs saved before Graph existed) or
   *  'graph' (Microsoft Graph API — for councils on Microsoft 365 who'd rather
   *  send as an app registration than manage an SMTP credential). */
  provider: 'smtp' | 'graph';
  // SMTP
  host: string; port: number; secure: boolean; user: string; pass: string;
  // Microsoft Graph (app registration, client-credentials flow). loginBase/apiBase
  // are optional overrides for sovereign-cloud tenants (US Gov/DoD, China 21Vianet)
  // whose login and Graph endpoints differ from the commercial cloud defaults;
  // left blank, the standard Microsoft endpoints are used.
  tenantId: string; clientId: string; clientSecret: string; senderUpn: string;
  graphLoginBase: string; graphApiBase: string;
  // Common
  fromName: string; fromEmail: string;
};
const DEFAULT: EmailConfig = {
  enabled: false, provider: 'smtp',
  host: '', port: 587, secure: false, user: '', pass: '',
  tenantId: '', clientId: '', clientSecret: '', senderUpn: '', graphLoginBase: '', graphApiBase: '',
  fromName: '', fromEmail: '',
};

/**
 * Outbound email, via either the council's own SMTP server (Office 365, Google
 * Workspace, or an on-prem mail server) or Microsoft Graph's sendMail API (an
 * Entra ID app registration with Mail.Send, client-credentials flow) — the
 * alternative many councils on Microsoft 365 prefer, since it doesn't need a
 * mailbox password/app-password kept in the database and works even where the
 * tenant has SMTP AUTH disabled entirely (Microsoft has been turning this off
 * by default). Ready-to-connect: with nothing configured, sending reports that
 * email isn't set up rather than failing silently. Callers (waste, appointments,
 * venue hire, knowledge base, AR, certificates, documents) only ever call
 * send() — the provider is an internal detail, so adding Graph required no
 * changes anywhere else.
 */
/** How far back "Send the refused emails again" reaches. */
const RETRY_WINDOW_DAYS = 14;

@Injectable()
export class EmailService implements OnModuleInit {
  private readonly log = new Logger('EmailService');

  /**
   * Graph access tokens, keyed by council + app registration.
   *
   * Previously a client-credentials token was fetched for EVERY email and thrown
   * away — two sequential HTTPS round trips per message instead of one. Entra ID
   * throttles the token endpoint per app registration, so a burst of emails
   * (an AR reminder run, say) would start getting 429s that surfaced to staff as
   * "Could not authenticate with Microsoft Graph" — an authentication error for
   * a credential that was perfectly valid.
   *
   * Tokens last about an hour; we cache for a little less and re-fetch. Keyed by
   * council because credentials are per-tenant — sharing across councils would
   * be a cross-tenant defect, not just a bug.
   */
  private readonly graphTokens = new TtlCache<string>(200);

  constructor(
    private readonly tenant: TenantService,
    private readonly comms: CommunicationsService,
    /* The sent copy. Injected here rather than at the eleven call sites for the
       same reason the letterhead is: a thing that must happen to every message
       happens where every message passes. */
    private readonly archive: SentMessageService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
    /* BrandModule is @Global, so this arrives without EmailModule importing
       anything - which matters, because LetterheadService reads the brand and
       an import in the other direction would be a cycle waiting to happen. */
    private readonly letterhead: LetterheadService,
  ) {}

  /**
   * Register the queue handler. `sendQueued` puts a message here instead of
   * sending it inline; the worker calls back into `send` on a background tick,
   * where a slow provider costs queue throughput rather than an HTTP request.
   */
  onModuleInit(): void {
    this.registry.register('email', async ({ council, payload }) => {
      const { msg, opts } = payload as { msg: any; opts?: any };
      const result = await this.send(council, msg, opts);
      // `send` returns { sent:false, reason } rather than throwing when email is
      // not configured. On the request path that is right — it tells the user
      // what to do. On the queue it must be a FAILURE, or the job would be
      // recorded as done having delivered nothing, and a council with a broken
      // mail configuration would see a clean queue and silently unsent notices.
      // Failing puts it in the dead-letter state with the reason attached, where
      // it is visible and can be retried once the configuration is fixed.
      // A message WITHHELD by a non-production environment is not a failure and
      // must not be retried. Throwing here would put it through four attempts
      // and then dead-letter it — so a single test broadcast would fill the
      // queue's failure list with four thousand red rows describing a block
      // that worked exactly as designed, and staff would learn to stop reading
      // that list. The job completes, carrying the reason, and the durable
      // record of what was withheld is platform.outbound_withheld.
      if ((result as any)?.withheld) return result;
      if (!result?.sent) throw new Error(result?.reason || 'The email was not sent.');
      return result;
    });
  }

  /**
   * The FULL configuration, secrets included. Internal only — this is what
   * `send()` needs to actually authenticate. It must never be returned from a
   * controller; see `settingsForUi` for what the browser is allowed to see.
   */
  async getConfig(council: string): Promise<EmailConfig> {
    const rows = await this.tenant.query<any>(council, `SELECT id::text AS id, settings->'email' AS e FROM platform.council LIMIT 1`);
    const cfg: EmailConfig = { ...DEFAULT, ...(rows[0]?.e || {}) };
    const councilRowId = rows[0]?.id;
    if (!councilRowId) return cfg;
    /*
     * The two credentials are stored encrypted inside the settings blob and are
     * decrypted here, in the one method that actually needs to authenticate.
     *
     * `readOrNull`, so a keyring that has gone missing produces "Email isn't set
     * up yet — add your SMTP details" rather than a stack trace or, far worse, an
     * SMTP login attempt with a base64 envelope as the password (which is a
     * failed authentication against the council's own mail server, repeated
     * once per queued message, and is how a mailbox gets locked).
     */
    cfg.pass = (await secrets.readOrNull(this.tenant, council, SECRET.emailPassword(council, councilRowId), cfg.pass)) ?? '';
    cfg.clientSecret = (await secrets.readOrNull(this.tenant, council, SECRET.emailClientSecret(council, councilRowId), cfg.clientSecret)) ?? '';
    return cfg;
  }

  /**
   * The configuration as the SETTINGS SCREEN may see it: everything except the
   * two secrets, plus a boolean for each saying whether one is stored.
   *
   * `getConfig` was returned straight to the browser, so the council's mailbox
   * password and its Entra app client secret were in the JSON of every load of
   * the settings screen. The web app rendered them into <input type="password">,
   * which hides the characters from the person at the desk and from nobody
   * else: the value is in the network tab, in the page's memory, and in any
   * proxy log along the way. Any staff account holding the `customers`
   * permission — which is most of them — could read the credential that sends
   * mail as the council, or the app secret that can send mail as anyone in the
   * tenant.
   *
   * This is the same shape the AI intake key and the NSW Planning Portal key
   * already use (`hasKey` / `hasApiKey`): the screen is told whether a secret
   * exists so it can say "Saved — leave blank to keep", never what it is.
   */
  async settingsForUi(council: string): Promise<Omit<EmailConfig, 'pass' | 'clientSecret'> & { hasPassword: boolean; hasClientSecret: boolean }> {
    const { pass, clientSecret, ...rest } = await this.getConfig(council);
    return { ...rest, hasPassword: !!String(pass || '').trim(), hasClientSecret: !!String(clientSecret || '').trim() };
  }

  async updateConfig(council: string, body: Partial<EmailConfig>) {
    const patch: any = {};
    for (const k of ['host', 'user', 'fromName', 'fromEmail', 'tenantId', 'clientId', 'senderUpn', 'graphLoginBase', 'graphApiBase'] as const) {
      if (body[k] !== undefined) patch[k] = String(body[k] || '').trim();
    }
    // The two secrets are WRITE-ONLY and "blank means leave it alone".
    //
    // The screen can no longer read them back, so it can no longer send them
    // back either — it posts the whole form with the password box empty. If a
    // blank were taken literally, an administrator correcting the SMTP host, or
    // ticking "use TLS", would silently wipe the mailbox password and email
    // would stop working for a reason nothing on the screen would explain. Same
    // convention as the AI intake key (sr.service.ts): supply a value to change
    // it, leave it out to keep what is stored.
    // Sealed before they go into the blob. `settingsForUi` still returns only
    // `hasPassword` / `hasClientSecret`, and `clearSecrets` still writes '' — the
    // API shape over HTTP is byte-for-byte what it was, because this change is
    // about rest, not transit.
    const councilRowId = (await this.tenant.query<any>(council, `SELECT id::text AS id FROM platform.council LIMIT 1`))[0]?.id;
    // The council row is part of the ciphertext's binding, so a missing one is
    // not something to paper over with a placeholder: the value would be sealed
    // against an identity that never matches on the way back out, and the mail
    // password would be silently unrecoverable. A database with no council row
    // has not been seeded and cannot send mail anyway.
    if (!councilRowId && (body.pass || body.clientSecret)) {
      throw new BadRequestException('This database has no council record yet, so mail credentials cannot be stored. Run the setup first.');
    }
    for (const k of ['pass', 'clientSecret'] as const) {
      const v = body[k];
      if (v !== undefined && String(v).trim() !== '') {
        const ref = k === 'pass' ? SECRET.emailPassword(council, councilRowId) : SECRET.emailClientSecret(council, councilRowId);
        patch[k] = await secrets.seal(this.tenant, council, ref, String(v).trim());
      }
    }
    if (body.provider !== undefined) patch.provider = body.provider === 'graph' ? 'graph' : 'smtp';
    if (body.enabled !== undefined) patch.enabled = !!body.enabled;
    if (body.secure !== undefined) patch.secure = !!body.secure;
    if (body.port !== undefined) patch.port = Number(body.port) || 587;
    await this.tenant.query(council,
      `UPDATE platform.council SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{email}',
              COALESCE(settings->'email','{}'::jsonb) || $1::jsonb, true)`, [JSON.stringify(patch)]);
    return this.settingsForUi(council);
  }

  /**
   * Clear a stored secret outright. "Leave blank to keep" means there has to be
   * some other way to actually REMOVE a credential — otherwise a council that
   * moves from SMTP to Graph can never delete the mailbox password it no longer
   * uses. Called with `{ clearPassword: true }` / `{ clearClientSecret: true }`.
   */
  async clearSecrets(council: string, opts: { clearPassword?: boolean; clearClientSecret?: boolean }) {
    const patch: any = {};
    if (opts?.clearPassword) patch.pass = '';
    if (opts?.clearClientSecret) patch.clientSecret = '';
    if (Object.keys(patch).length) {
      await this.tenant.query(council,
        `UPDATE platform.council SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{email}',
                COALESCE(settings->'email','{}'::jsonb) || $1::jsonb, true)`, [JSON.stringify(patch)]);
    }
    return this.settingsForUi(council);
  }

  /** Whether email can be sent at all right now: switched on and set up. */
  async canSend(council: string): Promise<boolean> {
    const cfg = await this.getConfig(council).catch(() => null);
    return !!cfg && !!cfg.enabled && this.isConfigured(cfg);
  }

  /** True once enough is filled in for the chosen provider to plausibly work —
   *  used both to gate the "Enable email sending" checkbox in the UI and here
   *  to give a clear, provider-specific "not set up yet" message. */
  private isConfigured(cfg: EmailConfig): boolean {
    if (!cfg.fromEmail) return false;
    if (cfg.provider === 'graph') return !!(cfg.tenantId && cfg.clientId && cfg.clientSecret && cfg.senderUpn);
    return !!cfg.host;
  }

  async send(
    council: string,
    msg: { to: string; subject: string; html: string; text?: string; attachments?: any[]; fromName?: string; fromEmail?: string; replyTo?: string; headers?: Record<string, string> },
    opts?: {
      userId?: string | null; logComms?: boolean; commsKind?: string; commsBody?: string;
      /* The notification delivery this email copy IS, passed by the fan-out and by
         nothing else. It links the resident's timeline entry to the row that says
         whether the message arrived, and it makes that INSERT idempotent on a
         reclaimed notify.send job. Note that this is about the TIMELINE, not the
         archive: the sent copy is kept whether or not anybody passes anything. */
      notificationDeliveryId?: string | null;
      notificationCustomerId?: string | null;
    },
  ) {
    /*
     * ---- THE TEST ENVIRONMENT DOES NOT EMAIL PEOPLE -------------------------
     *
     * FIRST, before the configuration is even read, and above every caller in
     * the product: waste, appointments, venue hire, the knowledge base, AR
     * reminders, certificates, documents, rate notices and the notification
     * fan-out all arrive here.
     *
     * A test environment is a restored copy of production, so `msg.to` is a real
     * resident's real mailbox. An overdue-rates reminder run exercised in test
     * is four thousand of them, and there is no unsending it.
     *
     * `outboundGateFor` asks both halves of the question — is this process
     * configured as production, AND is the database it is connected to stamped
     * as production — and refuses unless both say yes.
     *
     * Withheld is returned, not thrown, and the SAME SHAPE as "email isn't set
     * up yet": `{ sent: false, reason }`. That is deliberate. Every caller in
     * the product already handles that shape — the queue handler above turns it
     * into a dead-lettered job with the reason attached, the request path shows
     * the sentence to the person at the desk — so the block arrives everywhere
     * at once, visible, without one caller needing to be taught about it. What
     * is added is `withheld: true`, so a screen that wants to say "this was not
     * a failure, it was a deliberate refusal" can tell the two apart.
     */
    /* ---- AN ATTACHMENT THAT TRAVELLED THROUGH JSON ------------------------
     *
     * A PDF is bytes, and two paths to this method cannot carry bytes:
     * `sendQueued` puts the whole message in `platform.job.payload`, which is
     * jsonb, and the notification fan-out stores a notice's attachments in
     * `property.notification_message.attachments`, which is also jsonb. A Buffer
     * put through either becomes `{"type":"Buffer","data":[…]}` and comes back as
     * an object the transport encodes as the characters of that JSON — a 40KB
     * attachment of the word "Buffer" and thirty thousand numbers.
     *
     * So an attachment may instead carry `contentBase64`, which is a string and
     * survives both, and it is decoded HERE: one place, on the way out, for every
     * sender and both transports. The rule is simply that `content` is for text
     * and `contentBase64` is for bytes. */
    if (Array.isArray(msg?.attachments) && msg.attachments.some((a: any) => typeof a?.contentBase64 === 'string')) {
      msg = {
        ...msg,
        attachments: msg.attachments.map((a: any) => (typeof a?.contentBase64 === 'string' && a.content === undefined
          ? { ...a, content: Buffer.from(a.contentBase64, 'base64'), contentBase64: undefined }
          : a)),
      };
    }

    const gate = await outboundGateFor(council, 'email', msg?.to);
    if (!gate.allowed) {
      await recordWithheld(council, gate, { target: msg?.to, summary: msg?.subject });
      return { sent: false, withheld: true, environment: gate.environment, reason: gate.reason };
    }

    const cfg = await this.getConfig(council);
    if (!cfg.enabled || !this.isConfigured(cfg)) {
      const where = cfg.provider === 'graph'
        ? 'Add your Microsoft Graph app registration details under Administration → Integrations → All Integrations → Email account.'
        : 'Add your SMTP details under Administration → Integrations → All Integrations → Email account.';
      return { sent: false, reason: `Email isn’t set up yet. ${where}` };
    }
    if (!msg.to || !msg.to.includes('@')) throw new BadRequestException('A valid recipient email is required');

    /* THE CREST TRAVELS WITH THE MESSAGE.
     *
     * Here, at the one point every email in this product passes through, rather
     * than at each of the four places that render one. A message whose HTML
     * refers to the council's logo gets the bytes attached under the Content-ID
     * it refers to, so it is not possible to render a letterhead and forget to
     * send the picture in it - which would arrive as a broken-image icon at the
     * top of every notice the council sends.
     *
     * It is an ATTACHMENT and never a URL: see migration 0260. Nothing in a
     * notice this product sends ever fetches anything when it is opened.
     *
     * Best-effort in one direction only: if the crest cannot be read, the email
     * still goes, carrying its `alt` text. Decoration must not stop a notice. */
    if (msg.html && msg.html.includes(`cid:${LOGO_CID}`)
        && !(msg.attachments || []).some((a: any) => a?.cid === LOGO_CID)) {
      const crest = await this.letterhead.logoAttachment(council).catch(() => null);
      if (crest) msg = { ...msg, attachments: [...(msg.attachments || []), crest] };
    }

    /* =====================================================================
     * THE SENT COPY IS KEPT HERE, AND ONLY HERE.
     *
     * This is the last line before the bytes leave the building and the first
     * point at which they exist in final form: the wording has been rendered,
     * the merge fields are resolved, the letterhead is wrapped round it, the
     * crest has just been attached above, and `msg` is now character for
     * character what the transport is about to be handed.
     *
     * WHY HERE AND NOT IN THE ELEVEN SENDERS. Because the timeline has recorded
     * since 0028 that an email was sent and roughly what it said, and an officer
     * on the telephone is asked "what did you send me", not "what did the
     * template say". Making each sender remember to keep its own copy would be
     * eleven chances for one to forget, and the one that forgot would be the one
     * somebody asked about. The crest is attached at this same point for exactly
     * this reason, and the argument is the same argument.
     *
     * WHY THE OUTCOME IS CAPTURED IN A try/catch RATHER THAN AFTER THE SEND. A
     * failed send is a question a resident asks — "you said you emailed me and I
     * never got it" — and the answer is only worth anything if the council can
     * show what it tried to send and what the mail server said back. The row is
     * written with `outcome='failed'` and the reason, and the error is then
     * rethrown unchanged, so every caller and the queue handler behave exactly
     * as they did before this existed.
     *
     * WHAT IS NOT ARCHIVED, and it is a decision rather than a gap: a message
     * WITHHELD by a non-production environment returns above this line, before
     * the configuration is even read. It was never rendered for a resident and
     * never handed to anything, it is not correspondence they received, and it
     * already has a durable record of its own with the reason attached in
     * platform.outbound_withheld. A QUEUED message has not reached here at all;
     * the job row is what says so.
     * ==================================================================== */
    let messageId: string | null = null;
    try {
      if (cfg.provider === 'graph') await this.sendViaGraph(council, cfg, msg);
      else messageId = await this.sendViaSmtp(cfg, msg);
    } catch (e: any) {
      await this.archive.archive(council, msg, {
        provider: cfg.provider === 'graph' ? 'graph' : 'smtp',
        outcome: 'failed', error: String(e?.message || e),
        fromName: msg.fromName || cfg.fromName || null, fromEmail: msg.fromEmail || cfg.fromEmail || null,
      });
      throw e;
    }
    const sentMessageId = await this.archive.archive(council, msg, {
      provider: cfg.provider === 'graph' ? 'graph' : 'smtp',
      outcome: 'sent', messageId,
      fromName: msg.fromName || cfg.fromName || null, fromEmail: msg.fromEmail || cfg.fromEmail || null,
      sentAt: new Date(),
    });
    // Auto-capture the email against the customer's communications log (best-effort).
    // The timeline entry carries the archive id, so the entry an officer opens is
    // the way in to the message itself.
    let logged = 0;
    if (opts?.logComms !== false) {
      const r = await this.comms.logOutboundEmail(council, opts?.userId ?? null, msg, {
        kind: opts?.commsKind, body: opts?.commsBody, sentMessageId,
        notificationDeliveryId: opts?.notificationDeliveryId ?? null,
        notificationCustomerId: opts?.notificationCustomerId ?? null,
      });
      logged = r.logged;
    }
    return { sent: true, communicationsLogged: logged, sentMessageId };
  }

  /**
   * Queue a message instead of sending it now.
   *
   * Use this wherever the caller is a staff member waiting on an HTTP response
   * and the email is a side effect rather than the point — reminders, receipts,
   * notifications, and above all anything sent in a loop. A bulk run that sends
   * N emails inline serialises N SMTP round trips into one request; queued, the
   * request returns immediately and the worker paces the sends.
   *
   * At-least-once delivery: a worker that dies mid-send retries, so a recipient
   * could in principle see a duplicate. That is the right trade against silently
   * losing a notice.
   */
  async sendQueued(
    council: string,
    msg: { to: string; subject: string; html: string; text?: string; attachments?: any[] },
    opts?: { userId?: string | null; logComms?: boolean; commsKind?: string; commsBody?: string; dedupeKey?: string },
  ): Promise<{ queued: boolean; id: string | null }> {
    const { dedupeKey, ...sendOpts } = opts ?? {};
    /* The payload is jsonb, so any attachment BYTES become base64 before they go
       into it and are decoded again in `send`. See the note there: a Buffer put
       straight into jsonb comes back as an object, and the transport then sends
       the characters of its JSON as the attachment. */
    const queued = Array.isArray(msg?.attachments) && msg.attachments.some((a: any) => Buffer.isBuffer(a?.content))
      ? { ...msg, attachments: msg.attachments.map((a: any) => (Buffer.isBuffer(a?.content)
        ? { filename: a.filename, contentType: a.contentType, cid: a.cid, contentBase64: (a.content as Buffer).toString('base64') }
        : a)) }
      : msg;
    const r = await this.jobs.enqueue(council, 'email', { msg: queued, opts: sendOpts }, {
      userId: sendOpts.userId ?? null,
      dedupeKey,
      maxAttempts: Number(process.env.EMAIL_MAX_ATTEMPTS ?? 4),
    });
    return { queued: true, id: r.id };
  }

  /**
   * Returns the transport's own Message-ID, which the archive keeps.
   *
   * It is the ONE value that lets an officer find the same message in the
   * council's mail server logs, and those logs are where a bounce actually lands:
   * this product never receives mail, so a bounce is not an event it can record.
   * A council answering "it bounced" has to go to Exchange or to Google, and the
   * Message-ID is the key it searches on. Graph does not return one, which is why
   * this is per-provider and not read out of the send result generally.
   */
  private async sendViaSmtp(cfg: EmailConfig, msg: { to: string; subject: string; html: string; text?: string; attachments?: any[]; fromName?: string; fromEmail?: string; replyTo?: string; headers?: Record<string, string> }): Promise<string | null> {
    const transport = nodemailer.createTransport({
      host: cfg.host, port: cfg.port, secure: cfg.secure,
      auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
      // Bound every phase of the conversation. Without these a server that
      // accepts the TCP connection and then goes quiet holds this call open
      // indefinitely.
      connectionTimeout: SMTP_TIMEOUT_MS,
      greetingTimeout: SMTP_TIMEOUT_MS,
      socketTimeout: SMTP_TIMEOUT_MS,
    });
    try {
      const info: any = await transport.sendMail({
        /* Build 44: a sub-brand sends as its own name and address (SRV-06, MKT-06). */
        from: (msg.fromName || cfg.fromName) ? `"${msg.fromName || cfg.fromName}" <${msg.fromEmail || cfg.fromEmail}>` : (msg.fromEmail || cfg.fromEmail),
        to: msg.to, subject: msg.subject, html: msg.html, text: msg.text, attachments: msg.attachments,
        ...(msg.replyTo ? { replyTo: msg.replyTo } : {}), ...(msg.headers ? { headers: msg.headers } : {}),
      });
      return info?.messageId ? String(info.messageId).slice(0, 300) : null;
    } finally {
      // Release the socket rather than waiting for GC — under a bulk run these
      // accumulate faster than they are collected.
      try { transport.close?.(); } catch { /* nothing useful to do */ }
    }
  }

  /** Client-credentials (app-only) token for Graph — no user ever signs in;
   *  the app registration itself needs the Mail.Send application permission,
   *  admin-consented, scoped (via a Microsoft-side mail policy) to the sending
   *  mailbox if the tenant wants to restrict which mailbox the app can send as. */
  /**
   * A call to Microsoft Graph with the council's own app registration (the one
   * its email uses), for the Microsoft 365 integration (WP17.15): calendars and
   * SharePoint. The registration needs the Graph application permissions the
   * calls use (Calendars.ReadWrite, Sites.ReadWrite.All or Files.ReadWrite.All),
   * granted by the council's Microsoft 365 administrator.
   */
  async graphFetch(council: string, method: string, path: string, body?: any, contentType = 'application/json', version: 'v1.0' | 'beta' = 'v1.0'): Promise<{ status: number; json: any }> {
    const cfg = await this.getConfig(council);
    if (!(cfg.tenantId && cfg.clientId && cfg.clientSecret)) {
      throw new BadRequestException('Microsoft 365 is not connected: set the Microsoft Graph app registration in the email settings first.');
    }
    const token = await this.getGraphToken(council, cfg);
    let apiBase = (cfg.graphApiBase || 'https://graph.microsoft.com/v1.0').replace(/\/+$/, '');
    // Intune's app install status is only in the beta endpoint (IT Service Management, build 41).
    if (version === 'beta') apiBase = /\/v1\.0$/.test(apiBase) ? apiBase.replace(/\/v1\.0$/, '/beta') : `${apiBase}/beta`;
    const payload = body == null ? undefined : (Buffer.isBuffer(body) ? body : JSON.stringify(body));
    let res: Response;
    try {
      res = await fetchWithTimeout(`${apiBase}${path}`, {
        method, headers: { Authorization: `Bearer ${token}`, ...(payload ? { 'Content-Type': contentType } : {}) },
        body: payload as any, timeoutMs: GRAPH_TIMEOUT_MS,
      });
    } catch (e: any) {
      throw new BadRequestException(`Could not reach Microsoft 365: ${e?.name === 'AbortError' ? 'it did not answer in time' : (e?.message || e)}`);
    }
    const text = await res.text().catch(() => '');
    let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text.slice(0, 300) }; }
    return { status: res.status, json };
  }

  private async getGraphToken(council: string, cfg: EmailConfig): Promise<string> {
    const cacheKey = `${council.toUpperCase()}|${cfg.tenantId}|${cfg.clientId}|${cfg.graphLoginBase || ''}`;
    const cached = this.graphTokens.get(cacheKey);
    if (cached) return cached;
    const loginBase = (cfg.graphLoginBase || 'https://login.microsoftonline.com').replace(/\/+$/, '');
    const apiBase = (cfg.graphApiBase || 'https://graph.microsoft.com/v1.0').replace(/\/+$/, '');
    const url = `${loginBase}/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`;
    // The requested scope is the Graph resource's OWN origin + "/.default" — derived
    // from graphApiBase rather than hardcoded, so a sovereign-cloud override (or a
    // test double) authenticates against the same host it's about to call.
    let scopeOrigin = 'https://graph.microsoft.com';
    try { scopeOrigin = new URL(apiBase).origin; } catch { /* keep the commercial-cloud default */ }
    const body = new URLSearchParams({
      client_id: cfg.clientId, client_secret: cfg.clientSecret,
      scope: `${scopeOrigin}/.default`, grant_type: 'client_credentials',
    });
    let res: Response;
    try {
      res = await fetchWithTimeout(url, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
        timeoutMs: GRAPH_TIMEOUT_MS,
      });
    } catch (e: any) {
      throw new BadRequestException(
        e?.name === 'AbortError'
          ? 'Microsoft did not respond in time when authenticating. Please try again.'
          : `Could not reach Microsoft to authenticate: ${e?.message || e}`);
    }
    const json: any = await res.json().catch(() => null);
    if (!res.ok || !json?.access_token) {
      const detail = json?.error_description || json?.error || `HTTP ${res.status}`;
      throw new BadRequestException(`Could not authenticate with Microsoft Graph: ${detail}`);
    }
    // Cache until shortly before Microsoft's own expiry (default an hour), so a
    // token is never used in the seconds after it lapses.
    const lifetimeMs = Math.max(60_000, (Number(json.expires_in) || 3600) * 1000 - 120_000);
    this.graphTokens.set(cacheKey, json.access_token, lifetimeMs);
    return json.access_token;
  }

  /**
   * WHAT HAPPENED TO THE LAST EMAILS, AND WHY ANY DID NOT GO (6 November).
   *
   * A council reported that the test email arrived and nothing else did. From
   * the settings screen there was no way to tell a notice that was sent and
   * lost from one that was never attempted, or why. This reads the three places
   * the answer lives: the sent-message archive (every attempt that reached the
   * mail server, with what it said), the notice deliveries the fan-out skipped
   * or failed (no email address, or the provider refused it), and anything the
   * environment guard withheld. It also checks the one piece of set-up that
   * decides whether a notice is emailed at all: a notification category that
   * includes email.
   */
  async activity(council: string) {
    const q = async (sql: string) => { try { return await this.tenant.query<any>(council, sql); } catch { return [] as any[]; } };
    const attempts = await q(`SELECT attempted_at AS "at", to_address AS "to", subject, outcome, error, provider
                                FROM property.sent_message WHERE channel='email' ORDER BY attempted_at DESC LIMIT 25`);
    const skipped = await q(`SELECT d.created_at AS "at", COALESCE(d.sent_to, cu.email::text, '') AS "to", m.title AS subject,
                                    d.status AS outcome,
                                    CASE WHEN d.status='skipped' THEN 'The customer has no email address on their record.' ELSE d.error END AS error
                               FROM property.notification_delivery d
                               JOIN property.notification_message m ON m.id=d.message_id
                               LEFT JOIN property.customer cu ON cu.id=d.customer_id
                              WHERE d.channel='email' AND d.status IN ('skipped','failed','queued')
                              ORDER BY d.created_at DESC LIMIT 25`);
    const withheld = await q(`SELECT occurred_at AS "at", recipient AS "to", summary AS subject, 'withheld' AS outcome, reason AS error
                                FROM platform.outbound_withheld WHERE channel='email' ORDER BY occurred_at DESC LIMIT 10`);
    /* A notice the background sender tried and gave up on (every attempt
       refused): the reason is on the job, not in the sent archive, when the
       refusal came before the mail server was reached. */
    /* Who it was for and what it was, read from the job itself (an email job
       carries the message; a notice job names its delivery row), so the list
       no longer says "A queued email" to nobody. Notice jobs for text messages
       and push are left out: this is the email screen. */
    const deadJobs = await q(`SELECT j.finished_at AS "at",
                                     COALESCE(NULLIF(j.payload#>>'{msg,to}',''), d.sent_to, cu.email::text, '') AS "to",
                                     COALESCE(NULLIF(j.payload#>>'{msg,subject}',''), m.title, 'A queued email') AS subject,
                                     'failed' AS outcome, j.last_error AS error, true AS "canRetry"
                                FROM platform.job j
                                LEFT JOIN property.notification_delivery d ON j.queue='notify.send' AND d.id::text = j.payload->>'deliveryId'
                                LEFT JOIN property.notification_message m ON m.id = d.message_id
                                LEFT JOIN property.customer cu ON cu.id = d.customer_id
                               WHERE j.queue IN ('notify.send','email') AND j.status='failed'
                                 AND (j.queue='email' OR d.channel IS NULL OR d.channel='email')
                               ORDER BY j.finished_at DESC NULLS LAST LIMIT 25`);
    const retryable = await q(`SELECT count(*)::int AS n FROM platform.job j
                                 LEFT JOIN property.notification_delivery d ON j.queue='notify.send' AND d.id::text = j.payload->>'deliveryId'
                                WHERE j.queue IN ('notify.send','email') AND j.status='failed'
                                  AND (j.queue='email' OR d.channel IS NULL OR d.channel='email')
                                  AND j.finished_at > now() - interval '${RETRY_WINDOW_DAYS} days'`);
    const cats = await q(`SELECT name, is_active AS "active", ('email' = ANY(default_channels)) AS "email" FROM property.notification_category ORDER BY sort_order`);
    const cfg = await this.getConfig(council);
    const checks: Array<{ ok: boolean; text: string }> = [];
    checks.push(cfg.enabled && this.isConfigured(cfg)
      ? { ok: true, text: `Email is switched on and set up to send through ${cfg.provider === 'graph' ? 'Microsoft Graph' : 'SMTP'}.` }
      : { ok: false, text: 'Email is not switched on, or the account is not fully set up, so nothing is sent.' });
    const emailCats = cats.filter((c: any) => c.active && c.email);
    checks.push(cats.length === 0
      ? { ok: false, text: 'There are no notification categories, so notices about a resident\'s requests and bookings have no category that sends email. This build adds the standard three (migration 0463).' }
      : emailCats.length
        ? { ok: true, text: `Notices in ${emailCats.map((c: any) => `“${c.name}”`).join(', ')} are emailed to residents who have not switched email off.` }
        : { ok: false, text: 'No active notification category includes email, so notices are only shown in the resident app. Add email to a category under Notifications.' });
    /* THE BACKGROUND SENDER. A test email is sent there and then, inside the
       request. Every notice (a request received, a booking confirmed, a receipt)
       is queued and sent by the job worker a few seconds later. A server where
       that worker is not running sends the test and nothing else, which is the
       report this check exists to answer. */
    const waiting = await q(`SELECT count(*)::int AS n, min(created_at) AS oldest FROM property.notification_delivery
                              WHERE channel='email' AND status='queued' AND created_at < now() - interval '5 minutes'`);
    const jobs = await q(`SELECT count(*)::int AS n, min(created_at) AS oldest FROM platform.job
                           WHERE queue IN ('notify.send','email') AND status = 'queued' AND run_at < now() - interval '5 minutes'`);
    const councils = this.tenant.councils();
    const workerOff = (process.env.JOB_WORKER ?? 'true') === 'false';
    const stuck = Number(waiting[0]?.n || 0) + Number(jobs[0]?.n || 0);
    if (workerOff) checks.push({ ok: false, text: 'The background sender is switched off on this server (JOB_WORKER=false), so only the test email is sent. Every notice waits in the queue. Remove JOB_WORKER=false from the server settings and restart the API.' });
    else if (!councils.length) checks.push({ ok: false, text: 'The background sender has no council to work for, so only the test email is sent and every notice waits in the queue. Set DEFAULT_COUNCIL on the server (the council code) and restart the API.' });
    else if (stuck > 0) checks.push({ ok: false, text: `${stuck} email${stuck === 1 ? ' has' : 's have'} been waiting more than five minutes to be sent, since ${new Date(waiting[0]?.oldest || jobs[0]?.oldest).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}. The background sender is not picking them up: restart the API, and if they still wait, check the server log for the job worker.` });
    else checks.push({ ok: true, text: `The background sender is running for ${councils.join(', ')} and nothing is waiting.` });
    const failedRecently = Number(retryable[0]?.n || 0);
    if (failedRecently > 0) {
      checks.push(cfg.enabled && this.isConfigured(cfg)
        ? { ok: false, text: `${failedRecently} queued email${failedRecently === 1 ? ' was' : 's were'} refused in the last ${RETRY_WINDOW_DAYS} days and ${failedRecently === 1 ? 'has' : 'have'} not been sent. If the account above is now set up, use “Send the refused emails again” to send ${failedRecently === 1 ? 'it' : 'them'}.` }
        : { ok: false, text: `${failedRecently} queued email${failedRecently === 1 ? ' was' : 's were'} refused in the last ${RETRY_WINDOW_DAYS} days. Set up the account above, then use “Send the refused emails again”.` });
    }
    const events = [...attempts, ...skipped, ...withheld, ...deadJobs].sort((a: any, b: any) => new Date(b.at).getTime() - new Date(a.at).getTime()).slice(0, 40);
    return { checks, events, retryable: failedRecently };
  }

  /**
   * SEND THE REFUSED EMAILS AGAIN (9 November). A queued notice that was refused
   * (email not set up yet, or the account could not be read) is kept as a failed
   * job, and nothing ever tried it again. Once the account is fixed, this puts
   * the ones refused in the last fortnight back in the queue for the background
   * sender. Older ones are left alone: a notice about a booking a month ago is
   * worse than no notice. A delivery that has since been sent or had nowhere to
   * go is not sent twice; the notice handler checks that before it sends.
   */
  async retryFailed(council: string) {
    const cfg = await this.getConfig(council);
    if (!cfg.enabled || !this.isConfigured(cfg)) {
      throw new BadRequestException('Email is not switched on and set up yet, so they would only be refused again. Set up the account first.');
    }
    const rows = await this.tenant.query<any>(council,
      `UPDATE platform.job j SET status='queued', attempts=0, run_at=now(), locked_at=NULL, locked_by=NULL, finished_at=NULL
        WHERE j.status='failed' AND j.queue IN ('notify.send','email')
          AND j.finished_at > now() - interval '${RETRY_WINDOW_DAYS} days'
          AND (j.queue='email' OR NOT EXISTS (
                SELECT 1 FROM property.notification_delivery d
                 WHERE d.id::text = j.payload->>'deliveryId' AND d.channel <> 'email'))
      RETURNING j.id`);
    return { requeued: rows.length };
  }

  private async sendViaGraph(council: string, cfg: EmailConfig, msg: { to: string; subject: string; html: string; text?: string; attachments?: any[]; fromName?: string; fromEmail?: string; replyTo?: string; headers?: Record<string, string> }) {
    const token = await this.getGraphToken(council, cfg);
    const graphMsg: any = {
      subject: msg.subject,
      body: { contentType: 'HTML', content: msg.html || msg.text || '' },
      toRecipients: [{ emailAddress: { address: msg.to } }],
      from: { emailAddress: { address: msg.fromEmail || cfg.fromEmail, name: msg.fromName || cfg.fromName || undefined } },
      ...(msg.replyTo ? { replyTo: [{ emailAddress: { address: msg.replyTo } }] } : {}),
      /* Graph accepts only custom headers that start with X-, so a header such as
         List-Unsubscribe goes through SMTP; through Graph the message carries the
         link in its footer instead. */
      ...(msg.headers ? { internetMessageHeaders: Object.entries(msg.headers).filter(([k]) => /^x-/i.test(k)).map(([name, value]) => ({ name, value })) } : {}),
    };
    if (msg.attachments?.length) {
      graphMsg.attachments = msg.attachments.map((a: any) => ({
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: a.filename || 'attachment',
        contentType: a.contentType || 'application/octet-stream',
        contentBytes: Buffer.isBuffer(a.content) ? a.content.toString('base64') : Buffer.from(String(a.content ?? ''), 'utf8').toString('base64'),
        /* An attachment with a `cid` is part of the MESSAGE, not a file the
           reader is meant to save: the council's crest in the letterhead.
           Graph needs both of these to treat it that way. Without them the
           logo arrives as a paperclip on every notice AND the header still
           shows a broken image, because nothing resolved the cid. nodemailer
           infers the same thing from `cid` alone, which is why only this side
           needs saying out loud. */
        ...(a.cid ? { isInline: true, contentId: a.cid } : {}),
      }));
    }
    const apiBase = (cfg.graphApiBase || 'https://graph.microsoft.com/v1.0').replace(/\/+$/, '');
    let res: Response;
    try {
      res = await fetchWithTimeout(`${apiBase}/users/${encodeURIComponent(cfg.senderUpn)}/sendMail`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ message: graphMsg, saveToSentItems: true }),
        timeoutMs: GRAPH_TIMEOUT_MS,
      });
    } catch (e: any) {
      throw new BadRequestException(
        e?.name === 'AbortError'
          ? 'Microsoft did not respond in time when sending the email. Please try again.'
          : `Could not reach Microsoft to send the email: ${e?.message || e}`);
    }
    if (!res.ok) {
      // A revoked secret or withdrawn consent shows up as 401/403 — drop the
      // cached token so the next attempt re-authenticates rather than replaying
      // a token the tenant has stopped honouring.
      if (res.status === 401 || res.status === 403) {
        this.graphTokens.delete(`${council.toUpperCase()}|${cfg.tenantId}|${cfg.clientId}|${cfg.graphLoginBase || ''}`);
      }
      const errBody: any = await res.json().catch(() => null);
      const detail = errBody?.error?.message || `HTTP ${res.status}`;
      throw new BadRequestException(`Microsoft Graph could not send the email: ${detail}`);
    }
  }
}

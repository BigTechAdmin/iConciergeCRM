import { ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { openBlob, sealBlob } from '../storage/blob-crypto';
import { MaintenanceService } from '../jobs/maintenance.service';
import { bodyFingerprint, provenanceOf } from './rendered-provenance';
import { EFFECTIVE_MARKING, MARKING_JOINS, mayReadCommunicationBody } from './body-marking';
import { bodyWithheldNote } from '../notifications/message-sensitivity';

/* =============================================================================
 * THE SENT COPY OF A MESSAGE.
 *
 * Migration 0276 has the schema and the argument for every column in it. This is
 * the writer and the reader.
 *
 * ========================== ONE PLACE, NOT ELEVEN ============================
 *
 * `archive()` is called from exactly one place: `EmailService.send`, immediately
 * after the transport has accepted (or refused) the message. That is deliberate
 * and it is the whole design.
 *
 * Every email this product sends already funnels through that method — the
 * consent-checked notification fan-out, the knowledge-base article send, the
 * rates and service-request notices, the AR statement, the tax invoice, the
 * dunning notice, the certificate, the generated document, the community event
 * invitation, the message-template test send, the settings test email and the
 * operations alert. Eleven senders, one door. The crest is attached at that door
 * for the same reason (see the comment in EmailService.send): a thing that has to
 * happen to every message has to happen where every message passes, because a
 * dozen callers each remembering to do it is a dozen chances for one to forget,
 * and the one that forgets will be the one somebody asks about.
 *
 * ============================== NEVER THROWS =================================
 *
 * `archive()` catches everything and returns null. The email has already been
 * accepted by the mail server by the time it runs; there is no unsending it, and
 * failing the caller at that point would report a message as NOT SENT when it
 * demonstrably was — which is worse than losing the copy, because it is the one
 * error that makes an officer send it again. The failure is logged at error
 * level, not warn: a council that has quietly stopped keeping its outgoing
 * correspondence should find that out.
 *
 * ========================= NO NESTED TRANSACTION =============================
 *
 * Every statement here goes through `TenantService.query`, which is a pool query
 * and therefore its own transaction. NOT `withUser`, and the reason is specific
 * to this file: `withUser` takes a NEW connection and opens a NEW transaction, so
 * calling it from inside another service's `withUser` commits independently and
 * holds the outer connection idle until PG_IDLE_TX_MS kills it. An email sent
 * from inside a transaction is exactly where that bites, and several senders do
 * exactly that.
 *
 * The consequence is that a failure between the part rows and the message row
 * leaves an orphan part. That is by design and it is cheap: `sweep()` deletes
 * parts nothing references, so the worst case is a few kilobytes that live until
 * the next maintenance tick.
 *
 * None of these tables is audited. See the note at the end of 0276: auditing them
 * would keep a second jsonb copy of every email body the council sends, for a
 * question nobody asks.
 *
 * ============================ RETENTION, AND WHAT IS LEFT FOR THE OWNER ======
 *
 * `sweep()` runs on the existing maintenance tick and DISPOSES rather than
 * deletes — the body, the attachment bytes, the subject and the recipient address
 * go; a stub carrying the channel, the provider, the outcome and the two dates
 * stays, so a screen can tell "disposed of under the retention" apart from "this
 * build never kept a copy". Seven years by default, for the reason
 * AUDIT_RETENTION_DAYS gives.
 *
 * THE ARCHIVE IS NOW SENTENCED, and the three things this note used to ask for
 * have been done. Every other document this product holds is described in
 * platform.record_metadata and sentenced under a State Records NSW authority
 * through the disposal module, and the rule this product holds itself to is that
 * a document nobody can sentence is a defect rather than an oversight. So:
 *
 *   1. `property.sent_message_attachment.content` is a RECORD_COLUMNS entry in
 *      apps/api/src/storage/attachment-columns.ts, which puts it into the
 *      encryption sweep, the relocation check, the consistency check, the records
 *      metadata and the EDRMS export at once. The bytes are sealed on the way in
 *      and opened on the way out by this file, below, because appearing in that
 *      list is what makes the sweep responsible for them.
 *   2. `outgoing_correspondence` is a register in
 *      apps/api/src/records/record-registers.ts, so `disposal.class_for_register`
 *      has something to answer for it, the mapping screen offers it, and
 *      db/registercoveragetest.js can see it. Migration 0279 adds the arm of
 *      `disposal.record_type_of` that resolves one of these rows to it.
 *   3. db/seed/0127 gives it a class-map fallback row with NO shipped mapping —
 *      the class is the council's decision, the way seed 0124 argues it for a
 *      report to Council — and carries the reasoning a records manager reads on
 *      that screen, including WHY this register is not typed by the matter each
 *      message was about.
 *
 * WHAT IS STILL THE COUNCIL'S, AND WHAT IS STILL THIS FILE'S. `RETENTION_DAYS`
 * below remains a DEFAULT and not a sentence: it bounds the archive so it cannot
 * become the one thing kept for ever by accident, and it is the wrong tool for a
 * retention decision because it is one horizon for every message in the council
 * while the authorities class correspondence with the business it is about. The
 * seed says that in the words a records officer will need, and
 * SENT_MESSAGE_RETENTION_DAYS is the setting they move once they have decided.
 * ===========================================================================*/

/** What the transport was handed. The same shape `EmailService.send` passes on. */
export type ArchivableMessage = {
  to: string;
  subject: string;
  html?: string;
  text?: string;
  attachments?: Array<{ filename?: string; content?: any; contentType?: string; cid?: string }>;
};

export type ArchiveMeta = {
  channel?: 'email';
  provider: 'smtp' | 'graph';
  outcome: 'sent' | 'failed';
  error?: string | null;
  fromName?: string | null;
  fromEmail?: string | null;
  /** The transport's own Message-ID where it gave one back. SMTP does; Graph
   *  does not. It is the value that finds the same message in the council's mail
   *  server logs, which is where a bounce actually lands. */
  messageId?: string | null;
  /** When the transport accepted it. */
  sentAt?: Date | null;
};

/**
 * The ceiling on attachment bytes kept per message.
 *
 * Every attachment this product sends today is generated at send time and is
 * small: the largest measured is an AR statement of account for a debtor with a
 * long invoice history, at about 60 kB of HTML. Two megabytes is therefore not a
 * limit anybody reaches — it is a stop on a future sender that attaches a scanned
 * plan set to forty thousand residents and quietly doubles the database.
 *
 * Over the ceiling the MANIFEST is kept and `omitted_reason` says so, because a
 * screen that lists three attachments when four were sent is worse than one that
 * lists three and a line saying what the fourth was.
 */
const ATTACHMENT_MAX_BYTES = Number(process.env.SENT_MESSAGE_ATTACHMENT_MAX_BYTES ?? 2_000_000);

/** ≈ 7 years, the horizon AUDIT_RETENTION_DAYS uses and for the same stated
 *  reason: it is what a council's records-retention schedule and its auditors
 *  generally work to. 0 (or anything not a positive number) turns the sweep OFF,
 *  so a council that must keep everything can say so without editing code. */
const RETENTION_DAYS = Number(process.env.SENT_MESSAGE_RETENTION_DAYS ?? 2557);
const SWEEP_BATCH = Number(process.env.RETENTION_BATCH ?? 20_000);

/** The one sentence the staff screen prints about what it is looking at. Written
 *  here, beside the thing it describes, so it cannot drift from the truth. */
export const FIDELITY_NOTE: Record<string, string> = {
  parts: 'This is the message as it was handed to the mail server: the subject, '
    + 'the sender, the address it went to and the body exactly as they were sent. '
    + 'It is not the raw file the mail server built from them — the headers, the '
    + 'multipart boundaries, the transfer encoding and the line endings were '
    + 'applied inside the mail server and are not kept.',
};

@Injectable()
export class SentMessageService implements OnApplicationBootstrap {
  private readonly log = new Logger('SentMessageService');

  constructor(
    private readonly tenant: TenantService,
    /* JobsModule is @Global, so this arrives without CommunicationsModule
       importing anything — and the arrow points one way, which is the whole
       reason MaintenanceService offers a hook instead of taking a dependency.
       See the note on `onCouncilTick` in maintenance.service.ts. */
    private readonly maintenance: MaintenanceService,
  ) {}

  /**
   * The archive retention runs on the EXISTING maintenance tick, not a timer of
   * its own. That timer already runs once a minute per council, already survives
   * a database outage and already knows how to work a backlog off in bounded
   * batches; a second one would be a second thing to disable and two schedules
   * drifting against each other. The health watchdog is here for the same reason.
   */
  onApplicationBootstrap(): void {
    this.maintenance.onCouncilTick('sent-message-retention', async (council) => { await this.sweep(council); });
  }

  /* =========================================================================
   * WRITING
   * ======================================================================= */

  /**
   * Keep the copy. Returns the archive id, or null if nothing could be written.
   *
   * Called once, from EmailService.send, for a message the transport has already
   * accepted or already refused.
   */
  async archive(council: string, msg: ArchivableMessage, meta: ArchiveMeta): Promise<string | null> {
    try {
      const htmlFingerprint = msg.html ? bodyFingerprint(msg.html) : null;
      const htmlPartId = msg.html
        ? await this.part(council, Buffer.from(msg.html, 'utf8'), 'text/html; charset=utf-8', htmlFingerprint!)
        : null;
      const textPartId = msg.text
        ? await this.part(council, Buffer.from(msg.text, 'utf8'), 'text/plain; charset=utf-8')
        : null;

      /* WHICH WORDING PRODUCED IT, if the renderer said so. See
         rendered-provenance.ts for why this is a lookup rather than an argument,
         and why a miss stores null rather than a guess. */
      const p = msg.html ? provenanceOf(msg.html, htmlFingerprint!) : null;

      const rows = await this.tenant.query<{ id: string }>(council,
        `INSERT INTO property.sent_message
           (channel, provider, outcome, error, subject, from_name, from_email, to_address,
            message_id, html_part_id, text_part_id, event_key, template_id, template_name,
            template_updated_at, fidelity, sent_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'parts',$16)
         RETURNING id`,
        [meta.channel || 'email', meta.provider, meta.outcome,
         meta.error ? String(meta.error).slice(0, 2000) : null,
         msg.subject ?? null, meta.fromName || null, meta.fromEmail || null,
         msg.to ?? null, meta.messageId || null,
         htmlPartId, textPartId,
         p?.eventKey ?? null, p?.templateId ?? null, p?.templateName ?? null, p?.templateUpdatedAt ?? null,
         meta.outcome === 'sent' ? (meta.sentAt ?? new Date()) : null]);
      const id = rows[0]?.id;
      if (!id) return null;

      await this.archiveAttachments(council, id, msg.attachments || []);
      return id;
    } catch (e: any) {
      /* error, not warn. A council that has quietly stopped keeping its outgoing
         correspondence should find that out from its own log, not from the first
         resident who asks what it sent them. */
      this.log.error(`The sent copy of an email to ${msg?.to || 'an unknown address'} could not be archived: ${e?.message || e}`);
      return null;
    }
  }

  /**
   * One body part, content-addressed.
   *
   * The INSERT is the dedupe: `uq_sent_message_part_sha` makes identical bodies
   * one row, and the ON CONFLICT arm moves `last_seen_at` forward so that the
   * retention horizon runs from the LAST time a body was sent rather than the
   * first. A standard notice a council has been sending unchanged for nine years
   * is not nine years old.
   *
   * ---- WHY THE TOUCH IS ONCE A DAY AND NOT ONCE A MESSAGE ------------------
   *
   * Measured, because the obvious version of this is a performance defect that
   * does not show up in any count. A plain `DO UPDATE SET last_seen_at = now()`
   * is right and cheap for one email and ruinous for a fan-out: a council-wide
   * notice whose body is the same for every resident UPDATES THE SAME TWO ROWS
   * FORTY THOUSAND TIMES. `last_seen_at` is indexed (the sweep orders by it), so
   * none of those updates is HOT — each writes a new heap tuple, a new index
   * entry and the WAL for both. Measured on a 40,000-recipient send of one
   * identical notice: the table grew to 45.5 MB of which 64 kB was live data.
   * Forty-five megabytes of churn and WAL to record a date twice.
   *
   * The horizon is measured in days, so a day's granularity loses nothing. With
   * the guard the same send performs two updates instead of eighty thousand.
   *
   * The CTE is what the guard costs: a conditional `DO UPDATE` that does not fire
   * returns NO row, so `RETURNING id` alone would come back empty for every
   * message after the first. The UNION ALL reads the existing row's id in that
   * case, in the same statement and the same round trip.
   */
  private async part(council: string, bytes: Buffer, contentType: string, fingerprint?: string): Promise<string | null> {
    const sha = fingerprint ? Buffer.from(fingerprint, 'hex') : createHash('sha256').update(bytes).digest();
    const rows = await this.tenant.query<{ id: string }>(council,
      `WITH upsert AS (
         INSERT INTO property.sent_message_part (sha256, content_type, byte_length, content)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (sha256, content_type) DO UPDATE SET last_seen_at = now()
           WHERE property.sent_message_part.last_seen_at < now() - interval '1 day'
         RETURNING id)
       SELECT id FROM upsert
        UNION ALL
       SELECT id FROM property.sent_message_part WHERE sha256 = $1 AND content_type = $2
        LIMIT 1`,
      [sha, contentType, bytes.length, bytes.toString('utf8')]);
    return rows[0]?.id ?? null;
  }

  /**
   * What travelled with it.
   *
   * The bytes are content-addressed by hash too, but stored on the attachment row
   * rather than in the shared part table, because an attachment is arbitrary
   * bytes and the part table is `text` (0276 explains why). The hash is still
   * kept and still earns its place: it is what lets a council prove that the file
   * a resident produces is the file it sent.
   *
   * `content` is normalised exactly the way `sendViaGraph` normalises it, so the
   * bytes stored are the bytes the transport encoded.
   */
  private async archiveAttachments(council: string, sentMessageId: string, atts: ArchivableMessage['attachments']): Promise<void> {
    let budget = ATTACHMENT_MAX_BYTES;
    let ordinal = 0;
    for (const a of atts || []) {
      const bytes = Buffer.isBuffer(a?.content) ? a!.content as Buffer : Buffer.from(String(a?.content ?? ''), 'utf8');
      const keep = bytes.length <= budget;
      if (keep) budget -= bytes.length;
      /* ---- THE ROW ID IS MINTED HERE, NOT BY THE DATABASE --------------------
       *
       * Because the bytes are SEALED under it. `sealBlob`'s AAD binds a file's
       * ciphertext to (council, table, column, row id), which is what stops one
       * attachment's bytes being swapped for another's inside a stolen backup —
       * so the id has to be known before the INSERT rather than returned by it.
       * `gen_random_uuid()` on the column would have meant INSERT … RETURNING,
       * then seal, then UPDATE: three statements and a window in which the row
       * holds plaintext. One statement, one id, no window.
       *
       * `randomUUID` is node:crypto, which is the standard library; nothing new
       * is depended on. The column keeps its DEFAULT for any other writer. */
      const rowId = randomUUID();
      /* SEALED ON THE WAY IN, exactly as every other stored file in this product
       * is. These bytes are a resident's statement of account and their tax
       * invoice: measured by volume they are the same kind of holding as the
       * photographs, and they became part of the encryption sweep's territory the
       * moment this column was added to storage/attachment-columns.ts. `sealBlob`
       * returns the buffer UNCHANGED when ATTACHMENT_ENCRYPTION is off, which is
       * the default, so a council that has not turned it on stores exactly what it
       * stored before and the sweep has nothing to convert. */
      const stored = keep
        ? sealBlob(bytes, { council, table: 'property.sent_message_attachment', column: 'content', rowKey: rowId })
        : null;
      await this.tenant.query(council,
        `INSERT INTO property.sent_message_attachment
           (id, sent_message_id, ordinal, filename, content_type, byte_length, sha256, cid, content, omitted_reason)
         VALUES ($10,$1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [sentMessageId, ordinal++, a?.filename || null, a?.contentType || null, bytes.length,
         createHash('sha256').update(bytes).digest(), a?.cid || null,
         stored,
         keep ? null
           : `Only the details of this attachment were kept. It was ${bytes.length.toLocaleString('en-AU')} bytes, and this `
             + `message's attachments went over the ${ATTACHMENT_MAX_BYTES.toLocaleString('en-AU')}-byte archive limit. `
             + `The file itself was sent and is not held here.`, rowId]);
    }
  }

  /* =========================================================================
   * READING
   * ======================================================================= */

  /**
   * The archived message, for the staff screen.
   *
   * `deliveryStatus` comes back on the SAME row rather than from a second call,
   * and that is the point of the join. "Queued", "failed", "withheld" and
   * "delivered" are four different answers a resident will ask about, and read
   * from two screens they can disagree — one saying the email is on file and the
   * other saying it never went. Here the copy and the outcome are one read.
   *
   * The body is returned as a string and rendered by the staff app inside
   * `<iframe sandbox="">`. See CommunicationsPanel.tsx for the threat that
   * justifies.
   */
  async forCommunication(council: string, communicationId: string, user?: any) {
    const [row] = await this.tenant.query<any>(council, `
      SELECT m.id, m.channel, m.provider, m.outcome, m.error,
             m.subject, m.from_name AS "fromName", m.from_email AS "fromEmail",
             m.to_address AS "toAddress", m.message_id AS "messageId",
             m.event_key AS "eventKey", m.template_name AS "templateName",
             m.template_updated_at AS "templateUpdatedAt",
             m.fidelity, m.attempted_at AS "attemptedAt", m.sent_at AS "sentAt",
             m.disposed_at AS "disposedAt",
             h.content AS "html", h.byte_length AS "htmlBytes",
             t.content AS "text", t.byte_length AS "textBytes",
             c.kind, c.direction, c.occurred_at AS "occurredAt",
             d.status AS "deliveryStatus", d.error AS "deliveryError",
             d.sent_at AS "deliverySentAt", d.channel AS "deliveryChannel",
             ${EFFECTIVE_MARKING} AS "bodyPermission"
        FROM property.communication c
        JOIN property.sent_message m ON m.id = c.sent_message_id
        LEFT JOIN property.sent_message_part h ON h.id = m.html_part_id
        LEFT JOIN property.sent_message_part t ON t.id = m.text_part_id
        LEFT JOIN property.notification_delivery d ON d.id = c.notification_delivery_id
        LEFT JOIN property.notification_message nm ON nm.id = d.message_id
       WHERE c.id = $1`, [communicationId]);
    if (!row) {
      /* Said as a sentence rather than a bare 404, because the commonest reason
         by far is not a missing row: it is an email this council sent before this
         build existed, and the officer's conclusion would otherwise be that the
         screen is broken. */
      throw new NotFoundException(
        'There is no stored copy of this message. Emails sent before this version of iConciergeCRM '
        + 'recorded only what the notice said, not the message itself, and a communication logged '
        + 'by hand has no sent copy at all.');
    }
    const attachments = await this.tenant.query<any>(council, `
      SELECT id, ordinal, filename, content_type AS "contentType", byte_length AS "byteLength",
             encode(sha256, 'hex') AS "sha256", cid,
             (content IS NOT NULL) AS "held", omitted_reason AS "omittedReason"
        FROM property.sent_message_attachment
       WHERE sent_message_id = $1
       ORDER BY ordinal`, [row.id]);
    /* ---- AND WHETHER THIS READER MAY READ WHAT IT SAID ---------------------
     *
     * The marking is DERIVED from the communication this copy hangs off, with the
     * one expression the timeline uses, and is stored nowhere on the archive
     * itself. This method is the only read of property.sent_message and its FROM
     * clause starts at property.communication: the sent copy is the CONTENT of a
     * timeline row, so its gate is that row's gate and cannot be anything else.
     * See communications/body-marking.ts and migration 0280 for why a third
     * stored copy was refused.
     *
     * THE WORDS AND ONLY THE WORDS. `html` and `text` are the message; who it was
     * sent to and from, the subject, the dates, the transport's own Message-ID,
     * the delivery outcome, the failure reason, the fidelity note and the
     * attachment MANIFEST all stand, because a refusal that also took those away
     * would stop an officer answering "did we write to her, and did it arrive?",
     * which is a different question from "what did it say".
     *
     * THE ATTACHMENT BYTES GO WITH THE BODY. Nothing this product sends today
     * attaches a file to a marked notice — the hardship decision has no
     * attachment — but `notifyCustomer` takes attachments and a generated
     * statement travelling with a marked notice would be the same disclosure in a
     * file rather than in a sentence. So a withheld message's attachments are
     * listed, with their names, types, sizes and checksums, and are not openable;
     * `attachment()` below refuses them server-side as well, because a button the
     * screen does not draw is not a permission check. `withheldReason` is a
     * separate field from `omittedReason` on purpose: "we are not showing you
     * this" and "this is no longer held" are different answers and a screen that
     * conflates them tells an officer the council has lost a file it still has. */
    const marking = row.bodyPermission ?? null;
    /* Scaffolding for the decision below and nothing any screen asked for, so it
       does not travel. What travels is the answer, in the same two fields the
       notifications register sends, so the staff app reads a flag off the row
       rather than working an entitlement out in the browser. */
    delete row.bodyPermission;
    const withheld = !mayReadCommunicationBody(user, marking);
    const note = withheld ? bodyWithheldNote(marking as string, 'sentCopy') : null;
    return {
      ...row,
      ...(withheld ? { html: null, text: null, htmlBytes: null, textBytes: null } : {}),
      bodyWithheld: withheld,
      bodyWithheldNote: note,
      /* The honest sentence about what this IS. Sent with the message rather than
         written into the screen, so a fidelity that ever stops being 'parts'
         cannot leave the screen claiming the old one. */
      fidelityNote: FIDELITY_NOTE[row.fidelity] || null,
      attachments: attachments.map((a) => ({ ...a, withheldReason: withheld ? note : null })),
    };
  }

  /** One attachment's bytes, for a download. Scoped through the communication row
   *  so the caller can only reach an attachment of a message it may already read. */
  async attachment(council: string, communicationId: string, attachmentId: string, user?: any) {
    const [row] = await this.tenant.query<any>(council, `
      SELECT a.id, a.filename, a.content_type AS "contentType", a.content, a.omitted_reason AS "omittedReason",
             ${EFFECTIVE_MARKING} AS "bodyPermission"
        FROM property.sent_message_attachment a
        JOIN property.communication c ON c.sent_message_id = a.sent_message_id
        ${MARKING_JOINS}
       WHERE c.id = $1 AND a.id = $2`, [communicationId, attachmentId]);
    if (!row) throw new NotFoundException('That attachment is not part of this message.');
    /* THE SAME GATE AS THE BODY, SERVER-SIDE. The screen does not draw a download
       button for a withheld message's attachments, and that is not a permission
       check: this route takes an id and a browser can ask for one. A file that
       travelled with a marked notice is the same disclosure as the notice in a
       different container — a generated statement of account rather than a
       sentence — so it is refused on the same marking, with the same sentence, so
       an officer is told the same thing wherever they meet it.
       FORBIDDEN and not NOT FOUND: the attachment exists, the council holds it,
       and pretending otherwise would send an officer looking for a file that is
       demonstrably on the message beside it. */
    if (!mayReadCommunicationBody(user, row.bodyPermission)) {
      throw new ForbiddenException(bodyWithheldNote(String(row.bodyPermission), 'sentCopy'));
    }
    if (!row.content) {
      throw new NotFoundException(row.omittedReason
        || 'The bytes of this attachment are no longer held. Its details are still on the message.');
    }
    /* FOLLOWS THE BYTES, NOT THE SETTING. `openBlob` returns an unsealed buffer
       untouched — which is every attachment archived before encryption was turned
       on, and every attachment in a council that never turns it on — and decrypts
       a sealed one, or raises the one error that says the file is intact and the
       key is missing. The AAD is the row's own identity, so a sealed attachment
       cannot be served as a different attachment. */
    const plain = openBlob(row.content as Buffer,
      { council, table: 'property.sent_message_attachment', column: 'content', rowKey: String(row.id) }) as Buffer;
    return { filename: row.filename || 'attachment', contentType: row.contentType || 'application/octet-stream', content: plain };
  }

  /* =========================================================================
   * RETENTION
   * ======================================================================= */

  /**
   * The archive retention, run once per council per maintenance tick.
   *
   * THREE BOUNDED PASSES, in this order and for these reasons:
   *
   *   1. Messages past the horizon are DISPOSED OF, not deleted: the subject, the
   *      recipient address, the sender and the link to the body all go, and the
   *      stub stays so the screen can say what happened rather than nothing.
   *   2. The attachment bytes of a disposed message. A separate statement rather
   *      than a cascade, because the MANIFEST survives disposal — a council still
   *      has to be able to say that a statement of account was attached, and what
   *      its checksum was.
   *   3. Bodies nothing points at any more. This is the pass that actually
   *      reclaims the storage, and it runs LAST for a reason: one body is shared
   *      by every message that sent those words, so it is only reclaimable once
   *      the last of them has been disposed of. It also cleans up a body whose
   *      message row never got written at all — see the note on transactions at
   *      the top of this file — which is why it does not test the horizon itself.
   *      The one-hour floor is what keeps it from deleting a body that was
   *      inserted seconds ago and whose message row is being written right now.
   *
   * BOUNDED, like every other sweep on this timer. The first tick after an
   * upgrade on an old database would otherwise be one enormous DELETE holding a
   * lock for minutes on a background timer nobody is watching.
   */
  async sweep(council: string): Promise<{ messagesDisposed: number; partsReclaimed: number }> {
    if (!(RETENTION_DAYS > 0)) return { messagesDisposed: 0, partsReclaimed: 0 };
    const days = String(RETENTION_DAYS);

    const disposed = await this.tenant.query<any>(council, `
      UPDATE property.sent_message m
         SET subject = NULL, to_address = NULL, from_name = NULL, from_email = NULL,
             error = NULL, message_id = NULL, template_name = NULL,
             html_part_id = NULL, text_part_id = NULL, disposed_at = now()
       WHERE m.id IN (
         SELECT q.id FROM property.sent_message q
          WHERE q.disposed_at IS NULL
            AND q.attempted_at < now() - ($1 || ' days')::interval
          ORDER BY q.attempted_at LIMIT $2)
      RETURNING m.id`, [days, SWEEP_BATCH]);

    await this.tenant.query(council, `
      UPDATE property.sent_message_attachment a
         SET content = NULL,
             omitted_reason = COALESCE(a.omitted_reason,
               'The file was disposed of with the message under the archive retention. Its name, type, size and checksum are kept.')
       WHERE a.content IS NOT NULL
         AND a.sent_message_id IN (SELECT id FROM property.sent_message WHERE disposed_at IS NOT NULL)`);

    const reclaimed = await this.tenant.query<any>(council, `
      DELETE FROM property.sent_message_part p
       WHERE p.id IN (
         SELECT q.id FROM property.sent_message_part q
          WHERE q.last_seen_at < now() - interval '1 hour'
            AND NOT EXISTS (SELECT 1 FROM property.sent_message m
                             WHERE m.html_part_id = q.id OR m.text_part_id = q.id)
          ORDER BY q.last_seen_at LIMIT $1)
      RETURNING p.id`, [SWEEP_BATCH]);

    return { messagesDisposed: disposed.length, partsReclaimed: reclaimed.length };
  }
}

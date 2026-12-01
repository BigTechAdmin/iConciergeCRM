import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { EFFECTIVE_MARKING, redactCommunicationBody } from './body-marking';

const ENTITIES = new Set(['customer', 'property']);
const KINDS = new Set(['note', 'phone', 'email', 'sms', 'letter', 'meeting', 'notice']);
const DIRS = new Set(['inbound', 'outbound', 'internal']);

/** Communications / notes log shared by the customer and property modules. */
@Injectable()
export class CommunicationsService {
  constructor(private readonly tenant: TenantService) {}

  /* ===========================================================================
   * THE MARKING, ON A TIMELINE ROW — WHERE IT LIVES AND WHY THE READ ASKS TWICE.
   *
   * The full argument is in migration 0280. The short of it:
   *
   * A hardship decision notice's body is the officer's own reason, which is the
   * household's financial circumstances. Migration 0278 marked it on the NOTICE
   * so the staff notifications register would stop showing it to a reader without
   * `rates.hardship_read`. The same sentence is written into
   * `property.communication.body` twice more — once by the SMS channel
   * (NotificationsService.sendSms writes the text of the message as the body of a
   * timeline entry, which is the whole of what that channel does in this build)
   * and once by the email channel (`logOutboundEmail` below, whose transcript is
   * the plain-text alternative part, and the fan-out always supplies one). This
   * screen opens on `customers.view`. That is a different door onto the same
   * disclosure, held by a different population.
   *
   * SO THE READ TAKES THE STRONGER OF TWO ANSWERS:
   *
   *   c.body_permission    written when the row was written, copied from the
   *                        notification_message the send belongs to.
   *   nm.body_permission   the same fact, reached live through the delivery this
   *                        entry was written for.
   *
   * NEITHER ALONE. The column reaches rows the join cannot — the second customer
   * on a shared mailbox (the delivery id is unique, so it goes on at most one of
   * the rows `logOutboundEmail` writes for one address) and a row that has
   * outlived the delivery it came from, which is explicitly allowed: the timeline
   * entry is the record of what the resident was sent and there is deliberately
   * no foreign key. The join reaches rows the column cannot — everything written
   * before migration 0280, and anything a future delivery path forgets to mark.
   * A disagreement between them therefore fails towards withholding.
   *
   * That is also the honest limit of it. An UNMARKED row with no delivery link —
   * a note an officer typed, a portal submission, a module writing its own
   * timeline entry — is read on the module permission exactly as it always was.
   * The narrowing claimed here is for machine-written rows and nothing else.
   * ========================================================================= */
  async list(council: string, entity: string, recordId: string, user?: any) {
    if (!ENTITIES.has(entity)) throw new BadRequestException('Unknown entity');
    /* `hasSentCopy` and the delivery outcome come back ON THE ROW, not from a
       second call per entry.
       An officer scanning a timeline is looking for two things at once: which of
       these can I open and read as the resident got it, and did any of them fail.
       Read from two places those answers can disagree — a timeline saying an
       email went out beside a deliveries screen saying it was never sent — so
       they are one query. `deliveryStatus` is NULL for everything a person logged
       by hand and for every email older than migration 0276, and the screen says
       so rather than drawing a chip that means nothing. */
    const rows = await this.tenant.query<any>(council,
      `SELECT c.id, c.kind, c.direction, c.subject, c.body,
              c.occurred_at AS "occurredAt", c.created_at AS "createdAt",
              u.display_name AS "createdBy",
              (c.sent_message_id IS NOT NULL) AS "hasSentCopy",
              m.outcome AS "sendOutcome", m.disposed_at AS "sentCopyDisposedAt",
              d.status AS "deliveryStatus", d.error AS "deliveryError",
              ${EFFECTIVE_MARKING} AS "bodyPermission"
         FROM property.communication c
         LEFT JOIN platform.app_user u ON u.id = c.created_by
         LEFT JOIN property.sent_message m ON m.id = c.sent_message_id
         LEFT JOIN property.notification_delivery d ON d.id = c.notification_delivery_id
         LEFT JOIN property.notification_message nm ON nm.id = d.message_id
        WHERE c.entity_code=$1 AND c.record_id=$2
        ORDER BY c.occurred_at DESC, c.created_at DESC`,
      [entity, recordId]);
    return rows.map((r) => redactCommunicationBody(r, user, 'timeline'));
  }

  async create(council: string, userId: string | null, dto: any) {
    const entity = String(dto.entityCode || '');
    if (!ENTITIES.has(entity)) throw new BadRequestException('Unknown entity');
    if (!dto.recordId) throw new BadRequestException('recordId is required');
    const kind = KINDS.has(dto.kind) ? dto.kind : 'note';
    const direction = DIRS.has(dto.direction) ? dto.direction : 'internal';
    if (!(dto.subject || dto.body)) throw new BadRequestException('Add a subject or a note');
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6, COALESCE($7::timestamptz, now()), $8)
         RETURNING id`,
        [entity, dto.recordId, kind, direction, dto.subject || null, dto.body || null, dto.occurredAt || null, userId]);
      return { id: r.rows[0].id };
    });
  }

  /**
   * Auto-capture an outbound email as a communication against every active
   * customer whose email matches the recipient. Best-effort: it never throws,
   * so a logging problem can't stop the email itself from being sent.
   *
   * ---- WHAT `body` IS, AND WHAT IT IS NOT -----------------------------------
   *
   * A TRANSCRIPT, and it is still worth having: it is what the timeline shows at
   * a glance, it is searchable text, and it outlives the archive retention. What
   * it is NOT is the message. It is the plain-text alternative part where the
   * sender supplied one — most senders do not — and otherwise the sentence
   * "Email “<subject>” sent to <address>.", cut at 4,000 characters either way.
   * For years that was the whole of what a council kept, which is how an officer
   * came to be reading a paraphrase down the telephone while the resident read
   * the message itself.
   *
   * `sentMessageId` is the fix, and it arrives from `EmailService.send` rather
   * than being looked up here: the archive is written at the one point where the
   * final bytes exist, and this method's job is only to put the resident's own
   * file beside it. A NULL there means an email sent by a build older than
   * migration 0276, an SMS, or a communication somebody logged by hand — and the
   * screen says which rather than showing an empty panel.
   */
  async logOutboundEmail(
    council: string,
    userId: string | null,
    msg: { to: string; subject?: string; text?: string; html?: string },
    extra?: {
      kind?: string; body?: string; sentMessageId?: string | null;
      /** The notification delivery this email copy IS, where it came from the
       *  fan-out. See the note on the INSERT below. */
      notificationDeliveryId?: string | null;
      notificationCustomerId?: string | null;
    },
  ): Promise<{ logged: number }> {
    try {
      const to = String(msg.to || '').trim();
      if (!to || !to.includes('@')) return { logged: 0 };
      /* ---- AND WHETHER THESE WORDS ARE MORE THAN THESE WORDS ---------------
       *
       * Resolved from the notice this email is a delivery of, on the SAME round
       * trip as the recipients, because there is no second question to ask: the
       * subquery is uncorrelated, is evaluated once, and short-circuits to NULL
       * for the great majority of emails, which are not deliveries of anything.
       * It is a primary-key hop when it does run, on the send path rather than on
       * any read, and an email send is an SMTP conversation either way.
       *
       * RESOLVED HERE RATHER THAN PASSED IN, deliberately. `EmailService.send` is
       * the one door every email in the product leaves through and it already
       * carries the delivery id; making the marking a further thing each caller
       * remembers to pass is a thing a caller will one day not pass, and the row
       * it lands on is the one the read's join cannot reach (below). The delivery
       * id is enough to know, so this asks.
       *
       * APPLIED TO EVERY ROW WRITTEN FOR THIS EMAIL, which is the point. The
       * delivery id can go on at most one of them — see the note on the INSERT —
       * so a household with two customers on one mailbox gets one linked row and
       * one unlinked one, carrying the identical body. Marking only the linked
       * one would withhold the wording on one timeline and print it on the other,
       * which is not a redaction. See migration 0280. */
      const custs = await this.tenant.query<{ id: string; marking: string | null }>(council,
        `SELECT c.id,
                (SELECT m.body_permission
                   FROM property.notification_delivery d
                   JOIN property.notification_message m ON m.id = d.message_id
                  WHERE d.id = $2::uuid) AS marking
           FROM property.customer c
          WHERE lower(c.email::text)=lower($1) AND c.is_active`,
        [to, extra?.notificationDeliveryId || null]);
      if (!custs.length) return { logged: 0 };
      const marking = custs[0].marking || null;
      const kind = KINDS.has(extra?.kind as any) ? (extra!.kind as string) : 'email';
      const body = (extra?.body || (msg.text || '').trim() || `Email “${msg.subject || ''}” sent to ${to}.`).slice(0, 4000);
      let n = 0;
      await this.tenant.withUser(council, userId, async (c) => {
        for (const cu of custs) {
          /* ---- WHY THE DELIVERY ID GOES ON AT MOST ONE OF THESE ROWS -------
           *
           * The SMS side of the fan-out has carried `notification_delivery_id`
           * since 0255, and the email side never did — so the one channel whose
           * outcome a resident actually queries ("you said you emailed me")
           * produced a timeline entry with no link to the delivery row that says
           * whether it arrived. Two screens, two answers, no way to line them up.
           *
           * It is attached to the row for the customer THE DELIVERY BELONGS TO
           * and to no other, because `uq_communication_notification_delivery` is
           * unique and this method writes one row per customer sharing the
           * address. Two people in a household on one mailbox would otherwise
           * make the second INSERT violate that index, the catch below would
           * swallow it, and NEITHER of them would get a timeline entry — a
           * strictly worse outcome than the gap this fixes.
           *
           * ON CONFLICT DO NOTHING for the same reason the SMS insert has it: the
           * job queue is at-least-once, so a notify.send job reclaimed between
           * this INSERT and the status UPDATE runs it again, and the resident must
           * not find they were emailed twice about one thing. */
          const deliveryId = extra?.notificationDeliveryId
            && extra?.notificationCustomerId
            && cu.id === extra.notificationCustomerId ? extra.notificationDeliveryId : null;
          await c.query(
            `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by, sent_message_id, notification_delivery_id, body_permission)
             VALUES ('customer', $1, $2, 'outbound', $3, $4, now(), $5, $6, $7, $8)
             ON CONFLICT (notification_delivery_id) WHERE notification_delivery_id IS NOT NULL DO NOTHING`,
            [cu.id, kind, msg.subject || 'Email', body, userId, extra?.sentMessageId || null, deliveryId, marking]);
          n++;
        }
      });
      return { logged: n };
    } catch {
      return { logged: 0 };
    }
  }

  async remove(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      await c.query(`DELETE FROM property.communication WHERE id=$1`, [id]);
      return { deleted: id };
    });
  }

  /** The entity_code a communication belongs to (used to permission-gate delete). */
  async entityOf(council: string, id: string): Promise<string> {
    const r = await this.tenant.query<{ entity_code: string }>(council, `SELECT entity_code FROM property.communication WHERE id=$1`, [id]);
    return r[0]?.entity_code || '';
  }
}

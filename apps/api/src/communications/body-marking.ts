import { bodyWithheldNote, mayReadMessageBody, type WithheldSurface } from '../notifications/message-sensitivity';

/* =============================================================================
 * IS THE WORDING OF THIS TIMELINE ENTRY MORE THAN THE ENTRY?
 *
 * ========================== WHAT THIS EXISTS TO STOP =========================
 *
 * Deciding a rates hardship application writes the officer's own reason into the
 * notice the resident receives, because a refusal with no reason is the thing
 * people ring the council about. `rates.hardship_read` governs that reason
 * everywhere the rates module puts it, and migration 0278 closed the door the
 * notice REGISTER left open — the body of the notice, readable on
 * `notifications.view` alone.
 *
 * The same sentence is written into `property.communication.body` by both
 * channels the fan-out delivers on:
 *
 *   • SMS.   NotificationsService.sendSms writes the text of the message onto the
 *            customer's timeline as the body of a communication row. In this
 *            build that IS the send — there is no gateway — so the reason is
 *            there in full.
 *   • EMAIL. CommunicationsService.logOutboundEmail writes a transcript row per
 *            customer whose address matches the recipient. Its body is the
 *            plain-text alternative part, and the fan-out always supplies one:
 *            "<title>\n\n<body>\n\n— <council>".
 *
 * And the words are in the SENT COPY as well, in property.sent_message_part,
 * reached only through a communication row.
 *
 * The customer timeline opens on `customers.view`; a property's opens on
 * `property.view` (ENTITY_MODULE in communications.controller.ts). Neither
 * carries a rates permission of any kind. So the disclosure closed on the notice
 * register was open on the one screen an officer opens most, to the population
 * that answers the telephone.
 *
 * ===================== WHERE THE MARKING LIVES, AND WHY ======================
 *
 * ON THE ROW, AND ALSO THROUGH THE LINK. Both, and the read below takes whichever
 * of them says withhold. The reasoning in full is in migration 0280; the short of
 * it is that each half reaches rows the other cannot.
 *
 *   `c.body_permission`   Written when the row is written, copied from the
 *                         notification_message this send belongs to — a value
 *                         that message CAPTURED at send time (0278), not a fresh
 *                         look-up in the events table, so the two copies cannot
 *                         come to disagree because a table was edited between
 *                         them. It reaches the second customer on a shared
 *                         mailbox, whose row cannot carry the delivery id
 *                         (uq_communication_notification_delivery is unique, so
 *                         it goes on at most one of the rows written for one
 *                         address), and it reaches a row that has outlived its
 *                         delivery — which is explicitly allowed, since the
 *                         timeline entry is the record of what the resident was
 *                         sent and there is deliberately no foreign key.
 *
 *   `nm.body_permission`  The same fact, reached live through the delivery. It
 *                         costs the writer nothing and therefore cannot be
 *                         forgotten: it holds for every row written before 0280
 *                         existed, and for any future delivery path that inserts
 *                         a timeline row without setting the column.
 *
 * THE ARCHIVE GETS NEITHER, and that is the third decision. There is exactly one
 * read of property.sent_message — SentMessageService.forCommunication — and its
 * FROM clause starts at property.communication. The sent copy is the CONTENT of a
 * timeline row; nothing reaches it except through one, and the attachment
 * download is scoped through the same row for the same reason. So it derives the
 * marking from the communication with the same expression and stores no third
 * copy: a third copy would be a third thing to write, a third thing to backfill
 * and a third thing to disagree with the other two, and it would protect a reader
 * who does not exist. One fact in three places is how two of them drift.
 *
 * ========================= WHAT IS WITHHELD, EXACTLY =========================
 *
 * ONLY THE WORDS. The whole of the rest of the row stands: who it went to, which
 * channel, when, who logged it, whether it was delivered, whether it failed and
 * why, whether a sent copy exists — and the SUBJECT, which for a notice is its
 * title ("Hardship application not approved"). That is the FACT of an application
 * and its outcome, which is precisely the tier rates/hardship-access.ts keeps on
 * `rates.view` so a counter officer can see that an arrangement is or is not in
 * place. An officer looking at a resident's file needs to see that the council
 * wrote to them on the 14th, and that is not the same as reading what it said.
 *
 * AND NOT FROM THE RESIDENT. No portal route reads property.communication — the
 * portal writes three kinds of row into it and reads none — and no portal route
 * reaches the sent-copy archive. The resident reads the decision in full, in
 * their own app, through NotificationsService.inbox, scoped to their own
 * customer_id. They wrote the circumstances and they received the decision.
 * ===========================================================================*/

/**
 * The marking that governs a communication row's body, as SQL.
 *
 * Named once because three reads use it and a fourth will: the timeline list, the
 * sent copy, and the attachment download. Two of them spelled differently is two
 * answers to one question, on two screens showing the same message.
 *
 * It assumes the reading query has joined `property.communication c` to
 * `property.notification_delivery d` (on c.notification_delivery_id) and on to
 * `property.notification_message nm` (on d.message_id), both LEFT — every read
 * that wants this already joins the first of those for the delivery outcome, so
 * what this actually costs is one further LEFT JOIN by primary key on rows that
 * are already in hand.
 */
export const EFFECTIVE_MARKING = 'COALESCE(c.body_permission, nm.body_permission)';

/** The two joins EFFECTIVE_MARKING needs, for a read that does not have them. */
export const MARKING_JOINS =
  'LEFT JOIN property.notification_delivery d ON d.id = c.notification_delivery_id '
  + 'LEFT JOIN property.notification_message nm ON nm.id = d.message_id';

/** What a redacted row carries in place of its wording. */
export interface WithheldBody {
  bodyWithheld?: boolean;
  bodyWithheldNote?: string | null;
}

/**
 * Take the wording off a row this reader may not read it on, and say so in place
 * of it.
 *
 * Applied in TypeScript on the way out rather than as a CASE in the SELECT, for
 * the two reasons NotificationsService.redactBody gives: the sentence that
 * replaces the body is written once, beside the table that decides the marking,
 * and the rule about who holds a permission is `hasPermission` and lives in one
 * place. A timeline is tens of rows and a sent copy is one, so this is a loop
 * over a page.
 *
 * `bodyPermission` is scaffolding for this decision and not something any screen
 * asked for, so it does not travel. What travels is the answer — the same shape
 * the notifications register sends, so the staff app reads a flag off the row
 * rather than computing an entitlement in the browser.
 */
export function redactCommunicationBody<T extends { body?: string | null; bodyPermission?: string | null }>(
  row: T, user: any, surface: WithheldSurface,
): T & WithheldBody {
  const marking = row?.bodyPermission ?? null;
  delete (row as any).bodyPermission;
  if (!row || mayReadMessageBody(user?.permissions, marking)) return row;
  (row as any).body = null;
  (row as any).bodyWithheld = true;
  (row as any).bodyWithheldNote = bodyWithheldNote(marking as string, surface);
  return row;
}

/** May this reader read the wording behind this (already resolved) marking? */
export function mayReadCommunicationBody(user: any, marking: string | null | undefined): boolean {
  return mayReadMessageBody(user?.permissions, marking);
}

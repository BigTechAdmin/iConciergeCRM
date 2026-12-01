import { createHmac, randomBytes } from 'node:crypto';

/* =============================================================================
 * ONE CONFIGURED SECRET, SEPARATE KEYS PER TICKET FAMILY.
 *
 * This product mints two unrelated kinds of signed, short-lived URL credential:
 *
 *   the STAFF DOWNLOAD TICKET (auth.service.ts) — resolves a full staff
 *     principal WITH PERMISSIONS from a query parameter, on any non-public GET.
 *     It exists because a browser download cannot carry a bearer token.
 *
 *   the RESIDENT TICKETS (portal.service.ts, pack-attachment-ticket.ts) — a
 *     photograph on one resident's own record, or one councillor's meeting pack.
 *     They exist for the same reason: an <img> cannot carry a bearer token.
 *
 * Those two must never be interchangeable. A resident holds a resident ticket by
 * design; if one could be presented where a staff download ticket is read, a
 * resident would resolve as an officer with that officer's permissions.
 *
 * ================== WHY THIS FILE EXISTS RATHER THAN A COMMENT ================
 *
 * They were not separate by design. Both families resolved their secret as
 * `PORTAL_PHOTO_TICKET_SECRET || DOWNLOAD_TICKET_SECRET || random`, and the
 * hardened Windows installer generates DOWNLOAD_TICKET_SECRET and never
 * PORTAL_PHOTO_TICKET_SECRET — so in the deployment a council is told to use,
 * the staff key and the resident key were byte-identical.
 *
 * A replay was traced and did not work, for a reason nobody chose: every
 * resident ticket's signed message contains `|`, the staff payload is base64url
 * (which cannot), and a resident ticket presented as a staff one fails a length
 * check before the signature is even compared. That is an ENCODING ACCIDENT. It
 * held, and it is exactly the kind of thing that stops holding when somebody
 * changes a format for an unrelated reason, with nothing anywhere to notice.
 *
 * So the separation is now cryptographic and deliberate: each family gets a key
 * DERIVED from the configured secret under its own domain label, so the two keys
 * cannot be equal however a council fills in its environment file, and a
 * signature from one family cannot verify under the other's key even if the two
 * message formats ever converge.
 *
 * A council still configures ONE secret. Requiring two would mean half of them
 * set one and got a per-process random for the other, which on a multi-node
 * deployment is a ticket that works on the node that minted it and fails on the
 * next — a support call rather than a boundary. One secret in, two keys out.
 *
 * `PORTAL_PHOTO_TICKET_SECRET` is still honoured where it is set, so a council
 * that has already split them by hand keeps its configuration working.
 * ========================================================================== */

/** The one secret a council configures, or a per-process random for a single-node
 *  install that has not configured anything. */
const BASE = process.env.DOWNLOAD_TICKET_SECRET
  || process.env.PORTAL_PHOTO_TICKET_SECRET
  || randomBytes(32).toString('hex');

/** A key that belongs to exactly one ticket family. The label is mixed in, so
 *  two families never share a key and a signature never crosses between them. */
function derive(label: string, base: string): string {
  return createHmac('sha256', `lgerp/ticket/v1/${label}`).update(base).digest('hex');
}

/** Signing key for STAFF download tickets (a staff principal with permissions). */
export const staffDownloadTicketKey = derive('staff-download', BASE);

/** Signing key for RESIDENT tickets: a photograph on their own record, or a
 *  councillor's meeting pack. Honours PORTAL_PHOTO_TICKET_SECRET where a council
 *  has deliberately set a different secret for the resident family. */
export const residentTicketKey = derive('resident-media',
  process.env.PORTAL_PHOTO_TICKET_SECRET || BASE);

/** Signing key for THEME PREVIEW tickets (Styling R5): lets an authorised staff
 *  member see an in-test theme in the resident app before it is published.
 *  Its own family, so a preview ticket can never stand in for a download. */
export const themePreviewTicketKey = derive('theme-preview', BASE);

import { createHmac, timingSafeEqual } from 'node:crypto';
import { residentTicketKey } from '../common/ticket-keys';

/* =============================================================================
 * A SHORT-LIVED, SIGNED LINK TO ONE DOCUMENT ATTACHED TO ONE REPORT.
 *
 * WHY A TICKET EXISTS AT ALL, AND WHAT IT IS NOT.
 *
 * The resident app's web build is a PWA served from its own static origin, and a
 * browser NAVIGATION cannot carry an Authorization header. So a link to a file
 * cannot use the councillor's session token, and the two alternatives are both
 * worse than a ticket:
 *
 *   - fetch the bytes in JavaScript and hand the browser a `blob:` URL. That
 *     puts a closed-session document through the app's own heap and opens it AT
 *     THE APP'S ORIGIN, which is the exact construction
 *     apps/api/src/common/upload-types.ts was written to stop — the sandbox CSP
 *     in `inertFileHeaders` does not travel with a blob navigation. It also puts
 *     the document somewhere the pack screen has promised not to put it.
 *   - put the fortnight-long session token in the URL, where it lands in browser
 *     history, proxy logs and referrer headers.
 *
 * So the same answer the four resident photo routes already reached: a signed
 * path. The rules it is built to are theirs, unchanged (see
 * PortalService.wasteBookingPhotoPath and the note on PortalTicketAllowed):
 *
 *   A TICKET IS IDENTITY, NEVER ENTITLEMENT. It says WHO is asking and nothing
 *   else. It is not authority to read the file, and the handler does not treat it
 *   as any. property.gov_may_read_pack is asked, fresh, on every single request,
 *   about the meeting the attachment's own report belongs to, so a ticket minted
 *   for a member of the Works and Infrastructure Committee stops working the
 *   moment that appointment ends — before it expires, without anybody revoking
 *   anything. THIS IS THE WHOLE REASON THE ENTITLEMENT IS NOT BAKED INTO THE
 *   SIGNATURE, and it must stay that way: a ticket that carried "may read" would
 *   be a cached entitlement, which is the one thing migrations 0269 to 0271 say
 *   this module never has.
 *
 *   IT IS BOUND TO ONE ATTACHMENT. The attachment id is inside what is signed, so
 *   a ticket cannot be moved sideways onto a different document.
 *
 *   IT IS DOMAIN-SEPARATED. `gpa|` is inside the signed payload as well as on the
 *   front of the ticket. The four photo tickets share this secret, and three of
 *   them sign `PREFIX|COUNCIL|customer|id|exp` — an identical construction. What
 *   stops one being replayed at another route is the domain word, not the hope
 *   that two UUIDs never collide; that argument is written out in full on the
 *   waste-booking ticket and this is the fifth application of it.
 *
 * WHY IT SHARES THE PHOTO SECRET. One knob for an operator. A second environment
 * variable is a second thing to set on every instance and a second way for a
 * ticket minted by one node to fail on the next; the domain separation above is
 * what makes sharing the key safe.
 *
 * WHY THE LIFETIME IS ITS OWN KNOB. Because these are not bin photographs. A
 * ticket in a URL is the only part of this design that could be pasted into a
 * chat message, and fifteen minutes of a tender evaluation is a different risk
 * from fifteen minutes of a kerbside pile. The default matches the photo routes
 * so nothing changes for a council that sets nothing, and a council that wants
 * closed-session links to live for two minutes can have that without shortening
 * every thumbnail in the resident app.
 *
 * A NOTE ON THE FIFTEEN MINUTES. The pack screen re-fetches on every focus, so a
 * ticket is minted at the moment the councillor opens the pack and the window
 * covers any real reading of it. When one does expire the download fails rather
 * than silently serving something stale, and the screen says in words that pulling
 * down to refresh is the fix — which is the honest failure, not a dead end.
 * ===========================================================================*/

/** How long a minted link stays presentable. Identity only: see the header. */
const TICKET_SECONDS = Number(process.env.GOV_PACK_TICKET_SECONDS ?? process.env.PORTAL_PHOTO_TICKET_SECONDS ?? 900);

/**
 * The signing key.
 *
 * The same resolution order as PortalService.photoTicketSecret, deliberately, so
 * an operator who has set one of these has set it for everything that mints a
 * signed link. The per-process fallback is correct on one machine and means a
 * ticket minted by one instance fails on another, which is why the two named
 * variables come first and why RUNBOOK tells a multi-instance deployment to set
 * one.
 */
/* Derived under the resident-media domain label, so a councillor's pack ticket
   cannot verify under the STAFF download-ticket key and vice versa. See
   common/ticket-keys.ts. */
const secret = residentTicketKey;

/** What is signed. The domain word is part of it, not only of the ticket. */
function payload(council: string, customerId: string, attachmentId: string, exp: number): string {
  return `gpa|${String(council).toUpperCase()}|${customerId}|${attachmentId}|${exp}`;
}

/**
 * Mint the PATH (not a whole URL) to one attachment for one councillor.
 *
 * A path rather than an absolute URL for the reason apps/mobile/src/api/client.ts
 * spells out on `apiUrl`: the API and the resident PWA are served from different
 * origins, so a relative path from the API has to be joined to the API base by
 * the app. Returning a path keeps that decision in the one place that knows the
 * base, and it is under /api, which is what makes the service worker's refusal to
 * cache (apps/mobile/pwa/sw.js) apply to it.
 */
export function mintPackAttachmentPath(council: string, customerId: string, attachmentId: string): string {
  const exp = Math.floor(Date.now() / 1000) + TICKET_SECONDS;
  const sig = createHmac('sha256', secret).update(payload(council, customerId, attachmentId, exp)).digest('base64url');
  return `/api/portal/councillor/attachments/${attachmentId}?t=gpa.${exp}.${customerId}.${sig}`;
}

/**
 * Verify a ticket → the customer it was minted for, or null.
 *
 * Returning the customer and nothing else is the point: the caller still has to
 * ask property.gov_may_read_pack about that customer, and it does.
 */
export function verifyPackAttachmentTicket(council: string, attachmentId: string, ticket: string): string | null {
  const parts = String(ticket || '').split('.');
  if (parts.length !== 4 || parts[0] !== 'gpa') return null;
  const [, expStr, customerId, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return null;
  if (!customerId) return null;
  const expected = createHmac('sha256', secret).update(payload(council, customerId, attachmentId, exp)).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return customerId;
}

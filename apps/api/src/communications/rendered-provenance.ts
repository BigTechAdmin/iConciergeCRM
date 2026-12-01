import { createHash } from 'node:crypto';
import { TtlCache } from '../common/ttl-cache';

/* =============================================================================
 * WHICH WORDING PRODUCED THIS BODY.
 *
 * The archive (see sent-message.service.ts) is written in EmailService.send,
 * because that is the ONE door every email in this product goes out of. But
 * EmailService is handed a finished string: by the time the bytes exist, nothing
 * in that method knows whether they came from a council's own message template,
 * from the code's built-in wording, or from a certificate's covering note.
 *
 * ---- WHY THIS IS NOT AN ARGUMENT ON send() ---------------------------------
 *
 * Because an argument is a thing a caller has to remember, and there are eleven
 * callers. The whole reason the archive lives in `send` rather than in each
 * sender is that a dozen callers each remembering to archive is a dozen chances
 * for one to forget, and the one that forgets is the one somebody asks about.
 * Adding `opts.template` would have put exactly that defect back, one level
 * down: every screen would show the message, and the four senders nobody
 * remembered would show it with no idea what wrote it.
 *
 * So the RENDERER records it, once, in the one method that renders
 * (`MessageTemplateService.renderWith`), against the exact bytes it produced.
 * `send` looks the bytes up. Neither side has to be taught about the other and a
 * new sender gets provenance for free.
 *
 * ---- WHY A CACHE AND NOT A COLUMN ------------------------------------------
 *
 * There is no row to hang it on yet: the render happens, then the branding is
 * applied, then the gate is checked, then the transport is called, and only then
 * does an archive row exist to write it into. A short-lived in-process note is
 * the whole of the distance between those two points.
 *
 * Keyed on the SHA-256 of the rendered HTML rather than the HTML, so the map
 * holds 32 bytes per entry instead of three kilobytes. The same hash is computed
 * again a moment later to content-address the body, so this costs one extra
 * digest of a 3 kB string — measured at 0.014 ms.
 *
 * ---- WHAT A MISS MEANS, AND WHY A MISS IS FINE -----------------------------
 *
 * Nothing important. The subject, the sender, the recipients, the body and the
 * attachments are all archived unconditionally, from the message itself; this is
 * the one field that is a courtesy. It legitimately misses in two cases:
 *
 *   • the wording did not come from a template at all (most emails today), and
 *   • the body was rendered in one process and sent from another after a queue
 *     hop (`EmailService.sendQueued` carries the finished HTML through the job
 *     table, so the worker that sends it never saw the render).
 *
 * In both cases the archive stores NULL, which is the honest answer. It never
 * stores a guess, and it is never the reason a body is not kept.
 *
 * TTL and size are deliberately small. A render that has not been sent within
 * ten minutes is not about to be, and 500 entries is more distinct bodies than
 * one request can produce — a fan-out re-renders the same wording per recipient,
 * which is the SAME key each time, so a broadcast to forty thousand residents
 * occupies one slot per distinct body and not forty thousand.
 * ===========================================================================*/

export type RenderedProvenance = {
  templateId: string | null;
  templateName: string | null;
  /** Message templates are edited IN PLACE, so the id alone does not say which
   *  words were merged. This is the version. */
  templateUpdatedAt: string | null;
  eventKey: string | null;
};

const PROVENANCE_TTL_MS = 10 * 60 * 1000;
const cache = new TtlCache<RenderedProvenance>(500);

/** The key both sides agree on: the SHA-256 of the body, lower-case hex. */
export function bodyFingerprint(html: string | null | undefined): string {
  return createHash('sha256').update(Buffer.from(String(html ?? ''), 'utf8')).digest('hex');
}

/** Called by the renderer, with the bytes it just produced. Never throws: a
 *  provenance note that could not be written must not stop a notice going out. */
export function noteRendered(html: string, p: RenderedProvenance): void {
  try { cache.set(bodyFingerprint(html), p, PROVENANCE_TTL_MS); } catch { /* a courtesy, not a record */ }
}

/** Called by the archive. Null when nothing rendered these exact bytes in this
 *  process in the last ten minutes. */
export function provenanceOf(html: string | null | undefined, fingerprint?: string): RenderedProvenance | null {
  try { return cache.get(fingerprint ?? bodyFingerprint(html)) ?? null; } catch { return null; }
}

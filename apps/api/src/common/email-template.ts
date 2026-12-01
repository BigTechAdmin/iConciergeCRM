import { BrandTokens } from './brand';

/* =============================================================================
 * The one email this product sends.
 *
 * ---- WHAT WAS WRONG ---------------------------------------------------------
 * There were five house styles, and none of them knew it. `notifications`
 * rendered a card with a coloured band; `waste`, `venue` and `appointments` each
 * hand-rolled a bare <div> with an <h2> and their own inline greys; `kb` wrapped
 * articles in the ABANDONED legacy purple, which no part of either app has used
 * for a year. A resident who books a venue, then reports a pothole, then is
 * emailed a knowledge article gets three emails that do not look like they came
 * from the same council — and when a council chooses their own colour, four of
 * the five would have gone on being the supplier's.
 *
 * ---- THE GREY ---------------------------------------------------------------
 * Three of those senders used #6b7280 as a text colour. That value is on the
 * banned list db/residentmoduletest.js enforces for the staff app, because it
 * measures below 4.5:1 as small text — but nothing has ever enforced it in the
 * API, so it survived here, in the one place where the reader has no zoom
 * control, no dark-mode toggle and is often on a phone in daylight. MUT below is
 * the audited token: the same #5f6672 brand.ts checks the brand tints against.
 *
 * ---- WHY REAL HEX, NOT var() ------------------------------------------------
 * An email client is not a browser. Gmail strips <style> blocks, Outlook renders
 * through Word, and a CSS custom property resolves to nothing in both — the
 * property is dropped and the text paints in the client's default colour, which
 * on a dark-mode client is white on white. So every colour here is written out
 * as a literal, inline, per email, derived per council at send time. That is the
 * entire reason BrandService exists on the server side.
 * ===========================================================================*/

/** The audited muted-text token — the same one brandChecks measures against. */
export const MUT = '#5f6672';
/** Body ink and the two neutrals the card is built from. */
export const INK = '#1f2430';
const PAGE = '#f4f6f6';
const LINE = '#e6e8ec';

const FONT = '-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif';

export function esc(v: any): string {
  return String(v ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[ch]);
}

/**
 * The council's crest.
 *
 * `src` is ALWAYS local to the message: either `cid:<content-id>`, pointing at
 * an attachment travelling inside it, or a `data:` URI for the staff preview,
 * which is rendered in an iframe where a cid cannot resolve. It is never an
 * http URL and there is no code path that would make one. See migration 0260:
 * this product is not reachable from the internet, so a linked image would be
 * broken for every resident, and an externally fetched one is a read receipt
 * nobody asked for.
 */
export type EmailLogo = { src: string; height: number; alt: string };

/** How to reach a person. Every field optional; an empty one is left out, not
 *  printed as a blank line. */
export type EmailContact = {
  name?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  web?: string | null;
  extra?: string | null;
  /** The labelled links at the very bottom: the council's Facebook page, "View
   *  on a map", the payments portal. Rendered as WORDS. See migration 0262 for
   *  why there are no icons here and never will be. */
  links?: Array<{ label: string; url: string }> | null;
};

export type EmailParts = {
  /** The heading in the coloured band. Plain text — escaped here. */
  title: string;
  /** The small uppercase line above it (a category, a reference). Optional. */
  eyebrow?: string | null;
  /**
   * The body. HTML, and the caller owns its safety — `kb` sanitises a council's
   * rich text before it gets here, and the resident notification path escapes
   * plain text into it. Nothing is escaped at this layer, because half the
   * callers legitimately send markup.
   */
  bodyHtml: string;
  /** Label/value detail rows, rendered as a small table. Values are escaped. */
  rows?: Array<[string, string]> | null;
  /** The closing line under the rule. Plain text — escaped here. */
  footer?: string | null;
  /** The council's crest, above the band. Left out, the band stands alone,
   *  which is what every email in this product looked like before 0260. */
  logo?: EmailLogo | null;
  /** The council's contact details, under the closing line. */
  contact?: EmailContact | null;
  /** false draws a plain white card with no coloured band. For a council whose
   *  crest is the whole of its branding. */
  band?: boolean;
};

/**
 * Render a council-branded email.
 *
 * Deliberately: no web fonts, no external stylesheet and no tracking pixel.
 *
 * ONE image is now allowed, and only one: the council's own crest, and only as
 * an attachment EMBEDDED in the message that the HTML points at with `cid:`.
 * Nothing here ever fetches anything from a server at open time. The original
 * rule said "no images" and it was protecting two things - a notice that has to
 * render where images are blocked, and a resident who should not be silently
 * told-on when they open their mail. Both survive: the coloured band still
 * carries the subject and the crest carries `alt` text, so a client that blocks
 * it shows a branded email with the council's name where the picture would be,
 * and nothing leaves the reader's machine either way.
 *
 * Tables and inline styles because that is what mail clients actually support,
 * not because it is nice.
 */
export function brandedEmail(t: BrandTokens, p: EmailParts): string {
  const rows = (p.rows || []).filter(Boolean);
  const table = rows.length
    ? `<table role="presentation" style="border-collapse:collapse;font-size:14px;margin:14px 0 4px">`
      + rows.map(([k, v]) =>
        `<tr><td style="padding:3px 14px 3px 0;color:${MUT};vertical-align:top">${esc(k)}</td>`
        + `<td style="padding:3px 0;color:${INK}">${esc(v)}</td></tr>`).join('')
      + `</table>`
    : '';
  /* THE CREST, on white above the band.
     `height` is set as an ATTRIBUTE as well as in the style, because Outlook
     renders through Word and reads the attribute; width is left to the client
     so a wide crest is not squashed. `display:block` kills the descender gap
     that otherwise shows as a hairline under the image in several clients. */
  const logo = p.logo
    ? `<div style="background:#ffffff;padding:18px 22px 14px;text-align:center">`
      + `<img src="${esc(p.logo.src)}" alt="${esc(p.logo.alt)}" height="${Number(p.logo.height) || 44}"`
      + ` style="height:${Number(p.logo.height) || 44}px;width:auto;display:block;margin:0 auto;border:0">`
      + `</div>`
    : '';

  const band = p.band === false ? '' :
    `<div style="background:${t.brand};color:${t.brandOn};padding:18px 22px">`
    + (p.eyebrow ? `<div style="font-size:12px;letter-spacing:.6px;text-transform:uppercase;opacity:.85">${esc(p.eyebrow)}</div>` : '')
    + `<div style="font-size:19px;font-weight:700;margin-top:${p.eyebrow ? '4px' : '0'}">${esc(p.title)}</div>`
    + `</div>`;

  /* HOW TO REACH A PERSON.
     A line that did not resolve is left out rather than printed empty, the same
     rule the detail table above keeps. The phone number and the email address
     are real links: a resident reading this on a phone should be able to ring
     the council by touching the number, not by copying it out. */
  const c = p.contact;
  const bits: string[] = [];
  if (c) {
    if (c.name) bits.push(`<div style="color:${INK};font-weight:700">${esc(c.name)}</div>`);
    if (c.address) bits.push(`<div>${esc(c.address)}</div>`);
    const line: string[] = [];
    if (c.phone) line.push(`<a href="tel:${esc(String(c.phone).replace(/[^+0-9]/g, ''))}" style="color:${t.brand};text-decoration:none">${esc(c.phone)}</a>`);
    if (c.email) line.push(`<a href="mailto:${esc(c.email)}" style="color:${t.brand};text-decoration:none">${esc(c.email)}</a>`);
    if (c.web) {
      const href = /^https?:\/\//i.test(String(c.web)) ? String(c.web) : `https://${c.web}`;
      line.push(`<a href="${esc(href)}" style="color:${t.brand};text-decoration:none">${esc(String(c.web).replace(/^https?:\/\//i, ''))}</a>`);
    }
    /* A template literal, not a quoted string: the separator carries MUT, and
       written in quotes it would have printed the three characters ${ M U T }
       into the middle of every council's footer. */
    const sep = `<span style="color:${MUT}"> &nbsp;&middot;&nbsp; </span>`;
    if (line.length) bits.push(`<div style="margin-top:2px">${line.join(sep)}</div>`);
    if (c.extra) bits.push(`<div style="margin-top:6px">${esc(c.extra)}</div>`);
    /* The links, as words on their own line.
       `http` and `https` ONLY, re-checked here even though the save path
       already refuses anything else: this function renders letterheads from a
       column, and a column is not a promise. A `javascript:` href in an email
       a council asked a resident to tap is the one thing in this file worth
       checking twice. Anything that does not pass is dropped silently rather
       than printed as inert text, because a broken link in a council footer is
       worse than no link. */
    const links = (c.links || []).filter((l) => l && l.label && /^https?:\/\//i.test(String(l.url)));
    if (links.length) {
      bits.push(`<div style="margin-top:8px">`
        + links.map((l) => `<a href="${esc(l.url)}" style="color:${t.brand};text-decoration:none">${esc(l.label)}</a>`).join(sep)
        + `</div>`);
    }
  }
  const contact = bits.length
    ? `<div style="padding:14px 22px 18px;border-top:1px solid ${LINE};color:${MUT};font-size:12px;line-height:1.55">${bits.join('')}</div>`
    : '';

  return `<!doctype html><html lang="en-AU"><body style="margin:0;padding:24px;background:${PAGE};font-family:${FONT};color:${INK}">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid ${LINE}">
    ${logo}${band}
    <div style="padding:22px;font-size:15px;line-height:1.55;color:${INK}">${p.bodyHtml}${table}</div>
    ${p.footer ? `<div style="padding:16px 22px;border-top:1px solid ${LINE};color:${MUT};font-size:12px;line-height:1.5">${esc(p.footer)}</div>` : ''}
    ${contact}
  </div>
</body></html>`;
}

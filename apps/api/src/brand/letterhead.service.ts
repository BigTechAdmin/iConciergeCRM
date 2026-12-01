import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { BrandService } from './brand.service';
import { CacheService, CACHE_NS, CACHE_TTL } from '../common/cache.service';
import { brandedEmail, type EmailContact, type EmailLogo, type EmailParts } from '../common/email-template';

/* =============================================================================
 * THE COUNCIL'S LETTERHEAD - the crest at the top and the contact block at the
 * bottom of every email it sends.
 *
 * ONE PLACE, and that is the point. Every email in this product already goes
 * through `brandedEmail`, so a letterhead assembled here reaches all of them -
 * the resident notices, the certificates, the letters, the receipts and the
 * knowledge base articles - without a single send site knowing it exists.
 *
 * ========================= THE CREST IS AN ATTACHMENT ========================
 *
 * `logoAttachment()` returns the BYTES, to be attached to the message with a
 * Content-ID that the HTML points at. Not a URL. See migration 0260: this
 * product is never reachable from the internet, so a linked image is a broken
 * image for every resident, and an externally fetched one is a read receipt
 * nobody asked for.
 *
 * The bytes are the council's existing logo - the one uploaded once for the
 * sign-in panel and the rate notices - so there is no second image to keep in
 * step, and a council that changes its crest changes it everywhere at once.
 *
 * ================================ CACHED =====================================
 *
 * Read on every outbound email, changed when an administrator edits a settings
 * screen. Cached with the brand, under the brand's own namespace, so the
 * existing `BrandService.invalidate` clears the crest at the same moment it
 * clears the colour - which matters, because a council that uploads a new logo
 * and sends itself a test must see the new one.
 * ===========================================================================*/

export type Letterhead = {
  headerStyle: 'band' | 'logo' | 'none';
  logoHeight: number;
  footerEnabled: boolean;
  footerName: string | null;
  footerAddress: string | null;
  footerPhone: string | null;
  footerEmail: string | null;
  footerWeb: string | null;
  footerExtra: string | null;
  /** The labelled links at the very bottom: the Facebook page, "View on a map",
   *  the payments portal. Words, never icons - see migration 0262. */
  footerLinks: Array<{ label: string; url: string }>;
};

/** What the renderer needs, already decided: whether to draw the band, the
 *  crest to point at, and the contact block. */
export type LetterheadParts = {
  band: boolean;
  logo: EmailLogo | null;
  contact: EmailContact | null;
  /** The bytes to attach when `logo` is set. Empty otherwise. */
  attachments: Array<{ filename: string; content: Buffer; contentType: string; cid: string }>;
};

/** The Content-ID the HTML and the attachment agree on. Fixed rather than
 *  random: one image, one message, and a stable value is one less thing that
 *  can differ between the preview and the send. */
export const LOGO_CID = 'lgerp-council-logo';

const DEFAULTS: Letterhead = {
  headerStyle: 'band', logoHeight: 44, footerEnabled: false,
  footerName: null, footerAddress: null, footerPhone: null,
  footerEmail: null, footerWeb: null, footerExtra: null, footerLinks: [],
};

@Injectable()
export class LetterheadService {
  constructor(
    private readonly tenant: TenantService,
    private readonly brand: BrandService,
    private readonly cache: CacheService,
  ) {}

  /** The stored settings, or the shipped defaults. Never throws: an email that
   *  fails because the letterhead could not be read would be a notice lost to
   *  decoration. */
  async get(council: string): Promise<Letterhead> {
    try {
      /* CACHE_NS.COUNCIL, the SAME namespace BrandService.get uses, so the
         existing `invalidate` clears the letterhead and the colour together. A
         namespace of its own would have been a second thing to remember to
         bump, and the moment it was forgotten a council would upload a new
         crest and keep sending the old one. */
      return await this.cache.wrap<Letterhead>(council, CACHE_NS.COUNCIL, 'letterhead', CACHE_TTL.council, async () => {
        const [r] = await this.tenant.query<any>(council, `
          SELECT header_style AS "headerStyle", logo_height AS "logoHeight",
                 footer_enabled AS "footerEnabled", footer_name AS "footerName",
                 footer_address AS "footerAddress", footer_phone AS "footerPhone",
                 footer_email AS "footerEmail", footer_web AS "footerWeb",
                 footer_extra AS "footerExtra", footer_links AS "footerLinks"
            FROM platform.email_letterhead WHERE id = 1`);
        return r ? { ...DEFAULTS, ...r } : DEFAULTS;
      });
    } catch { return DEFAULTS; }
  }

  async save(council: string, userId: string | null, body: any): Promise<Letterhead> {
    const style = String(body?.headerStyle ?? 'band');
    if (!['band', 'logo', 'none'].includes(style)) {
      throw new BadRequestException('Choose how the top of the email looks: the coloured band, your logo, or neither.');
    }
    const height = Number(body?.logoHeight ?? 44);
    if (!Number.isFinite(height) || height < 16 || height > 160) {
      /* Said in a sentence rather than left to the CHECK constraint, and said
         in terms of what it does rather than what the number is. */
      throw new BadRequestException('The logo height has to be between 16 and 160 pixels — smaller is unreadable, larger pushes the message off the first screen of a phone.');
    }
    const email = String(body?.footerEmail ?? '').trim();
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      throw new BadRequestException('That contact email address does not look like an address. It becomes a link every resident can tap, so it has to be right.');
    }
    const txt = (v: any, max = 400) => {
      const t = String(v ?? '').replace(/\s+$/g, '').trim();
      return t ? t.slice(0, max) : null;
    };
    /* THE LINKS.
       Cleaned here rather than trusted, because the CHECK constraint would
       refuse the whole save with a message nobody can act on, and because half
       the bad entries are not malice but a council officer pasting
       "www.facebook.com/ourcouncil" out of a browser. A missing scheme is
       repaired; a scheme that is not http or https is refused in a sentence,
       because `javascript:` in a link a resident is invited to tap is not a
       typo to fix quietly. A row with only one half filled in is dropped
       rather than rejected: an empty pair at the end of a list is somebody who
       pressed "Add a link" and changed their mind. */
    const rawLinks = Array.isArray(body?.footerLinks) ? body.footerLinks : [];
    const links: Array<{ label: string; url: string }> = [];
    for (const l of rawLinks) {
      const label = txt(l?.label, 40);
      let url = String(l?.url ?? '').trim();
      if (!label && !url) continue;
      if (!label || !url) {
        throw new BadRequestException('Each link at the bottom of your emails needs both a name and a web address. Remove the empty one, or fill in the other half.');
      }
      if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url;
      if (!/^https?:\/\//i.test(url)) {
        throw new BadRequestException(`"${label}" has to be an ordinary web address starting with http:// or https://. Residents tap these from their mail app.`);
      }
      links.push({ label, url: url.slice(0, 300) });
    }
    if (links.length > 8) {
      throw new BadRequestException('Eight links is the most that fits at the bottom of an email read on a phone. Anything longer belongs on a page of your website.');
    }

    await this.tenant.withUser(council, userId, (c) => c.query(`
      UPDATE platform.email_letterhead
         SET header_style = $1, logo_height = $2, footer_enabled = $3,
             footer_name = $4, footer_address = $5, footer_phone = $6,
             footer_email = $7, footer_web = $8, footer_extra = $9,
             footer_links = $10::jsonb, updated_by = $11
       WHERE id = 1`,
      [style, Math.round(height), body?.footerEnabled === true,
       txt(body?.footerName, 160), txt(body?.footerAddress, 300), txt(body?.footerPhone, 60),
       email || null, txt(body?.footerWeb, 200), txt(body?.footerExtra, 600),
       JSON.stringify(links), userId]));
    await this.brand.invalidate(council);   // the crest lives in the brand cache
    return this.get(council);
  }

  /**
   * Everything `brandedEmail` needs, plus the bytes to attach.
   *
   * Never throws. A council with no logo uploaded, a database that has not
   * reached migration 0260, an unreadable image: every one of them comes back
   * as the email this product sent before any of this existed, which is the
   * same rule message templates keep. Decoration must not be able to stop a
   * notice going out.
   */
  async parts(council: string, opts: { inline?: boolean } = {}): Promise<LetterheadParts> {
    const bare: LetterheadParts = { band: true, logo: null, contact: null, attachments: [] };
    let cfg: Letterhead;
    try { cfg = await this.get(council); } catch { return bare; }

    const out: LetterheadParts = { band: cfg.headerStyle !== 'none', logo: null, contact: null, attachments: [] };

    if (cfg.headerStyle === 'logo') {
      try {
        const bytes = await this.brand.logoBytes(council);
        if (bytes?.data?.length) {
          const name = await this.councilName(council);
          /* `inline` is the STAFF PREVIEW, which renders in an iframe where a
             cid resolves to nothing - the officer checking their letterhead
             would see a broken image and conclude it was broken. A data URI is
             still local to the document, so the preview fetches nothing either.
             It is never used for a real send: mail clients treat a large data
             URI inconsistently and several drop it, which is the whole reason
             the sent copy is an attachment. */
          out.logo = {
            src: opts.inline
              ? `data:${bytes.contentType};base64,${bytes.data.toString('base64')}`
              : `cid:${LOGO_CID}`,
            height: cfg.logoHeight, alt: name,
          };
          out.attachments.push({
            filename: `logo.${(bytes.contentType.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '')}`,
            content: bytes.data, contentType: bytes.contentType, cid: LOGO_CID,
          });
        }
        /* NO LOGO UPLOADED AND 'logo' CHOSEN: the band is drawn anyway rather
           than leaving a white space where a crest was meant to be. The screen
           says this will happen; the send does not need to punish anybody for
           it. */
        if (!out.logo) out.band = true;
      } catch { out.band = true; }
    }

    if (cfg.footerEnabled) {
      const contact: EmailContact = {
        name: cfg.footerName || (await this.councilName(council)),
        address: cfg.footerAddress, phone: cfg.footerPhone,
        email: cfg.footerEmail, web: cfg.footerWeb, extra: cfg.footerExtra,
        links: Array.isArray(cfg.footerLinks) ? cfg.footerLinks : [],
      };
      /* Switched on but entirely empty would draw a rule with nothing under it.
         The name alone is not a contact block worth a horizontal rule either,
         so at least one way of actually reaching somebody has to be present. */
      if (contact.address || contact.phone || contact.email || contact.web || contact.extra) out.contact = contact;
    }
    return out;
  }

  /**
   * Render a council-branded email WITH its letterhead.
   *
   * This is the entry point every sender should use. `brandedEmail` is still
   * the renderer and still takes no decisions; this fetches the council's
   * colour and its letterhead and hands both to it, so no send site has to know
   * that a letterhead exists at all.
   *
   * The attachment is NOT returned, on purpose. EmailService attaches the crest
   * itself when it sees the message referring to it, so there is no way to
   * render a logo and forget to send it - see the note there.
   */
  async render(council: string, parts: Omit<EmailParts, 'logo' | 'contact' | 'band'>,
               opts: { inline?: boolean } = {}): Promise<string> {
    const [tokens, lh] = await Promise.all([this.brand.tokens(council), this.parts(council, opts)]);
    return brandedEmail(tokens, { ...parts, logo: lh.logo, contact: lh.contact, band: lh.band });
  }

  /** The crest, ready to attach. Null when this council has none, or has not
   *  asked for one in its emails. */
  async logoAttachment(council: string): Promise<{ filename: string; content: Buffer; contentType: string; cid: string } | null> {
    try { return (await this.parts(council)).attachments[0] ?? null; } catch { return null; }
  }

  private async councilName(council: string): Promise<string> {
    try {
      const [r] = await this.tenant.query<any>(council,
        `SELECT name FROM platform.council ORDER BY created_at LIMIT 1`);
      return r?.name || 'Your council';
    } catch { return 'Your council'; }
  }
}

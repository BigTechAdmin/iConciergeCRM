import { BadRequestException, Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { CacheService, CACHE_NS, CACHE_TTL } from '../common/cache.service';
import { BrandTokens, DEFAULT_BRAND, brandChecks, correctBrand, deriveBrand, parseHex } from '../common/brand';
import { identifyImage, SUPPORTED_IMAGE_LABELS } from '../common/image-magic';

/* =============================================================================
 * The council's brand, on the SERVER side.
 *
 * ---- WHY THE API NEEDS ITS OWN COPY OF THIS ---------------------------------
 * The two front ends resolve the brand in the browser: serve.cjs hands the page
 * one colour, brand.ts derives the nine tokens, and the app paints. The API
 * cannot do that, because the API does not paint — it PRINTS. A rate notice, a
 * s10.7 certificate, a remittance advice, a rates statement and every automated
 * email are server-rendered HTML that lands in a PDF, a printer tray or a mail
 * client. There is no `:root` for a CSS variable to resolve against; a var() in
 * an emailed table header is a property Outlook drops on the floor.
 *
 * So the server has to emit REAL HEX, and it has to be this council's hex. That
 * is the whole job of this service: read the one colour the council chose, run
 * it through the same brand.ts every other tree uses, and hand the renderers
 * nine literal colours.
 *
 * ---- WHERE THE COLOUR LIVES -------------------------------------------------
 * `platform.council.settings->'brand'`, beside `settings->'email'` and
 * `settings->'rates'` — the same blob, read the same way, and cached the same
 * way. It is written by the Brand tab of Administration → Council Identity (see
 * `save` below). Shape:
 *
 *     { "colour": "#003b5c", "shortName": "Riverina", "logo": "logo.png" }
 *
 * The council's NAME is not in there: it already has a home of its own in
 * `platform.council.name`, owned by the Identity tab of the same screen, and it
 * is printed on legal documents. A second copy inside a decorative settings blob
 * is how a council ends up with two different names on two different notices.
 * The SHORT name is here rather than beside it because it is not a legal name at
 * all — nothing prints it; it exists so a 240px menu and a home-screen icon
 * label have something that fits.
 *
 * ---- THIS IS THE SOURCE OF TRUTH --------------------------------------------
 * It did not used to be. `brand.json` beside each static server was the only
 * thing a council could edit, and it branded the two FRONT ENDS only — so a
 * council who set their colour there got branded apps and rate notices,
 * certificates and emails still in the supplier's teal, silently, until
 * something came off a printer. Two independent sources of truth, and nothing in
 * the product could write either one.
 *
 * Now there is one. This row is it; `brand.json` is the FALLBACK both static
 * servers use when they cannot reach the API (see brand-source.cjs, which is the
 * single place the precedence is written down). That ordering is the only one
 * that can be right: this is the only participant that can be WRITTEN from a
 * screen, and the only one all three trees can read.
 *
 * ---- CACHING ----------------------------------------------------------------
 * Every printed document and every queued email would otherwise cost one extra
 * SELECT on platform.council. It is read through CacheService's COUNCIL
 * namespace — the one that exists for exactly this table — so a brand change
 * propagates to other instances through `platform.cache_signal` within the poll
 * interval, and the worst case is a few seconds of the previous colour on a
 * notice rather than a stale value that never clears. `bump()` on save makes the
 * local copy immediate.
 *
 * ---- FIRST PAINT IS NOT OUR JOB ---------------------------------------------
 * Read the note on BrandController before making anything depend on the HTTP
 * endpoint below at start-up. The resident sign-in screen is the most
 * brand-visible screen in the product and it is, by definition, SIGNED OUT — it
 * gets its colour from /lgerp-config.js, never from here. What changed is where
 * /lgerp-config.js gets ITS answer: the static server asks this endpoint once at
 * start-up and then in the background, never on the page's critical path.
 * ===========================================================================*/

/** What the Brand tab stores under `settings->'brand'`. */
export type StoredBrand = {
  /** The colour a council typed, exactly as typed. May be unreadable. */
  colour?: string;
  /** A shorter form of the name, for a narrow menu and an app icon label. */
  shortName?: string;
  /** The line at the foot of the staff menu (11 November): a copyright or any
   *  short notice the council wants there. Unset means the product's own. */
  copyright?: string;
  /** false hides "Powered by iConciergeCRM" under the copyright (Changes v3).
   *  Unset means shown. */
  poweredBy?: boolean;
  /** A file name only — never a path. The brand.json-style fallback logo,
   *  resolved by whichever STATIC server serves it. An uploaded logo does not
   *  live here; it lives in platform.council_logo. */
  logo?: string;
};

/** An uploaded logo, without its bytes. */
export type CouncilLogo = {
  fileName: string;
  contentType: string;
  byteSize: number;
  version: number;
  checksum: string;
  updatedAt: string | null;
};

export type CouncilBrand = {
  /** The colour actually used, after the readability correction. */
  colour: string;
  /** What the council typed, when that differs from `colour`. */
  requested: string | null;
  /** True when the readability gate darkened their colour. */
  corrected: boolean;
  /**
   * True when this council has actually CHOSEN a colour.
   *
   * `colour` is never empty — an unset brand is the shipped teal — so without
   * this flag a caller cannot tell "this council chose #0b5e56" from "this
   * council has chosen nothing". The static servers need exactly that
   * distinction: an unset brand must NOT override a colour someone put in
   * brand.json, or making the database the source of truth would silently
   * un-brand every council that had used the file.
   */
  set: boolean;
  /** Why the colour was moved, in a sentence, or null. */
  note: string | null;
  /** The nine derived tokens — real hex, ready to be written into HTML. */
  tokens: BrandTokens;
  /** The council's legal name, from `platform.council.name`. */
  councilName: string;
  /** The short form, or null when the council has not given one. */
  shortName: string | null;
  /** The council's own line for the foot of the staff menu, or null. */
  copyright: string | null;
  /** Whether the menu foot shows "Powered by iConciergeCRM". */
  poweredBy: boolean;
  /** The fallback logo file name, when one is configured. */
  logo: string | null;
  /** The path an uploaded logo is served from, version-stamped, or null. */
  logoUrl: string | null;
  /** Metadata about the uploaded logo, for the screen. Never the bytes. */
  logoFile: CouncilLogo | null;
};

/**
 * One megabyte.
 *
 * A logo is not a photo. It is drawn at perhaps 200px on a sign-in panel and in
 * the header of a rate notice, it is fetched on the FIRST paint of a signed-out
 * page a resident may be opening on mobile data, and it is read out of a bytea
 * column on a council PC. A megabyte is already several times a generous PNG of
 * a council crest, and it is deliberately an order of magnitude under the 8 MB a
 * resident photo may be and the 15 MB a hardship document may be — those are
 * evidence, this is decoration.
 */
export const MAX_LOGO_BYTES = 1024 * 1024;

@Injectable()
export class BrandService {
  constructor(
    private readonly tenant: TenantService,
    private readonly cache: CacheService,
  ) {}

  /**
   * The council's brand, cached.
   *
   * Never throws. A database that is down, mid-migration, or has no council row
   * yet must not turn "print this notice" into a 500 — the document still has to
   * come out, and it comes out in the product's own teal. A brand is the one
   * thing in a rate notice that can safely be wrong for ten seconds.
   */
  async get(council: string): Promise<CouncilBrand> {
    return this.cache.wrap<CouncilBrand>(council, CACHE_NS.COUNCIL, 'brand', CACHE_TTL.council, async () => {
      let stored: StoredBrand | null = null;
      let name: string | null = null;
      try {
        const rows = await this.tenant.query<{ name: string | null; brand: StoredBrand | null }>(
          council, `SELECT name, settings->'brand' AS brand FROM platform.council LIMIT 1`);
        stored = rows[0]?.brand || null;
        name = rows[0]?.name || null;
      } catch { /* the shipped teal, and a document that still prints */ }
      // Its OWN try/catch, and its own statement: platform.council_logo arrives
      // in migration 0201, and a database that has not reached it yet must still
      // get its colour rather than losing the whole brand to a missing table.
      let logoFile: CouncilLogo | null = null;
      try { logoFile = await this.logoMeta(council); } catch { logoFile = null; }
      return this.build(stored, name, logoFile, council);
    });
  }

  /** Just the nine tokens — what a renderer actually wants. */
  async tokens(council: string): Promise<BrandTokens> {
    return (await this.get(council)).tokens;
  }

  /**
   * Forget the cached brand here and on every other instance.
   *
   * Called by whatever writes `settings->'brand'`. Exposed rather than left to
   * the TTL because a council officer who changes their colour and prints a
   * notice to check it must see the new colour on that notice, not the old one
   * for the next thirty seconds — that is the exact moment they conclude the
   * feature does not work.
   */
  async invalidate(council: string): Promise<void> {
    await this.cache.bump(council, CACHE_NS.COUNCIL);
  }

  // =========================================================================
  //  Writing it — the half that did not exist
  // =========================================================================
  /**
   * Save the council's colour and short name.
   *
   * Audited by hand, exactly as the contact block on the neighbouring Identity
   * tab is and for the same reason: this lives inside `settings`, which the
   * trigger from migration 0200 deliberately redacts because the same blob holds
   * the sealed mail password and the Google Maps key. So the fields this tab
   * owns file their own row, carrying only those fields and only their old and
   * new values.
   *
   * The colour is stored EXACTLY AS TYPED, not as corrected. A council that
   * types #f0a500 and is shown the darker amber we will actually paint has not
   * agreed to have their record rewritten — and storing the corrected value
   * would mean a later release that improved the correction could never
   * re-derive from what they actually chose.
   */
  async save(council: string, userId: string | null, body: any): Promise<CouncilBrand> {
    const rawColour = typeof body?.colour === 'string' ? body.colour.trim()
      : typeof body?.color === 'string' ? body.color.trim() : '';
    // Blank is a legitimate value and means "use the product's own colour" —
    // that is how a council undoes a brand they no longer want.
    let colour = '';
    if (rawColour) {
      if (!parseHex(rawColour)) {
        throw new BadRequestException(
          `"${rawColour}" is not a colour. Use a six-digit hex value such as #0b5e56 — the form your designer or your style guide will already have.`);
      }
      colour = (rawColour.startsWith('#') ? rawColour : '#' + rawColour).toLowerCase();
    }

    const shortName = String(body?.shortName ?? '').trim().slice(0, 40);

    const previous: StoredBrand = (await this.storedBrand(council)) || {};
    const next: StoredBrand = { ...previous };
    if (colour) next.colour = colour; else delete next.colour;
    if (shortName) next.shortName = shortName; else delete next.shortName;
    /* Only when the caller sent it: an older screen that saves the colour and the
       short name must not wipe the menu's copyright line it knows nothing about. */
    if (body && Object.prototype.hasOwnProperty.call(body, 'copyright')) {
      const copyright = String(body.copyright ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (copyright) next.copyright = copyright; else delete next.copyright;
    }
    if (body && Object.prototype.hasOwnProperty.call(body, 'poweredBy')) {
      if (body.poweredBy === false) next.poweredBy = false; else delete next.poweredBy;
    }

    const changed = (['colour', 'shortName', 'copyright', 'poweredBy'] as const)
      .filter((k) => (previous[k] ?? null) !== (next[k] ?? null));

    if (changed.length) {
      await this.tenant.withUser(council, userId, async (c) => {
        const row = await c.query(`SELECT id::text AS id FROM platform.council ORDER BY created_at LIMIT 1`);
        const id = row.rows[0]?.id;
        await c.query(
          `UPDATE platform.council
              SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{brand}', $2::jsonb, true),
                  updated_at = now()
            WHERE id = $1`, [id, JSON.stringify(next)]);
        await c.query(
          `INSERT INTO audit.audit_log
             (entity_schema, entity_table, record_id, action, changed_by, old_data, new_data, changed_keys)
           VALUES ('platform','council_brand',$1,'update',$2,$3::jsonb,$4::jsonb,$5::text[])`,
          [
            id, userId,
            JSON.stringify(Object.fromEntries(changed.map((k) => [k, previous[k] ?? null]))),
            JSON.stringify(Object.fromEntries(changed.map((k) => [k, next[k] ?? null]))),
            changed as unknown as string[],
          ]);
      });
      await this.invalidate(council);
    }

    // Returned from a fresh read, so the screen redraws from what is now stored
    // rather than from what it hoped it had stored.
    return this.get(council);
  }

  // =========================================================================
  //  The logo
  // =========================================================================
  /**
   * Store an uploaded logo.
   *
   * The BYTES decide what this is. See image-magic.ts for why that is a stricter
   * rule here than the declared-type allow-list the resident photo path uses:
   * this image is served INLINE, from the API's own origin, to a page with no
   * session, so "the client said it was a PNG" is an attacker's sentence about
   * an attacker's file. SVG is refused outright and the refusal says why, because
   * a council whose logo is an SVG needs to be told what to do rather than left
   * wondering why nothing happened.
   */
  async saveLogo(council: string, userId: string | null, body: any): Promise<CouncilLogo> {
    const b64 = String(body?.dataBase64 || body?.data || '').replace(/^data:[^;]+;base64,/, '');
    if (!b64) throw new BadRequestException('That file had no data in it. Please choose the image again.');
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length) throw new BadRequestException('That file could not be read. Please choose another image.');
    if (buf.length > MAX_LOGO_BYTES) {
      throw new BadRequestException(
        `That image is ${(buf.length / 1024 / 1024).toFixed(1)} MB, and a logo may be at most 1 MB. `
        + 'It is drawn about 200 pixels wide on a sign-in panel and in the corner of a rate notice, so a smaller export will look identical and will still load on a phone.');
    }

    const kind = identifyImage(buf);
    if (!kind) {
      // Named separately, because "not an image" and "an SVG" need different
      // things done about them, and a council officer holding an SVG deserves
      // the sentence that tells them what to do with it.
      const head = buf.toString('latin1', 0, 512).toLowerCase();
      if (head.includes('<svg')) {
        throw new BadRequestException(
          'That is an SVG, and iConciergeCRM does not accept SVG logos. An SVG is not really a picture — it is a document that can contain a script, '
          + 'and this logo is shown on the sign-in page before anyone has signed in, so a script inside it would run for every visitor. '
          + `Export the same logo as a PNG (whatever drew the SVG can) and upload that. ${SUPPORTED_IMAGE_LABELS} are accepted.`);
      }
      throw new BadRequestException(
        `That file is not an image iConciergeCRM can use. Accepted formats are ${SUPPORTED_IMAGE_LABELS}. `
        + 'The check reads the file itself rather than its name, so renaming something to .png will not help — export it as a real image instead.');
    }

    const fileName = String(body?.fileName || body?.filename || `logo.${kind.ext}`)
      .replace(/[\\/]/g, '').trim().slice(0, 120) || `logo.${kind.ext}`;
    const checksum = createHash('sha256').update(buf).digest('hex');

    await this.tenant.withUser(council, userId, async (c) => {
      const row = await c.query(`SELECT id::text AS id FROM platform.council ORDER BY created_at LIMIT 1`);
      const id = row.rows[0]?.id;
      await c.query(
        `INSERT INTO platform.council_logo
           (council_id, file_name, mime_type, byte_size, checksum_sha256, content, version, uploaded_by, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,1,$7, now())
         ON CONFLICT (council_id) DO UPDATE
            SET file_name = EXCLUDED.file_name, mime_type = EXCLUDED.mime_type,
                byte_size = EXCLUDED.byte_size, checksum_sha256 = EXCLUDED.checksum_sha256,
                content = EXCLUDED.content, uploaded_by = EXCLUDED.uploaded_by,
                version = platform.council_logo.version + 1, updated_at = now()`,
        [id, fileName, kind.mime, buf.length, checksum, buf, userId]);
      await c.query(
        `INSERT INTO audit.audit_log
           (entity_schema, entity_table, record_id, action, changed_by, old_data, new_data, changed_keys)
         VALUES ('platform','council_brand',$1,'update',$2,'{}'::jsonb,$3::jsonb,ARRAY['logo']::text[])`,
        [id, userId, JSON.stringify({ logo: fileName, contentType: kind.mime, byteSize: buf.length })]);
    });
    await this.invalidate(council);
    return (await this.logoMeta(council))!;
  }

  /** Remove the uploaded logo. A brand.json fallback, if the council has one,
   *  simply takes over again — which is what makes this safe to offer. */
  async removeLogo(council: string, userId: string | null): Promise<void> {
    await this.tenant.withUser(council, userId, async (c) => {
      const row = await c.query(`SELECT id::text AS id FROM platform.council ORDER BY created_at LIMIT 1`);
      const id = row.rows[0]?.id;
      const del = await c.query(`DELETE FROM platform.council_logo WHERE council_id = $1`, [id]);
      if (del.rowCount) {
        await c.query(
          `INSERT INTO audit.audit_log
             (entity_schema, entity_table, record_id, action, changed_by, old_data, new_data, changed_keys)
           VALUES ('platform','council_brand',$1,'update',$2,'{}'::jsonb,'{"logo":null}'::jsonb,ARRAY['logo']::text[])`,
          [id, userId]);
      }
    });
    await this.invalidate(council);
  }

  /**
   * The logo's BYTES, for the public route that serves them.
   *
   * Not held in CacheService: that namespace carries the small council-level
   * configuration every request touches, and a megabyte of image in it would be
   * kept by every instance for the sake of a handful of fetches a day. The
   * version-stamped URL means the BROWSER caches it instead, which is the right
   * place for it.
   */
  async logoBytes(council: string): Promise<{ data: Buffer; contentType: string; checksum: string; version: number } | null> {
    try {
      const rows = await this.tenant.query<any>(council,
        `SELECT cl.content, cl.mime_type AS "contentType", cl.checksum_sha256 AS checksum, cl.version
           FROM platform.council_logo cl
           JOIN platform.council c ON c.id = cl.council_id
          ORDER BY c.created_at LIMIT 1`);
      const r = rows[0];
      if (!r?.content) return null;
      return { data: Buffer.from(r.content), contentType: String(r.contentType), checksum: String(r.checksum), version: Number(r.version) };
    } catch { return null; }
  }

  /**
   * What a colour would do to the interface, without storing it.
   *
   * The screen runs the identical arithmetic in the browser as the officer
   * types — that is what makes the preview live — so this exists for the
   * contract's sake rather than the screen's: it is the answer an operator, a
   * script or a future client gets when it asks the SERVER what a colour means,
   * and it is the same answer because it comes from the same brand.ts.
   */
  preview(colour: string) {
    const correction = correctBrand(colour);
    const tokens = deriveBrand(correction.hex);
    return { ...correction, tokens, checks: brandChecks(tokens) };
  }

  // ---- internals -----------------------------------------------------------

  private async storedBrand(council: string): Promise<StoredBrand | null> {
    const rows = await this.tenant.query<{ brand: StoredBrand | null }>(council,
      `SELECT settings->'brand' AS brand FROM platform.council ORDER BY created_at LIMIT 1`);
    return rows[0]?.brand || null;
  }

  private async logoMeta(council: string): Promise<CouncilLogo | null> {
    const rows = await this.tenant.query<any>(council,
      `SELECT cl.file_name AS "fileName", cl.mime_type AS "contentType", cl.byte_size::int AS "byteSize",
              cl.version, cl.checksum_sha256 AS checksum, cl.updated_at AS "updatedAt"
         FROM platform.council_logo cl
         JOIN platform.council c ON c.id = cl.council_id
        ORDER BY c.created_at LIMIT 1`);
    const r = rows[0];
    if (!r) return null;
    return {
      fileName: String(r.fileName), contentType: String(r.contentType),
      byteSize: Number(r.byteSize), version: Number(r.version), checksum: String(r.checksum),
      updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
    };
  }

  private build(stored: StoredBrand | null, councilName: string | null, logoFile: CouncilLogo | null, council = ''): CouncilBrand {
    const raw = typeof stored?.colour === 'string' ? stored.colour.trim() : '';
    const set = !!parseHex(raw);
    // An unset brand must NOT go through correctBrand's "that is not a colour"
    // path: it would come back with a note telling the council their blank is
    // invalid. Unset simply means the shipped teal.
    const correction = correctBrand(set ? raw : DEFAULT_BRAND);
    const logo = typeof stored?.logo === 'string' && stored.logo.trim() && !/[\\/]/.test(stored.logo)
      ? stored.logo.trim() : null;
    const shortName = typeof stored?.shortName === 'string' && stored.shortName.trim()
      ? stored.shortName.trim() : null;
    const copyright = typeof stored?.copyright === 'string' && stored.copyright.trim() ? stored.copyright.trim() : null;
    return {
      colour: correction.hex,
      requested: correction.requested,
      corrected: correction.corrected,
      set,
      note: correction.note,
      tokens: deriveBrand(correction.hex),
      councilName: (councilName || '').trim() || 'Council',
      shortName,
      copyright,
      poweredBy: stored?.poweredBy !== false,
      logo,
      // Version-stamped, so a replacement is a NEW url rather than a cache a
      // council cannot clear from their side. Relative, because the two static
      // servers are on different origins from the API and each resolves it
      // against the API base it already knows.
      // `c` names the council: an <img> cannot send the X-Council-Code header,
      // so on a server with more than one council (the live server has BTC and
      // DEMO) a logo link without it could not say whose logo it was, and the
      // image showed broken even on Council Identity (Changes v3, 12 November).
      logoUrl: logoFile ? `/api/brand/logo?v=${logoFile.version}${council ? `&c=${encodeURIComponent(council)}` : ''}` : null,
      logoFile,
    };
  }
}

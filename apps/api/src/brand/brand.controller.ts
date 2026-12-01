import { Controller, Get, NotFoundException, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { Council } from '../common/council.decorator';
import { Public } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { BrandService } from './brand.service';

/**
 * GET /api/brand — the council's colour, name and logo, for anything that has to
 * draw them.
 *
 * ---- WHY IT IS @Public -------------------------------------------------------
 * A brand is the least secret thing a council owns. It is on their letterhead,
 * their bins and their website. Meanwhile every screen that most needs it is a
 * SIGNED-OUT screen: staff sign-in, resident sign-in, resident registration. An
 * authenticated branding endpoint is a branding endpoint that cannot brand the
 * only screens where getting it wrong is visible to the public.
 *
 * That is not hypothetical here. `GET /api/portal/app-config` — the obvious
 * place to have put this — requires a portal token, so a resident staring at the
 * sign-in screen could not have fetched their own council's colour from it.
 *
 * What it returns is therefore deliberately thin: a colour, a name, a file name.
 * No settings blob, no configuration, nothing about email or payments. The
 * council code in the header still scopes it, so a multi-tenant deployment
 * answers per council and never leaks the list.
 *
 * ---- WHAT THIS ENDPOINT MUST NEVER BECOME ------------------------------------
 * It must never be on any app's FIRST-PAINT path.
 *
 * Both front ends already receive the brand from their own static server, in a
 * `<script>` in <head> that runs before the bundle evaluates (see
 * apps/mobile/serve.cjs and apps/web/serve.cjs). That is synchronous, local, and
 * works when the API is down — which on a council PC is every morning for the
 * thirty seconds it takes the API window to boot. Route first paint through an
 * HTTP round trip instead and the resident app opens grey, or opens in the
 * supplier's teal and then repaints, and it does it every single time the API is
 * slower than the page.
 *
 * So this endpoint is for: the staff Brand screen (previewing what is stored),
 * an operator confirming what the API believes the brand to be, the two STATIC
 * SERVERS asking once at start-up and then in the background (see
 * brand-source.cjs — they answer /lgerp-config.js from a cached copy, never from
 * a live call), and any future client that has no static server of its own to
 * inject config — a native build, a kiosk. Not for painting a page that already
 * knows.
 *
 * Both routes here are named in db/securitytest.js's OPEN_BY_DESIGN table with
 * their reasons. That table is the mechanism: a public route that is not in it
 * fails the build.
 */
@Controller('api/brand')
export class BrandController {
  constructor(private readonly brand: BrandService) {}

  /* Generous, but not unlimited: it is a cached read of one row, and the limit
   * exists only so an unauthenticated route cannot be used as a free loop. */
  @Public() @RateLimit({ limit: Number(process.env.BRAND_RATE_LIMIT ?? 240), windowMs: 60_000, scope: 'ip' })
  @Get()
  async get(@Council() council: string) {
    const b = await this.brand.get(council);
    return {
      colour: b.colour,
      requested: b.requested,
      corrected: b.corrected,
      /** Whether the council has actually chosen a colour, as opposed to
       *  happening to be on the shipped teal. The static servers need this to
       *  know whether the database has an opinion worth preferring to their
       *  own brand.json — see brand-source.cjs. */
      set: b.set,
      tokens: b.tokens,
      councilName: b.councilName,
      shortName: b.shortName,
      /** The council's line for the foot of the staff menu, or null. */
      copyright: b.copyright,
      poweredBy: b.poweredBy,
      /** The brand.json-style fallback file name — a name, resolved by whichever
       *  static server serves it. */
      logo: b.logo,
      /** Where an UPLOADED logo is served from, relative to this API, or null.
       *  Version-stamped so a replacement is a new URL. */
      logoUrl: b.logoUrl,
      /** The uploaded logo's name, type, size and date — never its bytes.
       *
       *  Included on the PUBLIC document rather than on a staff-only mirror of
       *  it, and that is a deliberate choice: the Brand screen reads THIS
       *  endpoint, so what a council officer is shown is by construction what
       *  every app and every printed notice will get. A second staff-only read
       *  would be a second answer that could differ from it, which is the exact
       *  class of defect this whole change exists to remove. Nothing here is a
       *  secret — the image itself is served to anonymous callers by design. */
      logoFile: b.logoFile,
    };
  }

  /**
   * GET /api/brand/logo — the uploaded logo's bytes.
   *
   * ---- WHY THIS IS PUBLIC TOO --------------------------------------------
   * It has to be, and for a sharper reason than the JSON above: the two places
   * a logo matters most are the staff sign-in panel and the resident sign-in
   * screen, and both are by definition signed out. An `<img>` cannot carry a
   * bearer token in any case — that is why the resident photo routes needed
   * signed tickets — and a logo has nothing to protect: it is on the council's
   * letterhead, their website and the side of their trucks.
   *
   * ---- HOW IT IS SERVED SAFELY --------------------------------------------
   * The content type is OURS, decided from the file's magic number when it was
   * uploaded (image-magic.ts) and re-stated here, never echoed from what the
   * uploader claimed. `nosniff` then forbids the browser from having a
   * different opinion, and the sandbox CSP makes anything active inert even if
   * both of those were somehow wrong. SVG never reaches storage at all, which
   * is the actual defence — this is the belt to that pair of braces.
   *
   * It is INLINE rather than an attachment, unlike the staff attachment
   * download: an <img> cannot render a downloaded file. That is precisely why
   * the format gate upstream has to be by content and not by declaration.
   *
   * ---- CACHING -------------------------------------------------------------
   * The URL carries ?v=<version>, bumped on every replacement, so the bytes can
   * be cached hard by the browser and a new logo is a new URL. The ETag is the
   * stored sha-256, so a client that already holds these exact bytes is
   * answered 304 even without the version. A council replacing their logo
   * therefore does not have to ask anybody to clear a cache.
   *
   * ---- WHY THIS ONE IS NOT STREAMED ----------------------------------------
   * The other download paths in this product were changed to pipe their bytes
   * rather than read a whole file into the heap, because a 40 MB scanned
   * development application at a hundred concurrent downloads is four gigabytes
   * of Node heap and an out-of-memory kill. None of that argument reaches here,
   * and adding the machinery anyway would be cost with nothing on the other side:
   *
   *   - A logo is at most MAX_LOGO_BYTES, which is 1 MB, enforced at upload. The
   *     realistic figure is a 20 to 60 KB PNG. A hundred at once is single-digit
   *     megabytes of heap, not gigabytes.
   *   - It lives only in `platform.council_logo.content`, a `bytea`. There is no
   *     share and no bucket branch to stream FROM: ATTACHMENT_STORAGE does not
   *     reach this column, so streaming would mean bounding a value node-postgres
   *     hands over in one piece either way.
   *   - It is answered 304 from the ETag for every client that already has it, and
   *     cached for a week besides, so the bytes leave the process about as rarely
   *     as bytes ever do here.
   *
   * If a logo ever moves to the attachment store, this becomes the same shape as
   * the rest and should be changed then, not now.
   */
  @Public() @RateLimit({ limit: Number(process.env.BRAND_LOGO_RATE_LIMIT ?? 240), windowMs: 60_000, scope: 'ip' })
  @Get('logo')
  async logo(@Council() council: string, @Req() req: Request, @Res() res: Response) {
    const l = await this.brand.logoBytes(council);
    // 404 rather than a placeholder image: the front ends already treat "no
    // logo" as "draw the plain header", and answering with a stand-in would put
    // a supplier's mark on a council's sign-in screen.
    if (!l) throw new NotFoundException('This council has not uploaded a logo.');
    const etag = `"${l.checksum}"`;
    if (req.headers['if-none-match'] === etag) { res.status(304).end(); return; }
    res.set({
      'Content-Type': l.contentType,
      'Content-Length': String(l.data.length),
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      ETag: etag,
      // A week, and revalidatable. The ?v= makes a replacement a different URL,
      // so this is only ever caching bytes that cannot have changed.
      'Cache-Control': 'public, max-age=604800, must-revalidate',
      // The static front ends are on a DIFFERENT ORIGIN from the API in the
      // shipped Start.bat shape. An <img> needs no CORS to render, but a
      // canvas, a manifest icon or a fetch does, and this is one image with
      // nothing in it to protect.
      'Access-Control-Allow-Origin': '*',
    });
    res.send(l.data);
  }
}

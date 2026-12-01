/* =============================================================================
 * LGERP — the council's brand, derived from one colour.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 * Every council that buys LGERP wants their own colour on it. Before this file
 * they could not have one: the teal was a compile-time constant in two separate
 * theme files and in four API services, and a council receives a PREBUILT zip
 * with no toolchain and no internet. "Change the brand" meant "rebuild", which
 * for them meant "no". It is the same trap the API address was in, and it has
 * the same shape of answer: resolve it at RUN time, from a channel that already
 * exists.
 *
 * ---- ONE INPUT, EIGHT DERIVED, THE REST FIXED -------------------------------
 * A council picks ONE colour. Everything else is computed from it:
 *
 *     brand        what they chose (luminance-corrected — see below)
 *     brandOn      text that sits ON the brand. Always white, guaranteed.
 *     brandHover   brand x 0.88
 *     brandActive  brand x 0.78
 *     brandLight   the lightest tint of their hue still readable on white
 *     brandWash    brand over white @ 3%     panel fills
 *     brandTint    brand over white @ 6.5%   row hover, banners
 *     brandChip    brand over white @ 8.5%   chips
 *     brandEdge    brand over white @ 12%    hairlines on brand surfaces
 *
 * Everything ELSE in the palette is FIXED and a council cannot touch it. The
 * neutrals (INK, MUT, BD) and the semantic colours (danger red, success green,
 * warning amber) carry two things a council must not be able to break:
 *
 *   - MEANING. Red means "this failed". A council whose brand is red does not
 *     get a product where success is red.
 *   - THE ACCESSIBILITY GUARANTEE. MUT and BD are deliberately darker than they
 *     look like they should be, because the lighter values measured 3.11:1 and
 *     1.23:1 against WCAG minimums of 4.5:1 and 3:1. That reasoning is written
 *     out at the top of apps/web/src/ui.ts, and ACCESSIBILITY.md sells the
 *     result. Let a council recolour those and the audit stops being true.
 *
 * ---- THE LUMINANCE GATE -----------------------------------------------------
 * White text sits on the brand (buttons, the sidebar, the drawer header, the
 * sign-in panel) and the brand sits as text on white (links, segmented buttons,
 * headings). Both need 4.5:1, and both reduce to ONE inequality:
 *
 *     relative luminance of the brand must be <= 0.1833
 *
 * A navy, a maroon, a forest green and a deep blue all pass. A mid orange, a
 * cyan and an amber do not. So `correctBrand` scales the colour towards black
 * in small steps until it clears the bar — MULTIPLYING each channel, which
 * keeps the ratios between them and therefore keeps the hue. A council that
 * types their amber gets an amber they can read text on, not a substituted
 * colour. The screen shows them both swatches and says what happened; nothing
 * is changed silently.
 *
 * The alpha tints are capped at 0.13 for the same reason from the other end: at
 * 0.16, MUT on the resulting fill measures 4.48 and fails.
 *
 * ---- THIS FILE IS COPIED, DELIBERATELY --------------------------------------
 * Three trees need it — the API renders branded emails and rate notices, the
 * staff app renders the UI, the resident app renders itself — and they are
 * built and PACKAGED separately, with their own tsconfigs. A shared package
 * would mean a build-graph change and a fourth vendored tree in the zip, to
 * share 120 lines of pure arithmetic with no dependencies.
 *
 * So the copies at apps/web/src/brand.ts and apps/mobile/src/brand.ts are
 * BYTE-IDENTICAL to this one, and db/residentmoduletest.js fails the build if
 * they ever stop being. Copying is only dangerous when nothing notices drift.
 * ===========================================================================*/

/** The colour the product ships with when a council has not chosen one. */
export const DEFAULT_BRAND = '#0b5e56';

/**
 * The ceiling on the brand's relative luminance.
 *
 * White text on the brand and the brand as text on white both need 4.5:1, and
 * both reduce to lum <= 0.1833. But that is NOT the binding constraint: the
 * sidebar's secondary line is white at 82% opacity over the brand, and that
 * pair fails while solid white still passes. So the gate below darkens until
 * EVERY check in `brandChecks` passes, and this constant is the first of them
 * rather than the whole test. Testing one inequality and calling it compliance
 * is how a product ships an accessibility claim it cannot support.
 */
export const MAX_BRAND_LUMINANCE = 0.1833;

/** Composite alpha above this drops MUT on the resulting fill below 4.5:1. */
export const MAX_TINT_ALPHA = 0.13;

/* =============================================================================
 * THE MUTED-TEXT TOKEN, IN ONE PLACE, BECAUSE IT WAS IN TWO.
 *
 * Every caption, sub-line, file size and helper sentence in this product is
 * "muted grey". The readability gate below has always checked one, and it turned
 * out not to be the one the resident app renders:
 *
 *     brandChecks()          checked  #5f6672   (the STAFF app's MUT)
 *     apps/mobile theme.ts   rendered #646b78   (lighter, and checked by nothing)
 *
 * So the gate reported a pass on a colour no resident ever saw. An audit of the
 * SHIPPED resident bundle measured the real one at 4.451:1 against the document
 * rows on the councillor meeting pack — under the 4.5:1 small-text threshold,
 * and under it on every brand-tinted surface in that app rather than only there.
 *
 * Two things follow. The token lives HERE, in the file all three trees share, so
 * a theme cannot quietly render a different grey from the one that was checked.
 * And the value is chosen against the WORST brand a council could get past the
 * gate, not against the supplier's teal: brandEdge is the brand at 12% over
 * white, so the darkest admissible brandEdge is near #e0e0e0, and this token
 * clears 4.5:1 there (4.66), on white (6.13) and on the app background (5.65).
 *
 * The old value's own comment in theme.ts said it measured "4.45:1 on the
 * #f4f6f6 app background". The number was real and the surface was not: on the
 * app background it is 4.94. 4.45 is what it measures on the brand-tinted fill,
 * which is precisely the surface nothing was checking.
 * ===========================================================================*/
export const MUTED_TEXT = '#5c626e';

export type Rgb = [number, number, number];

export type BrandTokens = {
  brand: string;
  brandOn: string;
  brandHover: string;
  brandActive: string;
  brandLight: string;
  brandWash: string;
  brandTint: string;
  brandChip: string;
  brandEdge: string;
};

/* ---- colour arithmetic ----------------------------------------------------
 * Lifted verbatim from the chip-colour code in apps/web/src/ui.ts, which has
 * been in the product and under test since the status-colour work. Same
 * functions, same behaviour — this is a move, not a reimplementation. */

function srgbToLin(v: number) { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }

export function parseHex(hex: string): Rgb | null {
  let h = (hex || '').trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}

export const toHex = (rgb: Rgb) =>
  '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

export const relLum = (rgb: Rgb) => {
  const [r, g, b] = rgb.map(srgbToLin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export const contrast = (a: Rgb, b: Rgb) => {
  const x = relLum(a), y = relLum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

/** The colour composited over white at `alpha` — how every tint is made. */
export const overWhite = (rgb: Rgb, alpha: number): Rgb =>
  rgb.map((v) => v * alpha + 255 * (1 - alpha)) as Rgb;

const WHITE: Rgb = [255, 255, 255];

/* ---- the gate ------------------------------------------------------------ */

export type BrandCorrection = {
  /** The colour to actually use — theirs, or theirs darkened until readable. */
  hex: string;
  /** Exactly what they typed, normalised. Null when it could not be parsed. */
  requested: string | null;
  /** True when the gate moved it. The screen must say so when this is true. */
  corrected: boolean;
  /** Contrast of white on the final colour. Never below 4.5 on success. */
  contrastOnWhite: number;
  /** Why it was moved, in a sentence a council officer can act on. */
  note: string | null;
};

/**
 * Take any colour and return one that white text can sit on, and that can sit
 * as text on white — both at 4.5:1.
 *
 * Scaling each channel by the same factor moves lightness and leaves hue and
 * saturation ratios intact, so an orange stays an orange. Forty steps at 6% is
 * more than enough to reach black from any starting colour; the loop is bounded
 * so a pathological input cannot spin.
 */
export function correctBrand(input?: string | null): BrandCorrection {
  const parsed = parseHex(input || '');
  if (!parsed) {
    return {
      hex: DEFAULT_BRAND,
      requested: null,
      corrected: false,
      contrastOnWhite: Math.round(contrast(parseHex(DEFAULT_BRAND)!, WHITE) * 100) / 100,
      note: 'That is not a colour we could read. Use a six-digit hex value such as #0b5e56.',
    };
  }
  const requested = toHex(parsed);
  let rgb: Rgb = parsed;
  let steps = 0;
  // Darken until every readability check passes — not just the luminance
  // ceiling. `brandChecks` derives the tints from the colour, so this asks the
  // real question: would the whole interface be readable in this colour?
  while (steps < 40 && !brandChecks(deriveFrom(rgb)).every((c) => c.ok)) {
    rgb = rgb.map((v) => v * 0.94) as Rgb;
    steps++;
  }
  const hex = toHex(rgb);
  const ratio = contrast(rgb, WHITE);
  return {
    hex,
    requested,
    corrected: steps > 0,
    contrastOnWhite: Math.round(ratio * 100) / 100,
    note: steps > 0
      ? `${requested} is too light to put white text on — it measures `
        + `${Math.round(contrast(parsed, WHITE) * 100) / 100}:1 and the standard asks for 4.5:1. `
        + `We have darkened it to ${hex}, which keeps your colour and reaches `
        + `${Math.round(ratio * 100) / 100}:1.`
      : null,
  };
}

/**
 * The lightest version of the hue that is still readable as text on white.
 *
 * Used for secondary headings and de-emphasised brand text. Derived rather than
 * chosen, because a council picking this one themselves is a second chance to
 * fail contrast for no benefit — there is exactly one right answer given the
 * primary.
 */
function lightestReadable(rgb: Rgb): Rgb {
  let out: Rgb = rgb;
  // Walk UP towards white while it still clears the target, then stop.
  //
  // The target is 5.5, not the 4.5 the standard asks for. Deriving to the exact
  // edge of compliance means every rendering difference — antialiasing, a
  // subpixel-positioned glyph, a user's display profile — lands on the wrong
  // side of it. 5.5 leaves a margin and, on the shipped teal, reproduces the
  // #26746c that was chosen by eye for this role before it was derived.
  // The step is 3%, not 6%. At 6% a brand already sitting between 5.5 and about
  // 6.3 on white overshoots the target on its very first step, so the loop keeps
  // the input and `brandLight` comes out IDENTICAL to `brand` — a token whose
  // whole job is to be a lighter shade, silently not being one. It is not broken,
  // which is worse: the secondary headings just quietly stop being secondary and
  // the brand screen shows two swatches with the same hex under different labels.
  for (let i = 0; i < 80; i++) {
    const next = out.map((v) => v + (255 - v) * 0.03) as Rgb;
    if (contrast(next, WHITE) < 5.5) break;
    out = next;
  }
  return out;
}

/**
 * Derive the token set from an already-decided colour.
 *
 * Separate from `deriveBrand` because `correctBrand` needs to ask "would this
 * colour work?" for each candidate as it darkens, and that question is answered
 * by deriving the tints and checking them. Routing that through `deriveBrand`
 * would recurse forever.
 */
function deriveFrom(rgb: Rgb): BrandTokens {
  const scale = (f: number): Rgb => rgb.map((v) => v * f) as Rgb;
  const tint = (a: number) => toHex(overWhite(rgb, Math.min(a, MAX_TINT_ALPHA)));
  return {
    brand: toHex(rgb),
    // White is not a choice. The gate above exists precisely so that it holds.
    brandOn: '#ffffff',
    brandHover: toHex(scale(0.88)),
    brandActive: toHex(scale(0.78)),
    brandLight: toHex(lightestReadable(rgb)),
    brandWash: tint(0.03),
    brandTint: tint(0.065),
    brandChip: tint(0.085),
    brandEdge: tint(0.12),
  };
}

/** Derive the whole brand from whatever a council typed. */
export function deriveBrand(input?: string | null): BrandTokens {
  return deriveFrom(parseHex(correctBrand(input).hex)!);
}

/** CSS custom properties, for the staff app and for server-rendered HTML.
 *  `--lg-brand-*` matches the token names with the camelCase flattened. */
export function brandCssVars(tokens: BrandTokens): string {
  return [
    `--lg-brand:${tokens.brand}`,
    `--lg-brand-on:${tokens.brandOn}`,
    `--lg-brand-hover:${tokens.brandHover}`,
    `--lg-brand-active:${tokens.brandActive}`,
    `--lg-brand-light:${tokens.brandLight}`,
    `--lg-brand-wash:${tokens.brandWash}`,
    `--lg-brand-tint:${tokens.brandTint}`,
    `--lg-brand-chip:${tokens.brandChip}`,
    `--lg-brand-edge:${tokens.brandEdge}`,
  ].join(';') + ';';
}

/* ---- the checks the brand screen runs before it will save -----------------
 * Named pairs rather than a single yes/no, because "your colour does not work"
 * is not something a council officer can act on. Each failure says which part
 * of the interface would be unreadable. */

export type BrandCheck = { key: string; label: string; ratio: number; need: number; ok: boolean };

export function brandChecks(tokens: BrandTokens): BrandCheck[] {
  const brand = parseHex(tokens.brand)!;
  /* The muted grey THE APPS ACTUALLY RENDER, read from the shared token rather
   * than typed again here. It was typed again here, as #5f6672, while the
   * resident app rendered #646b78 — so every one of the checks below reported on
   * a colour that app never drew. A gate that validates a value the product does
   * not use is worse than no gate, because it answers the question convincingly
   * and wrongly. See MUTED_TEXT above. */
  const MUT = parseHex(MUTED_TEXT)!;
  const hex = (s: string) => parseHex(s)!;
  /** White at `alpha`, composited over the brand — how faded white text on a
   *  brand surface actually renders. It binds EARLIER than solid white does,
   *  which is why the sidebar's secondary line gets its own check. */
  const fadedWhiteOnBrand = (alpha: number): Rgb =>
    brand.map((v) => 255 * alpha + v * (1 - alpha)) as Rgb;

  const check = (key: string, label: string, ratio: number, need = 4.5): BrandCheck =>
    ({ key, label, ratio: Math.round(ratio * 100) / 100, need, ok: ratio >= need });

  return [
    check('onBrand', 'White text on your colour — buttons, the menu, screen headers',
      contrast(WHITE, brand)),
    check('subduedOnBrand', 'Faded white text on your colour — the role line under a name',
      contrast(fadedWhiteOnBrand(0.82), brand)),
    check('brandOnWhite', 'Your colour as text on white — links and headings',
      contrast(brand, WHITE)),
    check('mutOnWash', 'Grey text on your panel fill', contrast(MUT, hex(tokens.brandWash))),
    check('mutOnTint', 'Grey text on your row-hover tint', contrast(MUT, hex(tokens.brandTint))),
    check('mutOnChip', 'Grey text on your chip fill', contrast(MUT, hex(tokens.brandChip))),
    /* THE DARKEST TINT, WHICH NOTHING CHECKED. brandEdge is the brand at 12%
     * over white and is the strongest of the four fills, so it is the one grey
     * text fails on first — and it is a real text surface, not just a hairline:
     * the document rows on the councillor meeting pack, the governance panels,
     * the sign-in help box and the contact rows on Bootstrap all sit on it. The
     * three checks above cover the three LIGHTER fills and stopped short of the
     * only one that binds. */
    check('mutOnEdge', 'Grey text on your strongest panel fill — meeting-pack documents, help boxes',
      contrast(MUT, hex(tokens.brandEdge))),
    check('brandLightOnWhite', 'Your lighter shade as text on white',
      contrast(hex(tokens.brandLight), WHITE)),
    check('focusRing', 'The keyboard focus ring on white', contrast(brand, WHITE), 3.0),
  ];
}

/** The shipped teal's derived tokens, for code that runs before :root is styled. */
export const BRAND_FALLBACK: Record<string, string> = {
  '--lg-brand': '#0b5e56', '--lg-brand-on': '#ffffff', '--lg-brand-hover': '#0a534c',
  '--lg-brand-active': '#094943', '--lg-brand-light': '#27716a', '--lg-brand-wash': '#f8fafa',
  '--lg-brand-tint': '#eff5f4', '--lg-brand-chip': '#eaf1f1', '--lg-brand-edge': '#e2eceb',
};

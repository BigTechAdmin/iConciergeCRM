#!/usr/bin/env python3
# =============================================================================
# LGERP Resident — app icon generator.
#
# WHY THIS EXISTS AS A SCRIPT rather than a folder of hand-drawn PNGs:
# a council never regenerates these. They are cut once, checked in, and shipped
# in every LGERP.zip from then on. So the thing that has to survive is not the
# PNGs — it is the ANSWER to "how do I make these again, in the brand, at a new
# size, without guessing the colours". That answer is this file.
#
# It is deliberately dependency-light: Pillow only, no SVG rasteriser. This
# container has ImageMagick but NO rsvg/cairo delegate, so `convert icon.svg`
# fails outright — an SVG-first pipeline would have been a build step nobody
# could run. Everything here is drawn with Pillow primitives at 8x and
# downsampled, which gives clean antialiased edges without any of that.
#
# THE MARK is the app's existing brand, not a new one:
#   * Colour  #0b5e56 — `colors.brand` in apps/mobile/src/theme.ts, the same
#     teal as the staff web app's BRAND token. Nothing here is invented.
#   * Form    the "DIGITAL CITY COUNCIL" badge already drawn on the Home screen
#     by apps/mobile/src/components/DccLogo.tsx: a thin ring containing a wifi
#     signal above a civic building. Same idea, redrawn as geometry so it holds
#     up at 32px where the icon font would turn to mush.
#
# Two shapes are produced from one drawing, and the difference matters:
#   * `any`      — a rounded square, full bleed. This is what a browser tab, an
#                  iOS home screen and a desktop install shortcut show as-is.
#   * `maskable` — a plain square with the mark shrunk into the middle 56%.
#                  Android crops a maskable icon to whatever shape the launcher
#                  uses (circle, squircle, teardrop) and only guarantees the
#                  centre 80% survives. A maskable icon drawn full-bleed loses
#                  its edges — that is the classic "my icon has its corners cut
#                  off" bug, and the only fix is padding designed in from the
#                  start.
#
# NOTE — THERE IS NOW A NODE PORT, AND IT IS THE ONE THAT SHIPS.
# This script still cuts the checked-in default set, and it is still where the
# geometry is documented. But a COUNCIL has no Python: their install is a zip on
# a Windows PC, and once they could choose their own colour, an icon generator
# they cannot run meant an icon they could not change. pwa/icon-render.cjs is a
# dependency-free port of everything below, which serve.cjs calls in memory to
# render the icons in the council's own colour on demand — Node being the one
# runtime the delivered product is already known to have. Change the geometry
# here and change it there; the constants are the same names in both.
#
# Usage:  python3 apps/mobile/pwa/make-icons.py
# Writes: apps/mobile/pwa/icons/*.png, favicon.ico, and icon.svg
#
# The output lives in apps/mobile/pwa/ and NOT in apps/mobile/dist/, because
# `npx expo export --output-dir dist` deletes and rewrites dist on every export.
# Anything the PWA needs that lives in dist is one export away from vanishing.
# =============================================================================
import math
import os
from PIL import Image, ImageDraw

# --- Brand ------------------------------------------------------------------
# Kept in step with apps/mobile/src/theme.ts. If the brand changes there, change
# it here and re-run; these two are the only places the teal is written down.
BRAND = (0x0B, 0x5E, 0x56, 255)   # colors.brand  — deep council teal
INK = (0xFF, 0xFF, 0xFF, 255)     # colors.onBrand — the mark, on the teal

SS = 8  # supersample factor: draw big, shrink down, get free antialiasing

HERE = os.path.dirname(os.path.abspath(__file__))
ICONS = os.path.join(HERE, 'icons')

# --- Geometry, as fractions of the MARK's box --------------------------------
# Everything below is expressed as a fraction so one set of numbers renders at
# every size and in the SVG. These are the single source of truth for the shape:
# the PNG drawing and the SVG emitter both read them, so the two cannot drift.
RING_R = 0.455        # ring radius
RING_W = 0.062        # ring stroke width
BLD_W = 0.30          # main building block width
BLD_H = 0.24          # main building block height
BLD_BOTTOM = 0.235    # building base, below the mark's centre
TOWER_W = 0.105       # the narrower, taller block beside it
TOWER_EXTRA = 0.085   # how much taller the tower is than the main block
BASE_W = 0.38         # the ground line under the building (kept clear of the ring)
BASE_H = 0.045
WIFI_R1 = 0.135       # inner signal arc
WIFI_R2 = 0.225       # outer signal arc
WIFI_W = 0.052        # arc stroke
WIFI_CY = -0.105      # the signal's origin, above the mark's centre
DOT_R = 0.038


def draw_mark(d: ImageDraw.ImageDraw, cx: float, cy: float, m: float, detail: bool) -> None:
    """Draw the ring/building/signal mark, centred on (cx, cy), sized `m`.

    `detail=False` drops the wifi arcs and the windows. At favicon sizes those
    strokes land on less than a pixel each and read as grey mush rather than as
    a signal — a bold, legible ring-and-building is a better 16px icon than a
    faithful-but-illegible full one.
    """
    def px(f): return f * m

    # The ring. Drawn as an outlined ellipse; `width` is the stroke.
    r = px(RING_R)
    w = max(1.0, px(RING_W))
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=INK, width=int(round(w)))

    # The civic building: a main block, a narrower tower beside it, on a base.
    bw, bh = px(BLD_W), px(BLD_H)
    bottom = cy + px(BLD_BOTTOM)
    tw = px(TOWER_W)
    gap = px(0.022)
    # Centre the whole building group (block + gap + tower) under the ring.
    group_w = bw + gap + tw
    left = cx - group_w / 2
    d.rectangle([left, bottom - bh, left + bw, bottom], fill=INK)
    d.rectangle([left + bw + gap, bottom - bh - px(TOWER_EXTRA), left + group_w, bottom], fill=INK)
    # The base/ground line, a touch wider than the building so it reads as a
    # civic plinth rather than as part of the block.
    d.rectangle([cx - px(BASE_W) / 2, bottom + px(0.02), cx + px(BASE_W) / 2, bottom + px(0.02) + px(BASE_H)], fill=INK)

    if detail:
        # Windows, knocked back out in the brand teal. Two rows of two.
        ww, wh = px(0.052), px(0.052)
        for row in range(2):
            for col in range(2):
                x = left + px(0.055) + col * px(0.115)
                y = bottom - bh + px(0.048) + row * px(0.098)
                d.rectangle([x, y, x + ww, y + wh], fill=BRAND)

        # The signal: two arcs radiating up from a dot, sitting above the
        # building. 205°–335° keeps them as a broadcast fan rather than a full
        # circle that would fight the ring.
        wcy = cy + px(WIFI_CY)
        aw = max(1.0, px(WIFI_W))
        for rr in (px(WIFI_R1), px(WIFI_R2)):
            d.arc([cx - rr, wcy - rr, cx + rr, wcy + rr], start=205, end=335, fill=INK, width=int(round(aw)))
        dr = px(DOT_R)
        d.ellipse([cx - dr, wcy - dr, cx + dr, wcy + dr], fill=INK)


def rounded_canvas(size: int, radius_frac: float) -> Image.Image:
    """A brand-teal tile at `size`, with corners rounded by `radius_frac`.

    radius_frac=0 gives a plain square, which is what BOTH the maskable icon
    (the launcher supplies the shape) and the apple-touch-icon (iOS rounds it
    itself, and pre-rounded corners show as dark notches) actually want.
    """
    big = size * SS
    img = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if radius_frac > 0:
        d.rounded_rectangle([0, 0, big - 1, big - 1], radius=int(big * radius_frac), fill=BRAND)
    else:
        d.rectangle([0, 0, big - 1, big - 1], fill=BRAND)
    return img


def render(size: int, *, radius_frac: float, mark_frac: float) -> Image.Image:
    """Render one icon: teal tile + centred mark, supersampled then resized."""
    img = rounded_canvas(size, radius_frac)
    big = size * SS
    d = ImageDraw.Draw(img)
    draw_mark(d, big / 2, big / 2, big * mark_frac, detail=size >= 48)
    return img.resize((size, size), Image.LANCZOS)


def svg() -> str:
    """The same mark as scalable SVG, emitted from the SAME constants above.

    A browser that supports `rel="icon" type="image/svg+xml"` gets a crisp icon
    at any tab/bookmark size, and a designer opening this file can see the shape
    without running Python. It is generated rather than hand-written precisely
    so it cannot drift from the PNGs.
    """
    S = 512.0
    m = S * 0.62          # same mark fraction as the `any` icons
    cx = cy = S / 2
    def p(f): return f * m
    hexb = '#%02x%02x%02x' % BRAND[:3]

    bw, bh, tw = p(BLD_W), p(BLD_H), p(TOWER_W)
    gap = p(0.022)
    group_w = bw + gap + tw
    left = cx - group_w / 2
    bottom = cy + p(BLD_BOTTOM)

    def arc(r):
        # Two points on the circle at 205° and 335°, swept the short way. SVG's
        # y axis points down, same as Pillow's, so the angles carry over.
        wcy = cy + p(WIFI_CY)
        a0, a1 = math.radians(205), math.radians(335)
        x0, y0 = cx + r * math.cos(a0), wcy + r * math.sin(a0)
        x1, y1 = cx + r * math.cos(a1), wcy + r * math.sin(a1)
        return f'M {x0:.1f} {y0:.1f} A {r:.1f} {r:.1f} 0 0 1 {x1:.1f} {y1:.1f}'

    windows = ''
    ww = p(0.052)
    for row in range(2):
        for col in range(2):
            x = left + p(0.055) + col * p(0.115)
            y = bottom - bh + p(0.048) + row * p(0.098)
            windows += f'\n    <rect x="{x:.1f}" y="{y:.1f}" width="{ww:.1f}" height="{ww:.1f}" fill="{hexb}"/>'

    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="LGERP Resident">
  <title>LGERP Resident</title>
  <rect width="512" height="512" rx="{512 * 0.22:.0f}" fill="{hexb}"/>
  <g fill="#ffffff">
    <circle cx="{cx:.1f}" cy="{cy:.1f}" r="{p(RING_R):.1f}" fill="none" stroke="#ffffff" stroke-width="{p(RING_W):.1f}"/>
    <rect x="{left:.1f}" y="{bottom - bh:.1f}" width="{bw:.1f}" height="{bh:.1f}"/>
    <rect x="{left + bw + gap:.1f}" y="{bottom - bh - p(TOWER_EXTRA):.1f}" width="{tw:.1f}" height="{bh + p(TOWER_EXTRA):.1f}"/>
    <rect x="{cx - p(BASE_W) / 2:.1f}" y="{bottom + p(0.02):.1f}" width="{p(BASE_W):.1f}" height="{p(BASE_H):.1f}"/>
    <path d="{arc(p(WIFI_R1))}" fill="none" stroke="#ffffff" stroke-width="{p(WIFI_W):.1f}" stroke-linecap="round"/>
    <path d="{arc(p(WIFI_R2))}" fill="none" stroke="#ffffff" stroke-width="{p(WIFI_W):.1f}" stroke-linecap="round"/>
    <circle cx="{cx:.1f}" cy="{cy + p(WIFI_CY):.1f}" r="{p(DOT_R):.1f}"/>{windows}
  </g>
</svg>
'''


def main() -> None:
    os.makedirs(ICONS, exist_ok=True)

    # `any` icons: full-bleed rounded tile, mark at 62% — as large as it can be
    # without crowding the corners.
    for size in (192, 512):
        render(size, radius_frac=0.22, mark_frac=0.62).save(os.path.join(ICONS, f'icon-{size}.png'))

    # `maskable` icons: square tile (the launcher supplies the shape), mark at
    # 56%. Android's maskable safe zone is the centre 80% of the canvas — a
    # circle of radius 40%. At 56% the mark's corners sit at 0.40 from centre,
    # i.e. exactly on that circle, so nothing is ever clipped no matter which
    # shape the launcher picks.
    for size in (192, 512):
        render(size, radius_frac=0.0, mark_frac=0.56).save(os.path.join(ICONS, f'icon-maskable-{size}.png'))

    # apple-touch-icon: iOS applies its own rounded mask and, unlike Android,
    # does NOT honour transparency — a transparent PNG gets a black background.
    # Square, opaque, mark at 60%.
    render(180, radius_frac=0.0, mark_frac=0.60).convert('RGB').save(os.path.join(ICONS, 'apple-touch-icon-180.png'))

    # Favicons. A multi-size .ico still matters: it is what Windows pins, what
    # some feed readers fetch, and the only icon an older browser will look for.
    ico_sizes = [16, 32, 48]
    frames = [render(s, radius_frac=0.22, mark_frac=0.70) for s in ico_sizes]
    frames[-1].save(os.path.join(HERE, 'favicon.ico'), sizes=[(s, s) for s in ico_sizes], append_images=frames[:-1])
    render(32, radius_frac=0.22, mark_frac=0.70).save(os.path.join(ICONS, 'favicon-32.png'))

    with open(os.path.join(HERE, 'icon.svg'), 'w', encoding='utf-8') as f:
        f.write(svg())

    for name in sorted(os.listdir(ICONS)):
        print('  wrote icons/' + name)
    print('  wrote favicon.ico')
    print('  wrote icon.svg')


if __name__ == '__main__':
    main()

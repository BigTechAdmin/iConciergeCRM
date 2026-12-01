/**
 * Australia Post 4-State Customer Barcode — FCC 11 "Standard Customer Barcode"
 * (37 bars), generated from an 8-digit DPID.
 *
 * Source: Australia Post "Customer Barcode Technical Specifications".
 *
 * Bar states (value → meaning):   0 = Full (H)   1 = Ascender (A)
 *                                 2 = Descender (D)   3 = Tracker (T)
 * Each bar carries 2 bits; three bars = one 6-bit GF(64) symbol.
 *
 * FCC 11 layout (37 bars):
 *   Start (A,T) · FCC 2 digits (4 bars) · DPID 8 digits (16 bars) ·
 *   Filler (T, 1 bar) · Reed-Solomon parity (4 symbols = 12 bars) · Stop (A,T)
 *
 * Reed-Solomon: GF(64), primitive poly x^6 + x + 1 (0x43), α = 2,
 *   generator (x−α¹)(x−α²)(x−α³)(x−α⁴) → 4 parity symbols.
 *
 * IMPORTANT: the encoding here follows the published spec, but any barcode used
 * to lodge discounted mail must first pass Australia Post AMAS certification.
 */

const STATE = ['F', 'A', 'D', 'T']; // bar value 0..3 → render letter (F = full)

// N encoding table: decimal digit → two bar values (0..3)
const N_TABLE: Record<string, [number, number]> = {
  '0': [0, 0], '1': [0, 1], '2': [0, 2], '3': [1, 0], '4': [1, 1],
  '5': [1, 2], '6': [2, 0], '7': [2, 1], '8': [2, 2], '9': [3, 0],
};

// ---- GF(64), primitive poly x^6 + x + 1 (0x43), α = 2 ----------------------
const GF = 64, PRIM = 0x43;
const EXP = new Array(GF * 2).fill(0);
const LOG = new Array(GF).fill(0);
(function initGF() {
  let x = 1;
  for (let i = 0; i < GF - 1; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & GF) x ^= PRIM; }
  for (let i = GF - 1; i < GF * 2; i++) EXP[i] = EXP[i - (GF - 1)];
})();
const gfMul = (a: number, b: number) => (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];

// RS generator polynomial with consecutive roots α¹..α^nsym (fcr = 1)
function rsGenPoly(nsym: number): number[] {
  let g = [1];
  for (let i = 0; i < nsym; i++) {
    const root = EXP[i + 1];
    const ng = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) { ng[j] ^= g[j]; ng[j + 1] ^= gfMul(g[j], root); }
    g = ng;
  }
  return g;
}
function rsParity(data: number[], nsym: number): number[] {
  const gen = rsGenPoly(nsym);
  const res = data.concat(new Array(nsym).fill(0));
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) for (let j = 1; j < gen.length; j++) res[i + j] ^= gfMul(gen[j], coef);
  }
  return res.slice(data.length);
}

const barsToSym = (b: number[]) => (b[0] << 4) | (b[1] << 2) | b[2];
const symToBars = (s: number) => [(s >> 4) & 3, (s >> 2) & 3, s & 3];

/** Encode an 8-digit DPID into the FCC 11 barcode. Returns the bar-state string. */
export function encodeCustomerBarcode(dpidRaw: string): { bars: string; fcc: string } {
  const dpid = (dpidRaw || '').replace(/\D/g, '').padStart(8, '0').slice(-8);
  const fcc = '11';
  const dataBars: number[] = [];
  for (const ch of fcc) { const [a, b] = N_TABLE[ch]; dataBars.push(a, b); }   // 4 bars
  for (const ch of dpid) { const [a, b] = N_TABLE[ch]; dataBars.push(a, b); }  // 16 bars
  dataBars.push(3); // filler = Tracker → 21 bars total = 7 symbols

  const dataSyms: number[] = [];
  for (let i = 0; i < dataBars.length; i += 3) dataSyms.push(barsToSym([dataBars[i], dataBars[i + 1], dataBars[i + 2]]));

  const parityBars: number[] = [];
  for (const s of rsParity(dataSyms, 4)) parityBars.push(...symToBars(s)); // 12 bars

  const START = [1, 3], STOP = [1, 3]; // A, T
  const all = [...START, ...dataBars, ...parityBars, ...STOP];              // 37 bars
  return { bars: all.map((v) => STATE[v]).join(''), fcc };
}

/** Render a bar-state string (F/A/D/T) as a standalone SVG 4-state barcode. */
export function barcodeSvg(bars: string, opts: { barW?: number; gap?: number; unit?: number } = {}): string {
  const barW = opts.barW ?? 1.6, gap = opts.gap ?? 1.6, unit = opts.unit ?? 3;
  const trackerH = unit, halfH = unit * 2, fullH = unit * 3;
  const midY = fullH; // baseline for a 3-unit-tall symbol region (ascender above, descender below)
  const totalH = fullH + fullH; // ascender zone + descender zone
  let x = 0; const rects: string[] = [];
  for (const s of bars) {
    let y = 0, h = 0;
    if (s === 'F') { y = midY - fullH; h = fullH + fullH; }        // full: ascender→descender
    else if (s === 'A') { y = midY - fullH; h = fullH + trackerH; } // ascender + tracker
    else if (s === 'D') { y = midY - trackerH; h = trackerH + fullH; } // tracker + descender
    else { y = midY - trackerH; h = trackerH + trackerH; }         // tracker only
    rects.push(`<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barW}" height="${h}" fill="#1a1a1a"/>`);
    x += barW + gap;
  }
  const w = Math.max(0, x - gap);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(1)}" height="${(totalH).toFixed(1)}" viewBox="0 0 ${w.toFixed(1)} ${totalH.toFixed(1)}">${rects.join('')}</svg>`;
}

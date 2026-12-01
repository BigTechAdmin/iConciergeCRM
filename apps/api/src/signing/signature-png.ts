import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';

/* =============================================================================
 * A DRAWN SIGNATURE, AS A PICTURE (FRM-05, build 45)
 *
 * The app, the staff screens and the public signing page all send a drawn
 * signature the same way: the strokes, as lists of points on a pad of a given
 * width and height. Drawing them here, on the server, means every signature is
 * the same kind of picture whatever drew it, nothing a device sends is put into
 * a document as it came, and the picture is small: an 8-bit greyscale PNG.
 * ===========================================================================*/

export type Strokes = number[][][]; // strokes of [x, y] points

const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf: Buffer) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Check the strokes a device sent. Null when they are usable, otherwise why not. */
export function checkStrokes(s: any, w: any, h: any): string | null {
  if (!Array.isArray(s) || !s.length) return 'Draw your signature in the box.';
  if (s.length > 200) return 'That signature has too many strokes.';
  let points = 0; let span = 0;
  const W = Number(w) || 0; const H = Number(h) || 0;
  if (W < 50 || H < 20 || W > 4000 || H > 2000) return 'The signature pad size was not sent.';
  let minX = Infinity, maxX = -Infinity;
  for (const st of s) {
    if (!Array.isArray(st)) return 'That signature could not be read.';
    for (const p of st) {
      if (!Array.isArray(p) || p.length < 2 || !Number.isFinite(Number(p[0])) || !Number.isFinite(Number(p[1]))) return 'That signature could not be read.';
      points++; minX = Math.min(minX, Number(p[0])); maxX = Math.max(maxX, Number(p[0]));
    }
  }
  span = maxX - minX;
  if (points > 20000) return 'That signature has too many points.';
  if (points < 5 || span < W * 0.05) return 'That is too small to be a signature. Draw your signature across the box.';
  return null;
}

/** Draw the strokes onto a white canvas (fitted to 600 by 200) and return a PNG. */
export function strokesToPng(strokes: Strokes, padW: number, padH: number): Buffer {
  const W = 600, H = 200;
  const scale = Math.min(W / padW, H / padH);
  const ox = (W - padW * scale) / 2; const oy = (H - padH * scale) / 2;
  const px = Buffer.alloc(W * H, 255);
  const dot = (x: number, y: number) => {
    const r = 2;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > r * r + 1) continue;
      const X = Math.round(x + dx), Y = Math.round(y + dy);
      if (X >= 0 && Y >= 0 && X < W && Y < H) px[Y * W + X] = 20;
    }
  };
  for (const st of strokes) {
    const pts = st.map((p) => [ox + Number(p[0]) * scale, oy + Number(p[1]) * scale]);
    if (pts.length === 1) dot(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
      for (let k = 0; k <= n; k++) dot(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n);
    }
  }
  const raw = Buffer.alloc((W + 1) * H);
  for (let y = 0; y < H; y++) { raw[y * (W + 1)] = 0; px.copy(raw, y * (W + 1) + 1, y * W, y * W + W); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/** A device description short enough to keep, from a user agent. */
export function deviceOf(ua: any): string | null {
  const s = String(ua || '').slice(0, 400);
  if (!s) return null;
  const os = /iPhone|iPad/.test(s) ? 'iOS' : /Android/.test(s) ? 'Android' : /Windows/.test(s) ? 'Windows' : /Mac OS X|Macintosh/.test(s) ? 'macOS' : /Linux/.test(s) ? 'Linux' : 'Unknown system';
  const br = /Edg\//.test(s) ? 'Edge' : /Chrome\//.test(s) ? 'Chrome' : /Firefox\//.test(s) ? 'Firefox' : /Safari\//.test(s) ? 'Safari' : /node|undici/i.test(s) ? 'Programmatic client' : 'Browser';
  return `${br} on ${os}`;
}

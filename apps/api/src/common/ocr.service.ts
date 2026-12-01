import { BadRequestException, Injectable, OnModuleDestroy } from '@nestjs/common';
import * as path from 'path';
import { inflateSync } from 'zlib';

/* =============================================================================
 * OCR: READING TEXT OUT OF A SCANNED IMAGE (WP05.01)
 *
 * The engine is Tesseract, the open source OCR engine first written at HP and
 * maintained for years by Google, compiled to WebAssembly (tesseract.js,
 * Apache-2.0) so it runs inside this server's own Node process: no native
 * binary, nothing to install on the council's server, no cloud service.
 *
 * PRIVACY AND SECURITY, which is why it is built this way:
 *  - The image never leaves the server. The English language model ships in
 *    the package (@tesseract.js-data/eng, MIT) and is read from disk; the
 *    library's habit of fetching a model from a CDN is switched off by giving
 *    it a local folder, and the cache that would write the model somewhere
 *    else is turned off too.
 *  - Nothing is written to disk. The image is handed over as bytes in memory
 *    and the text comes back the same way; neither is logged.
 *  - The engine runs in a worker thread, one job at a time, with a time limit
 *    and a size limit, so a hostile or enormous file cannot hold the server.
 *  - The worker is stopped after a few idle minutes, so the model is not
 *    resident in memory for a council that scans once a week.
 * ========================================================================== */
const MAX_BYTES = 15 * 1024 * 1024;
const TIME_LIMIT_MS = 90_000;
const IDLE_MS = 5 * 60_000;

export type OcrResult = { text: string; confidence: number; ms: number; from: 'image' | 'pdf-image' };

/** What the file is, from its first bytes rather than its name. */
export function imageKind(buf: Buffer): 'png' | 'jpeg' | 'bmp' | 'webp' | 'pdf' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.slice(1, 4).toString('latin1') === 'PNG') return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.slice(0, 2).toString('latin1') === 'BM') return 'bmp';
  if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  return null;
}

/** The page images inside a scanned PDF. A scanner writes each page as one
 *  JPEG (DCTDecode) image, sometimes deflated as well; those are what OCR can
 *  read. Largest first, at most `max`. */
export function pdfImages(buf: Buffer, max = 5): Buffer[] {
  const raw = buf.toString('latin1');
  const found: Buffer[] = [];
  const re = /<<([^]*?)>>\s*stream\r?\n/g; let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const dict = m[1];
    if (!/\/Subtype\s*\/Image/.test(dict) || !/DCTDecode/.test(dict)) continue;
    const start = m.index + m[0].length;
    const len = Number((dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/) || [])[1]);
    let end = Number.isFinite(len) && len > 0 ? start + len : raw.indexOf('endstream', start);
    if (end < 0 || end > buf.length) end = raw.indexOf('endstream', start);
    let body = buf.slice(start, end);
    if (/FlateDecode/.test(dict)) { try { body = inflateSync(body); } catch { continue; } }
    if (imageKind(body) === 'jpeg') found.push(body);
    re.lastIndex = end;
  }
  return found.sort((a, b) => b.length - a.length).slice(0, max);
}

@Injectable()
export class OcrService implements OnModuleDestroy {
  private worker: any = null;
  private starting: Promise<any> | null = null;
  private idle: NodeJS.Timeout | null = null;
  private queue: Promise<any> = Promise.resolve();

  /** Where the language model is: inside the shipped package, never a URL. */
  static langPath() {
    return path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');
  }

  private async getWorker() {
    if (this.worker) return this.worker;
    if (!this.starting) {
      // Required lazily so a council that never scans never loads the engine.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { createWorker } = require('tesseract.js');
      this.starting = createWorker('eng', 1, { langPath: OcrService.langPath(), gzip: true, cacheMethod: 'none', logger: () => undefined, errorHandler: () => undefined })
        .then((w: any) => { this.worker = w; this.starting = null; return w; })
        .catch((e: any) => { this.starting = null; throw e; });
    }
    return this.starting;
  }

  private armIdle() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => { this.stop().catch(() => undefined); }, IDLE_MS);
    this.idle.unref?.();
  }

  async stop() {
    const w = this.worker; this.worker = null;
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    if (w) await w.terminate().catch(() => undefined);
  }
  async onModuleDestroy() { await this.stop(); }

  /** Read one image (PNG, JPEG, BMP or WebP), or the page images of a scanned
   *  PDF. One job at a time; a job that runs past the time limit is abandoned
   *  and the worker restarted. */
  async read(buf: Buffer): Promise<OcrResult> {
    if (!buf?.length) throw new BadRequestException('There is no file to read.');
    if (buf.length > MAX_BYTES) throw new BadRequestException('The file is larger than 15 MB. Scan it at 300 dpi in black and white or greyscale and try again.');
    const kind = imageKind(buf);
    let images: Buffer[]; let from: OcrResult['from'] = 'image';
    if (kind === 'pdf') {
      images = pdfImages(buf, 5); from = 'pdf-image';
      if (!images.length) throw new BadRequestException('This PDF has no scanned page image that can be read. Save the scan as a PDF of images, or as PNG or JPEG.');
    } else if (kind) images = [buf];
    else throw new BadRequestException('Only a PNG, JPEG, BMP or WebP image, or a scanned PDF, can be read.');

    const job = this.queue.then(async () => {
      const t0 = Date.now();
      const w = await this.getWorker();
      const texts: string[] = []; let conf = 0;
      for (const img of images) {
        let timer: NodeJS.Timeout | null = null;
        const r: any = await Promise.race([
          w.recognize(img),
          new Promise((_res, rej) => { timer = setTimeout(() => rej(new Error('timeout')), TIME_LIMIT_MS); }),
        ]).finally(() => { if (timer) clearTimeout(timer); });
        texts.push(String(r?.data?.text || ''));
        conf += Number(r?.data?.confidence || 0);
      }
      this.armIdle();
      return { text: texts.join('\n'), confidence: Math.round(conf / images.length), ms: Date.now() - t0, from };
    });
    this.queue = job.catch(async (e) => { if (String(e?.message) === 'timeout') await this.stop(); });
    try { return await job; }
    catch (e: any) {
      if (String(e?.message) === 'timeout') throw new BadRequestException('Reading the scan took too long. Try a smaller or clearer scan.');
      throw new BadRequestException('The scan could not be read. Try a clearer scan, at 300 dpi.');
    }
  }
}

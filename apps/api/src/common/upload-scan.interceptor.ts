import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, from } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { resolveCouncilCode } from './council.decorator';
import { MalwareScanService } from '../storage/malware-scan.service';

/* =============================================================================
 * EVERY FILE IN A REQUEST BODY IS SCANNED BEFORE THE ROUTE SEES IT (build 34,
 * CRM compliance pack item 24).
 *
 * Files arrive in this product as base64 inside JSON: dataBase64, contentBase64,
 * fileBase64, a data: URL, or a photo's data. This walks the body (a few levels
 * deep), finds each one and hands it to the scanner. Most routes then store the
 * file through AttachmentStorageService, which would scan it anyway; this is
 * what covers the routes that keep a file in a column of their own. A file that
 * has just passed is not scanned twice (MalwareScanService keeps a short memory).
 * ===========================================================================*/
const FILE_KEY = /base64$/i;
const DATA_URL = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?;base64,/i;
const B64 = /^[A-Za-z0-9+/=\r\n]+$/;
const MIN_LEN = 64;

type Found = { buf: Buffer; name: string | null };

export function filesIn(body: any, depth = 0, out: Found[] = [], parent: any = null): Found[] {
  if (!body || depth > 6 || out.length > 40) return out;
  if (Array.isArray(body)) { for (const v of body) filesIn(v, depth + 1, out, parent); return out; }
  if (typeof body !== 'object') return out;
  for (const [k, v] of Object.entries<any>(body)) {
    if (typeof v === 'string') {
      const isUrl = DATA_URL.test(v.slice(0, 120));
      const keyed = FILE_KEY.test(k) || ((k === 'data' || k === 'dataUrl' || k === 'content' || k === 'image' || k === 'photo' || k === 'file') && (isUrl || (v.length >= 256 && B64.test(v.slice(0, 512)))));
      if (!(isUrl || keyed) || v.length < MIN_LEN) continue;
      const raw = v.replace(DATA_URL, '').replace(/\s+/g, '');
      if (!B64.test(raw.slice(0, 512))) continue;
      const buf = Buffer.from(raw, 'base64');
      if (buf.length) out.push({ buf, name: String(body.fileName || body.filename || body.name || '').slice(0, 200) || null });
    } else if (v && typeof v === 'object') filesIn(v, depth + 1, out, body);
  }
  return out;
}

@Injectable()
export class UploadScanInterceptor implements NestInterceptor {
  constructor(private readonly scanner: MalwareScanService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    if (ctx.getType() !== 'http') return next.handle();
    const req: any = ctx.switchToHttp().getRequest();
    const method = String(req?.method || '').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || !req?.body || typeof req.body !== 'object') return next.handle();
    const files = filesIn(req.body);
    if (!files.length) return next.handle();
    const council = resolveCouncilCode(req);
    if (!council) return next.handle();
    const source = String(req.originalUrl || req.url || '').split('?')[0].slice(0, 120);
    const userId = typeof req?.user?.id === 'string' ? req.user.id : null;
    return from((async () => { for (const f of files) await this.scanner.check(council, f.buf, { fileName: f.name, source, userId }); })())
      .pipe(switchMap(() => next.handle()));
  }
}

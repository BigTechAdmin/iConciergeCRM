import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, from } from 'rxjs';
import { map, switchMap } from 'rxjs/operators';
import { resolveCouncilCode } from './council.decorator';
import { withMarking, markingHex, type Marking } from './marking';
import { SecuritySettingsService } from '../storage/security-settings.service';

/* =============================================================================
 * THE COUNCIL'S CLASSIFICATION ON EVERYTHING A STAFF REQUEST PRODUCES (build 34,
 * CRM compliance pack item 26).
 *
 * For a signed-in officer's request, the council's marking is put in force for
 * the life of the request (common/marking.ts), so the PDF, Word and Excel
 * builders print it in the header and footer of whatever file the route makes.
 * A printed report returned as an HTML page gets the same label as a band at
 * the head and the foot of the page, which the browser prints on every sheet.
 * Nothing happens when the council has not set a label.
 * ===========================================================================*/
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function bandHtml(m: Marking): string {
  const c = `#${markingHex(m)}`;
  const label = esc(m.label.slice(0, 80));
  return `<style>.lg-classification-print{position:fixed;left:0;right:0;text-align:center;font:bold 10pt Arial,sans-serif;color:#fff;background:${c};padding:2px 0;z-index:2147483647;-webkit-print-color-adjust:exact;print-color-adjust:exact}.lg-classification-print.top{top:0}.lg-classification-print.bottom{bottom:0}body{padding-top:20px;padding-bottom:20px}</style>`
    + `<div class="lg-classification-print top" role="note" aria-label="Security classification">${label}</div><div class="lg-classification-print bottom" aria-hidden="true">${label}</div>`;
}

@Injectable()
export class ClassificationInterceptor implements NestInterceptor {
  constructor(private readonly settings: SecuritySettingsService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    if (ctx.getType() !== 'http') return next.handle();
    const req: any = ctx.switchToHttp().getRequest();
    const staff = typeof req?.user?.id === 'string' && !String(req?.originalUrl || req?.url || '').startsWith('/api/portal');
    const council = staff ? resolveCouncilCode(req) : '';
    if (!council) return next.handle();
    return from(this.settings.marking(council).catch(() => null)).pipe(
      switchMap((m) => {
        if (!m) return next.handle();
        return new Observable<any>((sub) => withMarking(m, () => next.handle().subscribe(sub))).pipe(
          map((body: any) => {
            if (typeof body !== 'string' || !/^\s*<(!doctype\s+html|html)\b/i.test(body)) return body;
            const at = body.search(/<body[^>]*>/i);
            if (at < 0) return body;
            const end = body.indexOf('>', at) + 1;
            return body.slice(0, end) + bandHtml(m) + body.slice(end);
          }));
      }));
  }
}

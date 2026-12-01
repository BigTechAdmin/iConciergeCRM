import { CallHandler, ExecutionContext, Injectable, NestInterceptor, StreamableFile } from '@nestjs/common';
import { Readable } from 'node:stream';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { buildPdf, PDF_CONTENT_TYPE } from './pdf';
import { fileStem, htmlToBlocks, htmlTitle } from './html-print';

/* =============================================================================
 * `?format=pdf` ON EVERY DOCUMENT THIS PRODUCT PRINTS.
 *
 * ============================= WHY AN INTERCEPTOR ===========================
 *
 * Twenty-three routes return a printable document and every one of them returns
 * an HTML string. Adding a parameter to each of them would be twenty-three
 * controller signatures, twenty-three `@Res()` decorators (which turn off Nest's
 * own response handling and are a standing invitation to forget a header), and a
 * list that the twenty-fourth document would not be on.
 *
 * This is one file instead, and it covers them all including the ones written
 * after it, which is the property that matters: a new printable document is a
 * PDF the day it is a page.
 *
 * ============================== WHEN IT ACTS ================================
 *
 * All three must hold, and the order is deliberate:
 *
 *   1. the request asks for it — `?format=pdf`, on a GET;
 *   2. the handler returned a STRING, which no JSON route in this product does;
 *   3. that string begins as an HTML document.
 *
 * So `?format=pdf` on a JSON endpoint, a CSV export or an ABA file does nothing
 * at all rather than returning a PDF of something that was never a page. The ABA
 * banking file is the case that makes this a rule rather than a nicety: it is
 * text, it is downloaded, and a PDF of it would be a file the bank rejects.
 *
 * ============================== WHAT IT CANNOT DO ===========================
 *
 * It does not lay out the document's CSS — see the long note in
 * common/html-print.ts. The PDF carries every word, figure, table and the one
 * image, in order, in a consistent house layout; the HTML remains the rich form.
 * Both come from the same source, which is what stops them disagreeing about the
 * money.
 *
 * AND IT FAILS SOFT. If the conversion throws for any reason, the HTML is
 * returned unchanged with the ordinary content type. A council chasing an overdue
 * rate should get the notice, not a 500 from a file format.
 * ===========================================================================*/
@Injectable()
export class PdfInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    const http = ctx.switchToHttp();
    const req: any = http.getRequest();
    const res: any = http.getResponse();
    const asked = String(req?.query?.format ?? '').toLowerCase() === 'pdf';
    if (!asked || String(req?.method || '').toUpperCase() !== 'GET') return next.handle();

    return next.handle().pipe(map((body: any) => {
      if (typeof body !== 'string') return body;
      if (!/^\s*<(!doctype\s+html|html)\b/i.test(body)) return body;
      try {
        const title = htmlTitle(body, 'Document');
        const pdf = buildPdf(htmlToBlocks(body), {
          title,
          author: 'iConciergeCRM',
          /* The masthead and the footer come out of the document itself rather
             than from a council lookup here: an interceptor that queries the
             database on the way out is a query on every printed page, and the
             document already says whose it is in its own first heading. */
          masthead: null,
          footer: null,
        });
        /* The same three headers every file this product serves carries, so a PDF
           cannot be used to get a script executed in the council's own origin.
           See common/upload-types.ts, which says why. */
        /* Set EXPLICITLY, because the route it is wrapping declares
           `@Header('Content-Type', 'text/html; charset=utf-8')` and Nest only
           applies a StreamableFile's own type when nothing has set one. Without
           this line the response is a PDF labelled as HTML, which browsers render
           as mojibake and mail clients attach with the wrong extension. */
        res.setHeader('Content-Type', PDF_CONTENT_TYPE);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('Cache-Control', 'private, no-store');
        /* A StreamableFile and not the Buffer. A Buffer returned from an
           interceptor is JSON-serialised by Nest into {"type":"Buffer","data":[…]}
           — which answers 200, with application/pdf on it, carrying thirty
           thousand numbers instead of a document. The first version of this did
           exactly that, and db/pdftest.js caught it by reading the bytes back
           rather than trusting the status and the content type. */
        return new StreamableFile(Readable.from([pdf]), {
          type: PDF_CONTENT_TYPE,
          disposition: `attachment; filename="${fileStem(title)}.pdf"`,
          length: pdf.length,
        });
      } catch {
        // Deliberately silent to the caller and deliberately not fatal: the
        // document is what they asked for and they are getting it.
        return body;
      }
    }));
  }
}

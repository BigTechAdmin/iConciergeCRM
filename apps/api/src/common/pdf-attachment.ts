import { buildPdf } from './pdf';
import { htmlToBlocks, htmlTitle } from './html-print';

/* =============================================================================
 * WHAT THE COUNCIL ATTACHES TO AN EMAIL.
 *
 * ============================== WHAT IT WAS =================================
 *
 * This product emailed residents .html FILES. A statement of account, a tax
 * invoice, a dunning notice, an s10.7 certificate and a generated letter all
 * went out as `something.html` — four call sites, every one of them
 * `contentType: 'text/html'`.
 *
 * On the recipient's side that is a file that opens in a browser rather than a
 * reader, renders differently in each one, cannot be signed, is refused outright
 * by a good many corporate mail filters because an HTML attachment is what
 * phishing looks like, and on a phone frequently will not open at all. It is also
 * the document a ratepayer forwards to their accountant, who wants a PDF.
 *
 * ============================== WHAT IT IS NOW ==============================
 *
 * The same document, converted, with the HTML kept as the SOURCE rather than as
 * the deliverable. One helper so the five senders agree, and so the day a sixth
 * one is written it does the same thing.
 *
 * IT FAILS SOFT, AND THAT IS THE WHOLE REASON THIS IS A FUNCTION AND NOT FOUR
 * COPIES OF THREE LINES. If the conversion throws, the HTML attachment goes out
 * exactly as it always did. A rate-recovery notice that is not sent because of a
 * character in a note is a worse outcome than an attachment in last year's
 * format, and the caller cannot be left deciding that for itself.
 * ===========================================================================*/

export interface MailAttachment { filename: string; content: string | Buffer; contentType: string; }

/**
 * A printed document as an email attachment: a PDF when it can be built, the
 * HTML it came from when it cannot.
 *
 * `stem` is the file name without an extension, and it is the council's own
 * reference for the document — the invoice number, the certificate number, the
 * debtor number — because that is what the recipient will search their mail for.
 */
export function printedAttachment(html: string, stem: string): MailAttachment {
  try {
    const blocks = htmlToBlocks(html);
    /* A PDF OF NOTHING IS NOT A DOCUMENT. If the reader found no content at all
       then it did not understand this page, and the HTML really is the better
       attachment — an empty PDF is worse than last year's format because it looks
       like a document right up until somebody opens it. A genuinely empty report
       (no rows this period) lands here too, and sending that as HTML is also the
       right answer: it still carries its own headings and explanation. */
    if (!blocks.length) throw new Error('nothing the reader understood');
    const pdf = buildPdf(blocks, { title: htmlTitle(html, stem), author: 'iConciergeCRM' });
    return { filename: `${stem}.pdf`, content: pdf, contentType: 'application/pdf' };
  } catch {
    return { filename: `${stem}.html`, content: html, contentType: 'text/html' };
  }
}

/**
 * The same document for the NOTIFICATION fan-out, whose attachments are stored
 * in a jsonb column before they are sent.
 *
 * Identical choice of format; the bytes are base64 rather than a Buffer, because
 * the column is jsonb and a Buffer put in there comes back as an object. The
 * decode happens once, in EmailService.send.
 */
export function printedNoticeAttachment(html: string, stem: string):
{ filename: string; content?: string; contentBase64?: string; contentType: string } {
  const a = printedAttachment(html, stem);
  return Buffer.isBuffer(a.content)
    ? { filename: a.filename, contentBase64: a.content.toString('base64'), contentType: a.contentType }
    : { filename: a.filename, content: String(a.content), contentType: a.contentType };
}

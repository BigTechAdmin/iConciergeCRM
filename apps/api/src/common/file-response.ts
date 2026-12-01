import { Logger } from '@nestjs/common';
import type { Response } from 'express';
import type { Readable } from 'node:stream';
import { inertFileHeaders } from './upload-types';

const log = new Logger('FileResponse');

/**
 * Send a stored file back to a browser, inert, WITHOUT holding it in memory.
 *
 * The headers are exactly the ones `inertFileHeaders` has always set — forced
 * download, `nosniff`, a CSP of its own and no caching — because those are what
 * stop an uploaded file becoming a page at the staff app's origin, and nothing
 * about streaming changes that argument. They are set BEFORE the first byte
 * leaves, which is the only moment they can be set at all.
 *
 * ---- THE PART THAT IS EASY TO GET WRONG --------------------------------------
 *
 * A read that fails halfway cannot be reported. The status line and the headers
 * are already on the wire, so there is no 500 left to send, and the default
 * behaviour of a failed pipe — end the response normally — hands the officer a
 * TRUNCATED FILE that looks complete: a PDF that opens to page nine of forty, a
 * spreadsheet missing its last rows, a scanned certificate with the signature
 * page absent. Nothing in the browser says anything went wrong, and the council
 * files it.
 *
 * So the response is DESTROYED instead. Destroying the socket mid-body makes the
 * transfer fail the way a broken download should fail: the browser reports an
 * interrupted download and offers to retry, `curl` says the transfer closed
 * early, and nobody ends up with a plausible-looking half of a council record.
 * The reason goes to the log, where the operator can see it, because the wire
 * can no longer carry it.
 *
 * The other half of the same problem is the officer who cancels, or whose laptop
 * closes the lid. Without the `close` handler the source stream stays open —
 * a file handle, or an in-flight HTTPS response from the object store — for as
 * long as the process lives, which at any volume is a file-descriptor leak. So
 * the response closing destroys the source.
 *
 * ---- WHY THE LENGTH IS PASSED IN ---------------------------------------------
 *
 * The buffered path sets a length without anybody asking, because `res.send(buf)`
 * knows how long the buffer is. This path did not, so moving the big files onto
 * the streaming path took the length away from exactly the downloads that needed
 * it most. Reproduced against the compiled function over a real socket: a 3 MB
 * scanned DA arrived complete, `Transfer-Encoding: chunked`, and no
 * `Content-Length` header at all.
 *
 * An officer downloading a forty-megabyte scanned development application then
 * gets no file size in the browser's download list and no progress bar, only a
 * spinner that may or may not be moving. And the browser loses its own check
 * against truncation: with a declared length it knows a short body is a failed
 * download, and without one a connection that dies mid-body looks like a file
 * that simply ended.
 *
 * So `size` is set when the caller GENUINELY knows it — `BlobDelivery` carries it
 * from `stat()` on the share, or from the object store's own `Content-Length` —
 * and is left off when it does not. A WRONG length is worse than none: too large
 * leaves the browser waiting for bytes that will never come, too small truncates
 * a file that arrived intact. `null` is a real answer here, not a missing one,
 * which is why `BlobDelivery.size` is `number | null` and why this argument is
 * not derived from anything.
 *
 * The peek in `AttachmentStorageService.openExternal` does not change the count:
 * it reads the first 45 bytes and `unshift`s them back, so the consumer still
 * sees the file from byte zero and `size` still describes what is piped.
 *
 * Nothing else about the response changes. The five inert-file headers are added
 * from the one definition of them and the length goes BESIDE them, never instead
 * of one, and the mid-stream failure path still destroys the response — a
 * declared length makes that failure clearer to the browser, it does not replace
 * it.
 */
export async function sendInertFileStream(
  res: Response, contentType: string, fileName: string, stream: Readable, describe: string,
  size: number | null = null,
): Promise<void> {
  await sendFileStream(res, inertFileHeaders(contentType, fileName), stream, describe, size);
}

/**
 * The same delivery, for a path whose HEADERS ARE NOT THE INERT SET.
 *
 * Six routes in this product do not send `inertFileHeaders`, and that is deliberate
 * rather than an oversight to tidy up on the way past:
 *
 *   the four /api/portal  `inline`, and `Cache-Control: private, max-age=300`,
 *   photo routes          because the resident app and the staff gallery render
 *   /api/waste/attachments  these in an <Image>/<img>, which an `attachment`
 *   /api/kb/attachments     disposition cannot satisfy at all, and re-fetching
 *                           every thumbnail on every scroll is what the five
 *                           minutes of caching is for. The knowledge base route
 *                           decides between `inline` and `attachment` from the
 *                           TYPE, which is a security control of its own.
 *
 * A download whose disposition or filename changes is a support call — the
 * browser starts saving a file the officer expected to look at, or saves it under
 * a different name — so this function takes the header map the route has always
 * built and does not have an opinion about it. What it does NOT allow is a second
 * copy of the part that is easy to get wrong: the mid-stream destroy, the
 * client-went-away destroy and the integer-only Content-Length all live here,
 * once, and `sendInertFileStream` above is a two-line wrapper over it.
 */
export async function sendFileStream(
  res: Response, headers: Record<string, string>, stream: Readable, describe: string,
  size: number | null = null,
): Promise<void> {
  res.set(headers);
  // Integer check as well as null: a length that is not a whole number of bytes
  // is not a length, and guessing one would be the wrong-length failure above.
  if (size != null && Number.isInteger(size) && size >= 0) res.setHeader('Content-Length', String(size));
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => { if (!settled) { settled = true; resolve(); } };

    // The reader failed after the headers went out. There is no status code
    // left to change, so make the transfer fail rather than truncate quietly.
    stream.on('error', (err: Error) => {
      log.error(`Reading ${describe} failed part way through the download: ${err?.message || err}. `
        + 'The response was destroyed so the browser reports a broken download rather than saving a truncated file.');
      if (!res.destroyed) res.destroy(err);
      finish();
    });

    // The client went away (cancelled, navigated, lost the network). Let go of
    // the file handle or the upstream HTTPS response.
    res.on('close', () => { if (!stream.destroyed) stream.destroy(); finish(); });
    res.on('error', () => { if (!stream.destroyed) stream.destroy(); finish(); });

    stream.pipe(res);
    res.on('finish', finish);
  });
}

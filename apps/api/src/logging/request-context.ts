import { Injectable, NestMiddleware } from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID } from 'crypto';
import { isFileLoggingEnabled, logHttpMode, writeAccessLine } from './file-logger';

/**
 * The request a log line belongs to.
 *
 * ## The 9am problem
 *
 * An operator reading a log file the morning after has one question: what
 * happened just before this failed? Nest's logger writes `[ServiceRequests]
 * duplicate key value violates unique constraint` with no way to tie it to the
 * request that caused it, and with several officers working at once the lines
 * around it belong to somebody else entirely. A correlation id turns a pile of
 * lines into a story: grep the id and you have that one request's whole path.
 *
 * AsyncLocalStorage is the mechanism because it is the only one that does not
 * require every function in the codebase to accept and forward a context
 * argument. It is in the Node standard library, so it costs no dependency.
 *
 * ## Why this is inert by default
 *
 * With no LOG_DIR configured the middleware returns immediately without
 * allocating an id, entering the storage, or setting a header — byte-for-byte
 * today's behaviour. It only comes to life once someone has asked for a log
 * file, which is the only time a correlation id has anywhere to be written.
 */
export type RequestContext = { id: string; method: string; path: string; startedAt: number };

const storage = new AsyncLocalStorage<RequestContext>();

/** The current request's correlation id, if there is one. */
export function currentRequestId(): string | undefined {
  return storage.getStore()?.id;
}

/** A caller-supplied id is honoured (a reverse proxy may already have one) but
 *  never trusted as-is: it lands in a log file, so it is length-capped and
 *  restricted to characters that cannot forge a new line or a new field. */
function sanitiseId(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 64) return null;
  return /^[A-Za-z0-9._:-]+$/.test(s) ? s : null;
}

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: any, res: any, next: () => void): void {
    if (!isFileLoggingEnabled()) return next();

    const id = sanitiseId(req.headers?.['x-request-id']) || randomUUID().replace(/-/g, '').slice(0, 12);
    const ctx: RequestContext = {
      id,
      method: String(req.method || 'GET'),
      // Path only. The query STRING is deliberately not kept here: its values
      // are search terms, names and addresses. `writeAccessLine` records the
      // parameter names alone.
      path: String(req.originalUrl || req.url || '').split('?')[0],
      startedAt: Date.now(),
    };
    try { res.setHeader('X-Request-Id', id); } catch { /* headers already sent — nothing to do */ }

    const mode = logHttpMode();
    if (mode !== 'off') {
      // 'finish' fires once the response is on the wire, so the status and the
      // duration are real. Guarded because a logging failure must never take a
      // response down with it.
      res.on('finish', () => {
        try {
          const status = Number(res.statusCode) || 0;
          if (mode === 'all' || status >= 400) {
            const names = String(req.originalUrl || req.url || '').split('?')[1];
            writeAccessLine({
              id, method: ctx.method, path: ctx.path, status,
              ms: Date.now() - ctx.startedAt,
              params: names ? names.split('&').map((p) => p.split('=')[0]).filter(Boolean) : [],
            });
          }
        } catch { /* never throw out of a response listener */ }
      });
    }

    storage.run(ctx, next);
  }
}

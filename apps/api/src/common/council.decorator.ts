import { createParamDecorator, ExecutionContext, BadRequestException } from '@nestjs/common';

/**
 * How many councils (tenants) are registered for this deployment, or null when
 * the registry is unset/unparseable (treated as a dev/single-tenant install).
 */
function registeredCouncilCount(): number | null {
  const raw = process.env.TENANT_REGISTRY;
  if (!raw) return null;
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.length : null;
  } catch {
    return null;
  }
}

/**
 * Resolve the target council (tenant) for a request.
 *
 * The `X-Council-Code` header always wins. When it is absent we fall back to
 * `DEFAULT_COUNCIL` ONLY for a genuine single-tenant install (0 or 1 councils
 * registered, or no registry configured — i.e. dev/demo). In a multi-council
 * deployment a missing header must FAIL CLOSED rather than silently resolving to
 * one council's data, so the fallback is deliberately not applied there. Returns
 * an empty string when nothing safe can be resolved; callers turn that into an
 * error.
 */
export function resolveCouncilCode(req: any): string {
  const header = (req?.headers?.['x-council-code'] as string | undefined)?.trim();
  if (header) return header;
  // A signed photo link. A browser <img> cannot send the header, so the link
  // names its council as `c`, beside the ticket `t`. This is safe to take from
  // the address because the ticket's signature is over that same council: a
  // link edited to name another council fails verification there, and a GET
  // with no ticket never gets this far. Without it, on any install with more
  // than one council registered, every resident photo answered 401 and the
  // app could only say "Photo unavailable".
  const q = req?.query;
  if (req?.method === 'GET' && typeof q?.t === 'string' && q.t && typeof q?.c === 'string') {
    const c = q.c.trim();
    if (/^[A-Za-z0-9_-]{1,40}$/.test(c)) return c;
  }
  /* A STAFF DOWNLOAD LINK opened in a new tab (a template, an export, a print).
     It carries the signed ticket `dl`, and the council is written INSIDE the
     ticket (`dl|COUNCIL|user|expiry`), under the signature. So it is safe to
     read the council from it here: the guard then checks the signature against
     that same council, and a ticket edited to name another council fails. Before
     this (11 November, live server with BTC and DEMO registered), a new tab had no
     header and no fallback, so every template download on "Set up your council"
     answered "Not signed in". */
  if ((req?.method === 'GET' || req?.method === 'HEAD') && typeof q?.dl === 'string' && q.dl.includes('.')) {
    try {
      const payload = q.dl.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
      const parts = Buffer.from(payload, 'base64').toString('utf8').split('|');
      if (parts[0] === 'dl' && /^[A-Za-z0-9_-]{1,40}$/.test(parts[1] || '')) return parts[1];
    } catch { /* not a ticket: fall through */ }
  }
  /* THE COUNCIL'S LOGO, drawn by an <img> (Changes v3, 12 November). The logo is
     public by design (it is on the sign-in screen, before anyone has signed in),
     so naming the council in the address gives nothing away; it only says whose
     logo to answer with. Limited to this one public, read-only route. */
  if ((req?.method === 'GET' || req?.method === 'HEAD') && typeof q?.c === 'string'
      && /^\/api\/(brand\/logo|maps\/tiles\/[0-9]+\/[0-9]+\/[0-9]+(\.png)?)(\?|$)/.test(String(req?.originalUrl || req?.url || ''))) {
    const c = q.c.trim();
    if (/^[A-Za-z0-9_-]{1,40}$/.test(c)) return c;
  }
  const fallback = process.env.DEFAULT_COUNCIL;
  if (fallback) {
    const count = registeredCouncilCount();
    if (count === null || count <= 1) return fallback;
  }
  return '';
}

/**
 * Resolves the target council (tenant) from the `X-Council-Code` header.
 * Every request is scoped to exactly one council's database.
 */
export const Council = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
  const req = ctx.switchToHttp().getRequest();
  const code = resolveCouncilCode(req);
  if (!code) throw new BadRequestException('Missing X-Council-Code header');
  return code;
});

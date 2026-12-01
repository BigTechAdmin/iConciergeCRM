import { apiBase, COUNCIL_CODE } from '../config';

/* =============================================================================
 * environment.ts: "which system is this resident actually talking to?"
 *
 * Deliberately NOT part of client.ts, for three reasons that all matter:
 *
 *   1. IT MUST WORK SIGNED OUT. `GET /environment` is `@Public()` on the API
 *      (see apps/api/src/config/environment.controller.ts), and it has to be:
 *      the person checking which app they have been given is usually looking at
 *      the sign-in screen. A band that only appears after sign-in is a band that
 *      appears after the resident has already reported their pothole into a copy.
 *   2. It must never trip the session machinery. client.ts turns a 401 into a
 *      forced sign-out, and a probe that runs on every cold start is the last
 *      thing that should be able to end somebody's session.
 *   3. It must never be mistaken for the app failing. A silent, bounded probe
 *      that gives up is the right behaviour here, so it stays out of
 *      `noteApiResult` and cannot raise the "can't reach your council" strip.
 *
 * The council header is sent because the API consults that council's database
 * stamp when it can. Without it the answer is still correct about the process,
 * which is the half the band uses.
 * ===========================================================================*/

/** The shape `EnvironmentService.describe()` returns. Only the first three
 *  fields are read here; the rest are named so it is obvious what exists. */
export type EnvironmentAnswer = {
  environment: string;
  environmentLabel: string;
  isProduction: boolean;
  /** The STAFF sentence ("You are logged into the Test environment"). The
   *  resident band does not use it, on purpose. See EnvironmentBanner.tsx. */
  banner?: string;
  outboundBlocked?: boolean;
  databaseStamp?: string | null;
  databaseStampMismatch?: boolean;
  mismatchWarning?: string;
};

/**
 * Ask the API what it is. `null` means "no answer", which is NOT the same as
 * "production" and must never be treated as it: the caller leaves whatever the
 * page was already saying alone.
 *
 * Bounded by an abort rather than left to the platform default. A cold API on a
 * council PC can take the better part of a minute to answer, and a promise that
 * is still outstanding then is a promise nothing will ever do anything with.
 */
export async function fetchEnvironment(timeoutMs = 6000): Promise<EnvironmentAnswer | null> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const r = await fetch(`${apiBase()}/environment`, {
      signal: ctrl.signal,
      headers: { 'X-Council-Code': COUNCIL_CODE },
    });
    clearTimeout(t);
    if (!r.ok) return null;
    const j: any = await r.json();
    // `isProduction` is the field the band branches on, so a body that does not
    // carry it is not an answer, however well-formed the rest of it looks.
    if (!j || typeof j.environment !== 'string' || typeof j.isProduction !== 'boolean') return null;
    return j as EnvironmentAnswer;
  } catch {
    return null;
  }
}

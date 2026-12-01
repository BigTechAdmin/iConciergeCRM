import 'reflect-metadata';
import { readFileSync } from 'fs';
import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { createFileLogger } from './logging/file-logger';
import { environment } from './config/environment';
import { installOutboundGuard } from './common/outbound-guard';
import { decideTls, databaseSecretFaults, recordStartupFaults, corsPolicy, originAllowed, bodyLimitFor } from './common/transport-policy';

async function bootstrap() {
  /*
   * ===========================================================================
   * THE FIRST THING THIS PROCESS DOES.
   * ===========================================================================
   * Before Nest is created, before a module is instantiated, before anything can
   * schedule a job: if this install is NOT production, refuse to open a
   * connection to anything outside this machine and its local network.
   *
   * The failure this prevents is the one that makes a council's front page. A
   * test environment is only useful with real data in it, so it is a restored
   * copy of production, so it holds four thousand residents' email addresses,
   * mobile numbers and push subscriptions. Somebody exercises an overdue-rates
   * reminder run to see what it looks like, and four thousand residents are told
   * their rates are overdue by a system that was never meant to talk to anyone.
   *
   * The declared gates inside the email, SMS, push and payment services are the
   * primary defence, and they are per-council and precise. THIS is the backstop
   * underneath them, for the code that never asked — a `fetch()` written next
   * year, a dependency that opens its own socket, a sender nobody remembered to
   * guard. See common/outbound-guard.ts for exactly what it allows and why.
   *
   * In production it does nothing whatsoever: it returns before patching a
   * single function, so a council's real system runs on the unmodified Node
   * networking stack, byte for byte.
   */
  installOutboundGuard();

  /* Build 56 (remediation plan SEC-01, SEC-02, SEC-04): TLS, CORS and the
     database secret, decided once in common/transport-policy.ts. A certificate
     that was named but cannot be read now STOPS the start, rather than serving
     sign-in over plain HTTP as it used to. Production faults that cannot be
     refused safely on an existing server are recorded for /ready and the
     operations checks, and each has a switch to make it fatal. */
  /* "Production" here is a server deployment: the production environment AND
     NODE_ENV=production, which the API's container image sets. A Windows
     single-machine install started by Start.bat does not set it, and its
     exposure is handled by Start-Secure.bat (the TLS front door). */
  const prod = environment().isProduction && process.env.NODE_ENV === 'production';
  const tlsDecision = decideTls(process.env, prod);
  const secretDecision = databaseSecretFaults(process.env, prod);
  for (const fatal of [tlsDecision.fatal, secretDecision.fatal]) {
    if (fatal) { new Logger('Bootstrap').error(fatal); process.exit(78); }
  }
  const httpsOptions = tlsDecision.httpsOptions;
  recordStartupFaults([...tlsDecision.faults, ...secretDecision.faults]);
  for (const f of [...tlsDecision.faults, ...secretDecision.faults]) new Logger('Security').error(`${f.message} ${f.fix}`);
  const cors = corsPolicy(process.env);
  const corsOption = (req: any, cb: (e: Error | null, o?: any) => void) => {
    const origin = req.headers?.origin as string | undefined;
    const host = (process.env.TRUST_PROXY && req.headers?.['x-forwarded-host']) || req.headers?.host || '';
    const ok = originAllowed(origin, String(host).split(',')[0].trim(), cors, prod);
    /* Credentials only for an origin on the list, which is what lets the
       session cookie reach POST /api/auth/session and nothing else. */
    cb(null, ok ? { origin: origin || false, credentials: !!origin, allowedHeaders: undefined, exposedHeaders: ['Content-Disposition', 'X-LGERP-Environment'] } : { origin: false });
  };
  // Optional file logging. With LOG_DIR unset this is undefined and Nest installs
  // its own ConsoleLogger exactly as today — a console window a council closes,
  // after which there is no record of anything. Built BEFORE the app so the
  // bootstrap lines reach the file too, which are the ones that matter when the
  // question is "why did it not start?".
  const fileLogger = createFileLogger();
  const app = await NestFactory.create<import('@nestjs/platform-express').NestExpressApplication>(AppModule, { rawBody: true, ...(httpsOptions ? { httpsOptions } : {}), ...(fileLogger ? { logger: fileLogger } : {}) });
  // Global input validation. With DTO-typed handlers it strips unknown properties
  // (whitelist) so nothing outside a declared shape can be mass-assigned; on the
  // `any`-typed handlers it is a safe no-op, and per-service column allow-lists
  // remain the primary mass-assignment guard.
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: false, transform: false }));
  // Raise the JSON body limit so photos/documents can be uploaded as base64
  // (service-request attachments). Individual files are additionally capped in
  // the service layer.
  // application/scim+json is JSON: Microsoft Entra's provisioning service sends it (WF-H8, /api/scim).
  app.enableCors(corsOption);
  /* Build 56 (SEC-05): the 30 MB limit is for signed-in requests. A request with
     no session gets 256 KB, or 12 MB on the public resident paths that take a
     photo, and is refused with 413 before its body is read. */
  app.use((req: any, res: any, next: any) => {
    const len = Number(req.headers?.['content-length'] || 0);
    const council = String(req.headers?.['x-council-code'] || process.env.DEFAULT_COUNCIL || '');
    const limit = bodyLimitFor(req, council);
    if (len > limit) { res.status(413).json({ statusCode: 413, message: `This request is too large (${Math.ceil(len / 1024)} KB; the limit here is ${Math.floor(limit / 1024)} KB).` }); return; }
    req.lgerpBodyLimit = limit;
    /* A body sent without a length (chunked) is counted as it arrives. */
    if (!len && limit < 30 * 1024 * 1024 && !['GET', 'HEAD', 'OPTIONS'].includes(String(req.method).toUpperCase())) {
      let seen = 0;
      req.on('data', (chunk: Buffer) => {
        seen += chunk.length;
        if (seen > limit && !res.headersSent) { res.status(413).json({ statusCode: 413, message: `This request is too large (the limit here is ${Math.floor(limit / 1024)} KB).` }); req.destroy(); }
      });
    }
    next();
  });
  app.useBodyParser('json', { limit: '30mb', type: ['application/json', 'application/scim+json'] });
  app.useBodyParser('urlencoded', { limit: '30mb', extended: true });
  // Accurate client IPs behind a proxy (for rate limiting) — only when the
  // platform explicitly says it sits behind a trusted proxy, so clients can't
  // spoof X-Forwarded-For to evade limits when there is no proxy.
  if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : process.env.TRUST_PROXY);
  // Baseline security headers on every response (dependency-free; chosen so they
  // don't break the SPA's cross-origin JSON/image fetches). HSTS only under TLS.
  // A Content-Security-Policy, which is the second layer under the sanitiser.
  //
  // A stored XSS was found and fixed in the knowledge base this pass: an article
  // body reached `dangerouslySetInnerHTML` and an `<iframe srcDoc>` preview, and
  // the staff bearer token lives in `localStorage`, so it was session theft. The
  // body is now sanitised server-side on write AND on serve. This is the belt to
  // that pair of braces: `script-src 'self'` would have stopped it dead on its
  // own, and it stops the next one too — including the variant nobody has thought
  // of yet, which is the whole argument for defence in depth.
  //
  // Notes on the specific directives, because each is load-bearing:
  //   * `'unsafe-inline'` is on style-src ONLY. The staff app styles inline
  //     throughout, so removing it is a large refactor; scripts do not, so
  //     script-src stays strict, and that is the one that matters for XSS.
  //   * `base-uri 'none'` blocks `<base href="javascript:">`, which is an
  //     injection route that survives a lot of tag allow-lists.
  //   * `frame-src 'self'` rather than 'none': the email preview is a sandboxed
  //     srcdoc iframe and 'none' would blank it.
  //   * `img-src` needs `data:` and `blob:` — photos and attachments are rendered
  //     from data URLs in several places.
  //   * `connect-src` is the one directive that cannot be fixed at 'self'. Behind
  //     the secure front door everything IS one origin, but the plain
  //     Start.bat shape serves the apps on :5173/:8081 and the API on :3000, so
  //     the browser would refuse every API call. CSP_CONNECT_SRC lets a
  //     deployment name its API origin; unset, we fall back to allowing any
  //     origin for connect only, which still leaves script-src doing the work.
  //   * Report-only mode (CSP_REPORT_ONLY=true) exists so a council can find out
  //     what a policy would break before it breaks it.
    // `img-src` must allow the API's origin, not just 'self'.
    //
    // Photos and attachments are served by the API, and in the plain Start.bat
    // shape that is a DIFFERENT origin from the page (:3000 against :5173/:8081).
    // A strict `img-src 'self'` therefore blocks every resident photo, every
    // attachment preview and every noticeboard image — silently, because a
    // blocked image looks exactly like a broken one. Same reasoning as
    // connect-src: behind the secure front door everything shares an origin and
    // this can be narrowed with CSP_IMG_SRC, but it cannot be strict by default.
    // script-src stays 'self' regardless, and script-src is the one that stops
    // code running.
  const cspConnect = process.env.CSP_CONNECT_SRC || "'self' http: https:";
  const csp = [
    "default-src 'self'",
    /* Build 39: plus the Google Maps origins, used only when the council turns Google on (see apps/web/serve.cjs). */
    "script-src 'self' https://maps.googleapis.com https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.ggpht.com https://*.googleusercontent.com blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    `img-src ${process.env.CSP_IMG_SRC || "'self' data: blob: http: https:"}`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    `connect-src ${cspConnect}`,
    "frame-src 'self'",
  ].join('; ');
  const cspHeader = process.env.CSP_REPORT_ONLY === 'true'
    ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy';
  app.use((_req: any, res: any, next: any) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    /* Build 40: see apps/web/serve.cjs. The payment and sign-in pages keep no-referrer on their own. */
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (process.env.CSP !== 'off') res.setHeader(cspHeader, csp);
    if (httpsOptions) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });
  /*
   * ===========================================================================
   * SAY WHICH ENVIRONMENT THIS IS, ON EVERY ANSWER AND IN /health.
   * ===========================================================================
   * A council's most expensive mistake with two environments is doing the right
   * thing in the wrong one. So the environment is on the wire everywhere it can
   * be: the staff banner, the resident banner, the launcher window titles, the
   * backup file names — and here, where a person checking a running server ends
   * up.
   *
   * Two things happen below.
   *
   * 1. `X-LGERP-Environment` on EVERY response. It costs one header, it is
   *    visible in a browser's network tab and in `curl -I`, and it is the
   *    fastest possible answer to "which server am I actually talking to?" when
   *    two are running on one machine on two ports.
   *
   * `/health`, `/ready` and `/metrics.json` each report the environment
   * THEMSELVES, in their own handlers — HealthController in app.module.ts and
   * common/ops.controller.ts. An earlier version of this merged the fields into
   * `/health` by wrapping `res.json` here, because app.module.ts was closed to
   * that change at the time. That wrapper is gone, and it should stay gone: a
   * middleware that rewrites a response BODY is a far worse thing to own than
   * the problem it solved, and the second reader of the environment is how the
   * two eventually disagree about which one answered.
   */
  const envHeader = environment();
  app.use((req: any, res: any, next: any) => {
    res.setHeader('X-LGERP-Environment', envHeader.name);
    next();
  });

  // Sanitize unexpected errors so internal detail never reaches clients.
  app.useGlobalFilters(new AllExceptionsFilter());
  const port = Number(process.env.PORT ?? 3000);
  // Bind address. Behind the secure front door (Start-Secure.bat) this is
  // 127.0.0.1, so the ONLY way in is through the proxy — which is precisely what
  // makes TRUST_PROXY safe to set: a client that could forge X-Forwarded-For
  // cannot reach this listener at all. The two settings belong together, and the
  // secure launcher is the only thing that sets either. Unset, it stays on every
  // interface, which is what a single-machine pilot needs.
  const host = process.env.HOST || '0.0.0.0';
  /*
   * ===========================================================================
   * THE PORT IS ALREADY TAKEN, AND WHY THAT IS THE MOST EXPENSIVE THING
   * THIS PROCESS CAN GET WRONG.
   * ===========================================================================
   * Closing a console window does not reliably stop what it started, so the
   * ordinary morning is that yesterday's API is still listening on 3000 when
   * Start.bat runs again. Without the catch below, this process died here with a
   * raw Node stack trace in a window nobody reads, the OLD process went on
   * answering /health with the OLD build, and the launcher printed
   * "The server is up." That is the single most common "it's not working" report
   * on this project, and every hour spent on one of them was spent looking at a
   * build that was never started.
   *
   * The API deliberately does NOT do what apps/web/serve.cjs and
   * apps/mobile/serve.cjs do. They call claimPort(), which stops a previous
   * process of our own and otherwise steps aside onto the next free port. Both
   * halves of that are wrong here. Stepping aside would put the API on 3001,
   * where no browser, no launcher and no front door is looking for it, so the
   * product would be just as down and harder to explain. And stopping the holder
   * cannot work when the holder is the boot-time scheduled task: it runs as
   * SYSTEM, and taskkill from an ordinary operator's window is refused.
   *
   * So this says what happened, names the port, names the two things that are
   * actually holding it, and stops. A server that refuses to start is a problem
   * an operator can see; a server that was never started while another answers
   * for it is not.
   */
  try {
    await app.listen(port, host);
  } catch (e: any) {
    const code = (e && (e.code || e.errno)) || '';
    if (code === 'EADDRINUSE' || /EADDRINUSE/.test(String((e && e.message) || ''))) {
      new Logger('Bootstrap').error(
        `Port ${port} is already in use, so the LGERP API did NOT start. Something else is answering on it.`);
      console.error('');
      console.error('  ====================================================================');
      console.error(`   THE LGERP SERVER DID NOT START. PORT ${port} IS ALREADY IN USE.`);
      console.error('  ====================================================================');
      console.error('');
      console.error('   Another program already has that port, and it is almost always an');
      console.error('   LGERP server that was started earlier and never stopped. Closing a');
      console.error('   window does not always stop what it started.');
      console.error('');
      console.error('   IMPORTANT: the older server is still answering, so the app will look');
      console.error('   like it is working. It is running the build it was started with, not');
      console.error('   this one, so anything you have just installed or changed is NOT in');
      console.error('   what you are looking at.');
      console.error('');
      console.error('   What to do:');
      console.error('     1. Close EVERY window titled SERVER, including any left from an');
      console.error('        earlier attempt, and then start LGERP again.');
      console.error('     2. If LGERP was installed to start at boot (Install-Service.bat),');
      console.error('        it is already running and you do not need Start.bat at all.');
      console.error('        Open the staff app in your browser instead. To stop it, run');
      console.error('        Uninstall-Service.bat as administrator.');
      console.error('     3. If some other program needs that port, set a different one in');
      console.error('        local-config.ps1:   $env:PORT = \'3001\'');
      console.error('');
      console.error('   Check which build is really answering:  http://localhost:'
        + port + '/health');
      console.error('');
      process.exit(1);
    }
    throw e;
  }
  const scheme = httpsOptions ? 'https' : 'http';
  // The environment is named in the FIRST line a person reads in the server
  // window, because that window is what a council looks at when it is not sure
  // which of the two systems it started. Production says nothing extra — a line
  // that appears on every install is a line nobody reads.
  new Logger('Bootstrap').log(
    `LGERP API listening on ${scheme}://${host}:${port}`
    + (envHeader.isProduction ? '' : `  —  ${envHeader.label.toUpperCase()} ENVIRONMENT: nothing sent from here will reach a real person.`));
  writeRouteManifest(app);
}

/**
 * Opt-in route manifest: with LGERP_ROUTE_MANIFEST set to a file path, write out
 * every route this process actually serves and nothing else.
 *
 * WHY THIS EXISTS
 * -----------------------------------------------------------------------------
 * The security suite has to prove that a resident cannot reach another
 * resident's information across the WHOLE resident surface, not across the
 * surface somebody remembered to type into a test. A hand-written endpoint list
 * goes stale silently: an endpoint added on a Tuesday is not covered, nothing
 * fails, and the gap is invisible until it is a breach. Reading the routes out
 * of the router closes that, because a route that exists is in this file whether
 * or not anybody thought about it — `db/securitytest.js` then refuses to pass
 * while any resident-reachable route is unaccounted for.
 *
 * WHY A FILE AND NOT AN ENDPOINT
 * A `/__routes` endpoint would be a permanent map of the application served to
 * whoever asked, and every such endpoint eventually ships switched on. A file
 * written at startup only when an environment variable names one has no HTTP
 * surface at all: with the variable unset — which is every install — this
 * function reads one `process.env` value and returns.
 *
 * It is derived from the Express router the app is already serving on, so it
 * reflects the routes as REGISTERED (real paths, real methods), not as written
 * in a decorator that a global prefix or a module wiring mistake might not have
 * turned into what you assumed.
 */
function writeRouteManifest(app: any) {
  const out = process.env.LGERP_ROUTE_MANIFEST;
  if (!out) return;
  try {
    const stack = app.getHttpAdapter().getInstance()?._router?.stack || [];
    const routes: { method: string; path: string }[] = [];
    for (const layer of stack) {
      const route = layer?.route;
      if (!route?.path) continue;
      const paths = Array.isArray(route.path) ? route.path : [route.path];
      for (const p of paths) {
        for (const m of Object.keys(route.methods || {})) {
          if (m === '_all') continue;
          routes.push({ method: m.toUpperCase(), path: String(p) });
        }
      }
    }
    routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
    require('fs').writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), routes }, null, 2));
    new Logger('Bootstrap').log(`Route manifest written to ${out} (${routes.length} routes)`);
  } catch (e: any) {
    // Never let a diagnostic stop the server from serving.
    new Logger('Bootstrap').warn(`Could not write the route manifest: ${e?.message}`);
  }
}
/*
 * A bare `bootstrap()` left every start-up failure as an unhandled promise
 * rejection: a raw stack trace, no sentence, and under some Node versions an
 * exit code of 0, which tells a supervisor that a server which never started
 * finished successfully. Whatever went wrong, the process must say so in one
 * line an operator can act on and then exit non-zero.
 *
 * EADDRINUSE is handled above, with the detail that case deserves, and never
 * reaches here.
 */
bootstrap().catch((e: any) => {
  const message = (e && (e.message || e.toString())) || 'an unknown error';
  console.error('');
  console.error('  The LGERP server could not start.');
  console.error('  ' + message);
  console.error('');
  console.error('  The most common causes are that PostgreSQL is not running, that');
  console.error('  DATABASE_URL in local-config.ps1 is wrong, or that the database has not');
  console.error('  been set up yet (run Setup.bat once).');
  console.error('');
  if (e && e.stack) console.error(e.stack);
  process.exit(1);
});

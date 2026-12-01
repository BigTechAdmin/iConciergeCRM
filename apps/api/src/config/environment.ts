/* =============================================================================
 * environment.ts — is this install PRODUCTION, or is it a copy people play with?
 *
 * =============================================================================
 * WHY THIS FILE EXISTS
 * =============================================================================
 * A council cannot rehearse a rates run, an upgrade or a notification campaign
 * against invented data — the answer it gets would be about the invented data.
 * So a test environment is a COPY OF PRODUCTION, and a copy of production is
 * every resident's email address, every mobile number and every push
 * subscription the council holds.
 *
 * Which produces the one failure this whole feature exists to make impossible:
 *
 *     Somebody exercises an overdue-rates reminder run, or a service-request
 *     status notification, or an outage broadcast, in the TEST environment —
 *     and four thousand residents receive it.
 *
 * That is not a defect report. It is the council's front page, an OAIC
 * notification, and a year of residents switching notifications off. Everything
 * in `../common/outbound-guard.ts` hangs off the two functions below.
 *
 * =============================================================================
 * WHERE THE ANSWER COMES FROM, AND WHY THERE
 * =============================================================================
 * `LGERP_ENVIRONMENT`, in the environment of the API process — which on a
 * council PC means `local-config.ps1`, written by Setup, sitting beside
 * `TENANT_REGISTRY` and `DEFAULT_COUNCIL`.
 *
 * It is deliberately NOT in the database, and that is the important half:
 *
 *   • A test database IS a restored copy of the production database. Anything
 *     stored inside it is copied along with it, so a database-held flag would
 *     arrive at the test install saying "production" — at exactly the moment
 *     the whole copy is about to be experimented with. A refresh would have to
 *     remember to flip it, and "remember to" is what this feature exists to
 *     remove.
 *   • It is not an application SETTING, because a setting has a screen, and a
 *     screen has somebody who can switch outbound sending back on in test at
 *     4:55pm on a Friday. There is no such button anywhere in this product.
 *
 * The database DOES carry a stamp (`platform.environment_stamp`, migration
 * 0237), but it is used the other way round: as a second opinion that can only
 * ever make the system SAFER. See `environment.service.ts` — outbound is
 * permitted only when the process environment AND the database stamp both say
 * production. A restored copy that still carries production's stamp, served by
 * a process configured as test, is blocked by the process. A production process
 * accidentally pointed at the test database is blocked by the stamp. Neither
 * alone is trusted.
 *
 * =============================================================================
 * THE DEFAULTS, WHICH ARE NOT SYMMETRICAL, AND WHY
 * =============================================================================
 * Two different "wrong value" cases, and they need OPPOSITE answers.
 *
 *   NOTHING SET AT ALL  ⇒  PRODUCTION.
 *     Every install that exists today has no LGERP_ENVIRONMENT, and every one
 *     of them is a production install. If an absent value meant "test", this
 *     build would ship and silently stop every rate notice, every overdue
 *     reminder and every service-request update in the field, at every council,
 *     with nothing on any screen saying why. A system that quietly stops
 *     sending is its own disaster — a slower one, but a real one.
 *
 *   SET, BUT TO SOMETHING THIS CODE DOES NOT RECOGNISE  ⇒  NOT PRODUCTION.
 *     Somebody typed the variable on purpose. The only reason to type it is to
 *     say "this one is not the real system" — nobody adds a line to
 *     local-config.ps1 in order to say the thing that is already true by
 *     default. So `LGERP_ENVIRONMENT=tst`, `=Test `, `=uat`, `=training` and
 *     `=sandpit` are all treated as non-production and named by what they say.
 *     Guessing "production" here on a typo is the guess that sends four
 *     thousand emails; guessing "not production" costs a council a loud banner
 *     and a line in the log until they fix the spelling.
 *
 * A NON-PRODUCTION ENVIRONMENT KEEPS ITS OWN NAME. iConciergeCRM says "You are
 * logged into the Test environment", and a council that runs a training
 * environment for new starters wants it to say Training. So the value is the
 * label, not just a boolean — but every non-production value behaves identically
 * where it matters: nothing may reach a real person.
 * ===========================================================================*/

/** What the rest of the product asks for. `name` is the normalised value
 *  ('production', 'test', 'training', …); `isProduction` is the only thing the
 *  outbound guard ever branches on. */
export type EnvironmentInfo = {
  /** Lower-case, sanitised. 'production' when nothing is configured. */
  name: string;
  /** Title-case, for a banner: 'Test', 'Training', 'Pre-production'. */
  label: string;
  /** The ONE question that decides whether anything may leave the machine. */
  isProduction: boolean;
  /** The banner sentence, written once here so the staff app, the resident app
   *  and the launcher windows cannot drift apart. iConcierge's own wording. */
  banner: string;
  /** True when LGERP_ENVIRONMENT held something this code did not recognise, so
   *  the reason for a surprising banner is discoverable rather than mysterious. */
  unrecognised: boolean;
};

/**
 * The values that mean "this is the real system". Deliberately a short, closed
 * list: everything else is treated as non-production (see the header).
 */
const PRODUCTION_WORDS = new Set(['production', 'prod', 'prd', 'live']);

/** Values a council is likely to type that we recognise as non-production and
 *  can label nicely. Anything NOT here is still non-production — this list only
 *  affects the words on the banner, never the behaviour. */
const KNOWN_NON_PRODUCTION: Record<string, string> = {
  test: 'Test',
  tst: 'Test',
  uat: 'UAT',
  staging: 'Staging',
  stage: 'Staging',
  training: 'Training',
  train: 'Training',
  sandpit: 'Sandpit',
  sandbox: 'Sandbox',
  dev: 'Development',
  development: 'Development',
  preprod: 'Pre-production',
  'pre-production': 'Pre-production',
};

/** Strip a configured value down to something safe to print in a banner and to
 *  put in a log line. Never throws; an empty result means "nothing was set". */
function sanitise(raw: string | undefined | null): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    // A banner is rendered as text in two apps and written into a window title.
    // Restricting the charset here means nothing downstream has to think about
    // what a council pasted into a configuration file.
    .replace(/[^a-z0-9 _-]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 32);
}

function titleCase(v: string): string {
  return v.replace(/(^|[\s_-])([a-z])/g, (_m, sep, ch) => sep + ch.toUpperCase()).replace(/[_-]/g, ' ').trim();
}

/**
 * Resolve the environment from a set of variables (defaults to this process's).
 *
 * Pure and cheap, and takes its input as an argument, so the test suite can
 * exercise every case without spawning a server per case.
 */
export function resolveEnvironment(env: NodeJS.ProcessEnv = process.env): EnvironmentInfo {
  const raw = sanitise(env.LGERP_ENVIRONMENT);

  // Nothing configured. This is every install that exists today, and every one
  // of them is real. See the header: the asymmetry is the whole design.
  if (!raw) {
    return {
      name: 'production',
      label: 'Production',
      isProduction: true,
      banner: '',
      unrecognised: false,
    };
  }

  if (PRODUCTION_WORDS.has(raw)) {
    return { name: 'production', label: 'Production', isProduction: true, banner: '', unrecognised: false };
  }

  const known = KNOWN_NON_PRODUCTION[raw];
  const label = known ?? titleCase(raw);
  return {
    name: raw,
    label,
    isProduction: false,
    // The exact sentence iConciergeCRM puts across the top of every screen. It
    // is short, it is in the second person, and it says which environment — all
    // three matter to somebody who has two browser windows open.
    banner: `You are logged into the ${label} environment`,
    unrecognised: !known,
  };
}

/**
 * The environment of THIS process, resolved once.
 *
 * Cached deliberately. It is read on the send path of every email, text message
 * and push notification, and — more importantly — a value that could change
 * under a running process is a value somebody could change under a running
 * process. It is fixed at boot, exactly like the database it is connected to.
 */
let cached: EnvironmentInfo | null = null;

export function environment(): EnvironmentInfo {
  if (!cached) cached = resolveEnvironment();
  return cached;
}

/** Tests only: forget the cached answer so a suite can exercise both. Never
 *  called by the product — see the note above about values that can change. */
export function resetEnvironmentCacheForTests(): void {
  cached = null;
}

/** The one-line summary `/health`, `/ready` and `/metrics.json` all report, and
 *  the shape both front ends read. Kept here so there is one description of the
 *  environment in the whole product rather than four that can disagree. */
export function environmentSummary(): {
  environment: string;
  environmentLabel: string;
  isProduction: boolean;
  banner: string;
  outboundBlocked: boolean;
} {
  const e = environment();
  return {
    environment: e.name,
    environmentLabel: e.label,
    isProduction: e.isProduction,
    banner: e.banner,
    // Said out loud, not inferred. "Is this the environment that emails people?"
    // is the question, and a client should not have to derive it from a name.
    outboundBlocked: !e.isProduction,
  };
}

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { environment, environmentSummary } from './environment';
import {
  blockedConnectionCount,
  registerStampProbe,
  registerWithheldRecorder,
  withheldSummary,
  type WithheldEntry,
} from '../common/outbound-guard';

/* =============================================================================
 * environment.service.ts — the database's half of the environment answer.
 *
 * `environment.ts` answers from the PROCESS's configuration and is deliberately
 * dependency-free, because it is read on the send path of every message and
 * because the test suite has to be able to exercise every case without a
 * database. This service is the part that needs one:
 *
 *   • it reads `platform.environment_stamp` — the database's own record of which
 *     environment it belongs to — and hands it to the outbound guard as a second
 *     opinion (see outboundGateFor);
 *   • it writes the withheld ledger, so the block is visible after a restart;
 *   • it answers the screens.
 *
 * WHY IT REGISTERS ITSELF WITH THE GUARD RATHER THAN BEING INJECTED INTO IT.
 * The guard is imported by the email service, the push service, the native push
 * service, the notification service and the payment gateway — five modules that
 * have nothing else in common. Threading a Nest provider through all of them
 * would put a dependency-injection edge between "I am about to send an email"
 * and "may I?", and the whole design depends on that question being answerable
 * from anywhere, cheaply, without anybody having had to wire it up. So the guard
 * holds two optional callbacks and this service fills them in at start-up.
 *
 * THE STAMP IS CACHED, AND THE CACHE IS SHORT. It is read before every send, and
 * a query per email is a query per email — but a value cached for the life of the
 * process would keep saying "production" for hours after a refresh had turned the
 * database into a copy. Sixty seconds is long enough to be free under a bulk run
 * and short enough that the dangerous window after a restore closes on its own.
 * ===========================================================================*/

const STAMP_TTL_MS = 60_000;

@Injectable()
export class EnvironmentService implements OnModuleInit {
  private readonly log = new Logger('EnvironmentService');
  private readonly stampCache = new Map<string, { at: number; value: string | null }>();

  constructor(private readonly tenant: TenantService) {}

  onModuleInit(): void {
    registerStampProbe((council) => this.stampFor(council));
    registerWithheldRecorder((council, entry) => this.recordWithheld(council, entry));

    const e = environment();
    if (!e.isProduction) {
      // Said once, at start-up, at warn level, whatever else is going on. The
      // one thing worse than a test system that sends is a test system nobody
      // realises is a test system.
      this.log.warn(
        `iConciergeCRM is running as the ${e.label} environment. Nothing sent from this install will reach a real person: `
        + 'email, text messages, push alerts and payment-gateway calls are all blocked. '
        + 'Set LGERP_ENVIRONMENT=production in local-config.ps1 for the council\'s real system.');
    }
    if (e.unrecognised) {
      // The asymmetry in environment.ts means a typo lands here rather than in
      // production, which is the safe direction — but "safe" is not "intended",
      // and a council whose live system has quietly stopped sending deserves to
      // find the reason in the first thing it reads.
      this.log.error(
        `LGERP_ENVIRONMENT is set to "${e.name}", which is not a value this build recognises. It has been treated as `
        + 'a NON-PRODUCTION environment, so NOTHING IS BEING SENT — no email, no text messages, no push alerts. '
        + 'If this is the council\'s real system, set LGERP_ENVIRONMENT=production (or remove the line entirely) '
        + 'in local-config.ps1 and restart the server.');
    }
  }

  /**
   * What this council's database says it is. `null` means "no opinion", which is
   * how a database migrated by an older build answers, and it blocks nothing —
   * see the note on `outboundGateFor` about why this is the one place that does
   * not fail closed.
   */
  async stampFor(council: string): Promise<string | null> {
    const key = String(council || '').toUpperCase();
    const hit = this.stampCache.get(key);
    if (hit && Date.now() - hit.at < STAMP_TTL_MS) return hit.value;
    let value: string | null = null;
    try {
      const rows = await this.tenant.query<any>(council,
        `SELECT environment FROM platform.environment_stamp WHERE superseded_at IS NULL LIMIT 1`);
      value = rows[0]?.environment ? String(rows[0].environment) : null;
    } catch {
      // A database from before migration 0237, or one that is simply unreachable
      // at this instant. Either way there is no opinion to report.
      value = null;
    }
    this.stampCache.set(key, { at: Date.now(), value });
    return value;
  }

  /** Persist one refusal. Best effort: the in-process tally in the guard is the
   *  answer that must not depend on a write succeeding. */
  private async recordWithheld(council: string, entry: WithheldEntry): Promise<void> {
    await this.tenant.query(council,
      `INSERT INTO platform.outbound_withheld (environment, channel, recipient, summary, reason)
       VALUES ($1,$2,$3,$4,$5)`,
      [entry.environment, entry.channel, entry.target, entry.summary,
        `Withheld by the ${entry.environment} environment — nothing left this machine.`]);
  }

  /**
   * What both front ends and `/health` report.
   *
   * `databaseStamp` is included on purpose even though it is usually the same as
   * `environment`: the moment they differ is the moment somebody has pointed a
   * server at the wrong database, and that is a fact you want on a screen rather
   * than in a log file nobody opens.
   */
  async describe(council?: string | null): Promise<Record<string, any>> {
    const summary = environmentSummary();
    const stamp = council ? await this.stampFor(council) : null;
    const mismatch = !!(stamp && stamp.toLowerCase() !== summary.environment.toLowerCase());
    return {
      ...summary,
      databaseStamp: stamp,
      /** True when the server and the database disagree about what they are.
       *  Outbound is blocked whenever this is true, whichever way round it is. */
      databaseStampMismatch: mismatch,
      mismatchWarning: mismatch
        ? `This server is configured as "${summary.environment}" but the database it is connected to is stamped `
          + `"${stamp}". Nothing will be sent until they agree — check LGERP_ENVIRONMENT in local-config.ps1 and `
          + 'which database it points at.'
        : '',
      blockedConnections: blockedConnectionCount(),
      copyTaken: summary.isProduction || !council ? '' : await this.copyTaken(council),
      switchTo: EnvironmentService.otherEnvironments(summary.environment),
    };
  }

  /* THE OTHER ENVIRONMENTS A SIGN-IN SCREEN MAY OFFER (11 November, Changes for
     Claude v1: "The login screen should have a tickbox option to allow a user to
     login to test rather than production").
     Each install is told the staff web address of the others in its
     configuration file (LGERP_PRODUCTION_STAFF_URL, LGERP_TEST_STAFF_URL,
     LGERP_TRAINING_STAFF_URL). The sign-in box takes the officer to that
     address; it never signs anybody in to a different server from this one,
     and a password never travels in it. Nothing configured means nothing
     offered. Only http(s) addresses are accepted. */
  static otherEnvironments(current: string): Array<{ environment: string; label: string; url: string }> {
    const known: Array<[string, string, string | undefined]> = [
      ['production', 'Production', process.env.LGERP_PRODUCTION_STAFF_URL],
      ['test', 'Test', process.env.LGERP_TEST_STAFF_URL],
      ['training', 'Training', process.env.LGERP_TRAINING_STAFF_URL],
    ];
    return known
      .filter(([name, , url]) => name !== String(current || '').toLowerCase() && !!url && /^https?:\/\/[^\s"'<>]+$/i.test(String(url).trim()))
      .map(([environment, label, url]) => ({ environment, label, url: String(url).trim() }));
  }

  /**
   * One sentence for the banner on a test or training copy: when it was copied
   * from production, and at which point in the year (WP18.02, migration 0337).
   * Nothing about WHICH database it came from or who ran it, because the
   * banner is shown before anybody signs in.
   */
  private async copyTaken(council: string): Promise<string> {
    try {
      const r = (await this.tenant.query<any>(council,
        `SELECT finished_at, refresh_point FROM platform.environment_refresh
          WHERE outcome='ok' AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1`))[0];
      if (!r) return '';
      const day = new Date(r.finished_at).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Australia/Sydney' });
      const at: Record<string, string> = { year_end: ', at year end', rate_strike: ', after the rate strike', revaluation: ', after the revaluation' };
      return `Copied from production on ${day}${at[r.refresh_point] || ''}.`;
    } catch {
      return '';
    }
  }

  /** The ledger, for Administration → System Health and for the test suite:
   *  what this environment refused to send, and how much of it. */
  async withheld(council: string): Promise<Record<string, any>> {
    const live = withheldSummary();
    let persisted: any[] = [];
    let totals: any[] = [];
    try {
      persisted = await this.tenant.query<any>(council,
        `SELECT occurred_at AS "at", environment, channel, recipient, summary, reason
           FROM platform.outbound_withheld ORDER BY occurred_at DESC LIMIT 50`);
      totals = await this.tenant.query<any>(council,
        `SELECT channel, count(*)::int AS withheld FROM platform.outbound_withheld GROUP BY channel ORDER BY 2 DESC`);
    } catch { /* pre-0237 database: the in-process numbers below still answer */ }
    const total = totals.reduce((n, r) => n + Number(r.withheld || 0), 0);
    return {
      environment: live.environment,
      isProduction: live.isProduction,
      /** The sentence the whole feature exists to be able to say. */
      statement: live.isProduction
        ? 'This is the production environment. Notifications, emails, text messages and payments are sent normally.'
        : total
          ? `This environment has withheld ${total.toLocaleString()} outbound message${total === 1 ? '' : 's'}. `
            + 'None of them left this machine, and no resident received anything.'
          : 'This environment blocks all outbound sending. Nothing has been withheld yet because nothing has tried to send.',
      totalWithheld: total,
      byChannel: totals,
      recent: persisted.length ? persisted : live.recent,
      sinceStartup: live.totals,
      blockedConnections: blockedConnectionCount(),
    };
  }
}

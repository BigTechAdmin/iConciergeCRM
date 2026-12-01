import { BadRequestException, Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { TenantService } from '../database/tenant.service';
import { TtlCache } from '../common/ttl-cache';
import { ABSOLUTE_MIN_LENGTH, PasswordVerdict, describePolicy, evaluatePassword } from './password-policy';

/* =============================================================================
 * The database half of the password rules: the council's configured minimum,
 * the reuse check, and the history that makes the reuse check possible.
 *
 * password-policy.ts is pure and knows nothing about a database. This file adds
 * the two things that need one, and is the single place any password is allowed
 * to be accepted from — staff and resident alike.
 *
 * ONE RULE FOR BOTH AUDIENCES. This was a real decision and it went the strict
 * way. The tempting split is "staff are professionals on managed devices, so
 * hold them to more; residents are the public, so hold them to less". It is
 * wrong here, because of what a resident account actually reaches: their rates
 * account and its full ledger, a card payment form, a hardship application
 * containing their financial circumstances, their address, their phone number,
 * and every service request they have ever lodged. A weaker rule for residents
 * is a statement that their data matters less than a staff member's, and it
 * would be the council's data-breach notification either way. Two rules would
 * also mean two implementations, and two implementations drift.
 *
 * WHY IT IS A PLAIN SINGLETON — same reasoning as secret-store.ts: it is needed
 * by AuthService and PortalService, which sit in modules that are deliberately
 * not connected, and it holds no per-request state.
 * ===========================================================================*/

const log = new Logger('PasswordStore');

/** The policy row changes when an administrator saves a form; a few seconds of
 *  staleness on the password-change path is invisible and saves a query per
 *  keystroke on the strength meter. */
const POLICY_TTL_MS = 15_000;

export interface PasswordSubject {
  /** 'staff' → platform.app_user; 'resident' → property.portal_account. */
  kind: 'staff' | 'resident';
  /** Null when the account does not exist yet (resident registration). */
  id: string | null;
  /** Everything the person's own account is known by, for the context check. */
  identifiers: (string | null | undefined)[];
}

interface CouncilPolicy {
  minLength: number;
  historyDepth: number;
  /** The council's own name and code, for the "not the organisation's name" rule. */
  organisation: string[];
}

const FALLBACK: CouncilPolicy = { minLength: ABSOLUTE_MIN_LENGTH, historyDepth: 5, organisation: [] };

export class PasswordStore {
  private readonly cache = new TtlCache<CouncilPolicy>(64);

  private key(council: string) { return String(council || '').toUpperCase(); }

  /**
   * Read the council's settings.
   *
   * Falls back to the shipped defaults on ANY error, including "migration 0195
   * has not run yet". A database mid-upgrade must still be able to change a
   * password — failing closed here would mean an upgrade that stalls locks
   * everybody out of the one action that would let them recover. This mirrors
   * exactly what AuthPolicyService does, and for the same reason.
   */
  async policy(tenant: TenantService, council: string): Promise<CouncilPolicy> {
    const k = this.key(council);
    const hit = this.cache.get(k);
    if (hit) return hit;
    let value = FALLBACK;
    try {
      const row = (await tenant.query<any>(council,
        `SELECT p.password_min_length AS "minLength", p.password_history_depth AS "historyDepth",
                (SELECT name FROM platform.council LIMIT 1) AS "councilName",
                (SELECT code::text FROM platform.council LIMIT 1) AS "councilCode"
           FROM platform.auth_policy p WHERE p.id=1`))[0];
      if (row) {
        value = {
          minLength: Math.max(ABSOLUTE_MIN_LENGTH, Number(row.minLength) || ABSOLUTE_MIN_LENGTH),
          historyDepth: Math.max(0, Math.min(24, Number(row.historyDepth ?? 5))),
          organisation: [row.councilName, row.councilCode].filter(Boolean),
        };
      }
    } catch {
      /* defaults — see above */
    }
    this.cache.set(k, value, POLICY_TTL_MS);
    return value;
  }

  invalidate(council: string) { this.cache.delete(this.key(council)); }

  /** The rules, for a screen that wants to state them before somebody types. */
  async describe(tenant: TenantService, council: string) {
    const p = await this.policy(tenant, council);
    return describePolicy(p.minLength);
  }

  /**
   * Score a candidate WITHOUT touching the database beyond the policy row.
   *
   * The strength meter calls this. It deliberately does not run the reuse check:
   * a meter that fires a bcrypt comparison per keystroke is a denial-of-service
   * tool wearing a progress bar, and "you have used this before" is a message
   * that belongs at Save, not while somebody is still typing.
   */
  async strength(tenant: TenantService, council: string, password: string, subject?: Partial<PasswordSubject>): Promise<PasswordVerdict> {
    const p = await this.policy(tenant, council);
    return evaluatePassword(password, {
      minLength: p.minLength,
      identifiers: subject?.identifiers ?? [],
      organisation: p.organisation,
    });
  }

  /**
   * The gate. Throws BadRequestException with a sentence the person can act on,
   * or returns quietly.
   *
   * `enforceContext: false` is the ADMINISTRATOR-SET case and the one place the
   * rules are relaxed, so the reasoning belongs here rather than in a commit
   * message. When an administrator types an initial password for a new starter,
   * or resets one for somebody who has locked themselves out, that string is not
   * that person's password — it is a hand-over secret, spoken over a desk or a
   * phone, and `must_change_password` (which AuthGuard now genuinely enforces)
   * means it stops working the moment they sign in with it. NIST treats such a
   * temporary enrolment secret separately from a memorised secret for exactly
   * this reason. So it still has to clear the LENGTH floor and the blocklist —
   * an administrator must not be able to hand out `Password1` — but it is not
   * held to "must not resemble the new starter's own name", which in practice
   * produces an administrator retyping a throwaway string three times while the
   * new starter waits, and buys nothing, because the string is designed to live
   * for about ninety seconds.
   */
  async assertAcceptable(
    tenant: TenantService,
    council: string,
    subject: PasswordSubject,
    password: string,
    opts: { enforceContext?: boolean } = {},
  ): Promise<void> {
    const p = await this.policy(tenant, council);
    const verdict = evaluatePassword(password, {
      minLength: p.minLength,
      identifiers: opts.enforceContext === false ? [] : subject.identifiers,
      organisation: opts.enforceContext === false ? [] : p.organisation,
    });
    if (!verdict.ok) throw new BadRequestException(verdict.message || 'That password cannot be used.');
    if (subject.id && p.historyDepth > 0) {
      if (await this.wasUsedBefore(tenant, council, subject, password, p.historyDepth)) {
        throw new BadRequestException(
          'This account has used that password before. Choose one it has not used — reusing an old password undoes the reason for changing it.');
      }
    }
  }

  /**
   * Has this account had this password before?
   *
   * The comparison happens in PostgreSQL with `crypt`, exactly as sign-in does,
   * because the history holds bcrypt hashes and nothing else — storing anything
   * reversible would turn a history table into a list of every password each
   * person has ever chosen, which is a far worse thing to hold than the current
   * one. The cost is one bcrypt verification per remembered password, paid only
   * when somebody changes a password.
   *
   * The CURRENT password is covered too: `recordChange` writes each new hash
   * into the history as it is set, so the newest history row IS the current
   * password. A separate check against the live column would be redundant and
   * would drift.
   */
  private async wasUsedBefore(
    tenant: TenantService, council: string, subject: PasswordSubject, password: string, depth: number,
  ): Promise<boolean> {
    const table = subject.kind === 'staff' ? 'platform.password_history' : 'platform.portal_password_history';
    const column = subject.kind === 'staff' ? 'user_id' : 'account_id';
    const liveTable = subject.kind === 'staff' ? 'platform.app_user' : 'property.portal_account';
    try {
      const hit = (await tenant.query<any>(council,
        `WITH recent AS (
           SELECT password_hash FROM ${table} WHERE ${column}=$1 ORDER BY set_at DESC LIMIT $3
         )
         SELECT 1 AS hit FROM recent WHERE password_hash = crypt($2, password_hash)
         UNION ALL
         -- Belt and braces for accounts that predate the history table: their
         -- current password has never been recorded, and "you may not change
         -- your password to the one you already have" must hold from day one
         -- rather than from the second change.
         SELECT 1 FROM ${liveTable} WHERE id=$1 AND password_hash IS NOT NULL AND password_hash = crypt($2, password_hash)
         LIMIT 1`,
        [subject.id, password, depth]))[0];
      return !!hit;
    } catch (e: any) {
      // A database that has not run migration 0195. Allowing the change is the
      // right failure: refusing every password change on an un-migrated database
      // is a far worse outcome than permitting a reuse.
      log.debug?.(`${council}: password history unavailable (${e?.message || e}); reuse not checked.`);
      return false;
    }
  }

  /**
   * Record that a password has just been set.
   *
   * Called AFTER the update, inside the same client where there is one, so the
   * history cannot record a password that was never actually stored. Trimmed to
   * the configured depth on every write — an untrimmed history is an
   * ever-growing list of bcrypt hashes belonging to one person, which is a
   * liability that grows without anybody deciding it should.
   *
   * Never throws. A failure here must not turn a successful password change into
   * an error the person will interpret as "it didn't work", and then repeat.
   */
  async recordChange(
    tenant: TenantService, council: string, subject: PasswordSubject, client?: PoolClient,
  ): Promise<void> {
    if (!subject.id) return;
    const p = await this.policy(tenant, council).catch(() => FALLBACK);
    const table = subject.kind === 'staff' ? 'platform.password_history' : 'platform.portal_password_history';
    const column = subject.kind === 'staff' ? 'user_id' : 'account_id';
    const liveTable = subject.kind === 'staff' ? 'platform.app_user' : 'property.portal_account';
    const run = async (q: (sql: string, params: any[]) => Promise<any>) => {
      await q(`INSERT INTO ${table} (${column}, password_hash) SELECT id, password_hash FROM ${liveTable} WHERE id=$1 AND password_hash IS NOT NULL`, [subject.id]);
      await q(
        `DELETE FROM ${table}
          WHERE ${column}=$1
            AND id NOT IN (SELECT id FROM ${table} WHERE ${column}=$1 ORDER BY set_at DESC, id DESC LIMIT $2)`,
        [subject.id, Math.max(1, p.historyDepth)]);
      await q(`UPDATE ${liveTable} SET password_changed_at=now() WHERE id=$1`, [subject.id]);
    };
    try {
      if (client) await run(async (sql, params) => client.query(sql, params));
      else await run(async (sql, params) => tenant.query(council, sql, params));
    } catch (e: any) {
      log.warn(`${council}: could not record the password change for ${subject.kind} ${subject.id} (${e?.message || e}). The new password is in force; only the reuse history is affected.`);
    }
  }
}

export const passwords = new PasswordStore();

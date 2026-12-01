/* =============================================================================
 * password-link.service.ts: a one-time link to set a resident app password.
 *
 * An officer on the customer record presses Generate Password and chooses
 * "Email a link". The resident gets an email with a link that opens the
 * resident app on a "Choose your password" screen. They choose one, and that is
 * the only place the password ever exists: it is not in the email, it is not on
 * the officer's screen, and it is not in the sent-email archive.
 *
 * THE RULES
 *
 * 1. The token is 32 random bytes and only its SHA-256 is stored. Migration
 *    0440 says why SHA-256 is right here and bcrypt is right for a six-digit
 *    code.
 * 2. A link works ONCE and stops working after LINK_HOURS. Sending a new link,
 *    or an officer showing a password on screen, voids any link still out.
 * 3. The token travels in the URL FRAGMENT (`#setPassword=`), never the query
 *    string. A browser never sends a fragment to a server, so it is never in a
 *    web server log or a Referer header.
 * 4. The sent copy of the email IS archived with the link in it, because every
 *    email this product sends is archived at the one door they all leave by.
 *    That is acceptable only because of rule 2: by the time anybody could read
 *    the archive the link has been used or has expired, and an officer able to
 *    read the archive can reset the password anyway.
 * 5. If the email does not go (email not set up, or this is a test or training
 *    copy that withholds outgoing mail) the link is voided and the officer is
 *    told why, in words. Nothing claims an email was sent when it was not.
 *    That claim is exactly the fault an officer reported.
 * 6. Using a link signs the account out everywhere, clears any lock-out, and
 *    marks the email address as proven, because opening the link proves the
 *    resident can read that inbox.
 * 7. A refusal on the public side says which thing is wrong (used, expired,
 *    replaced) without saying anything about any account. An unknown token
 *    gets the same sentence as a malformed one.
 * ===========================================================================*/
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { MessageTemplateService } from '../messaging/message-template.service';
import { passwords } from '../identity/password-store';

/** How long a link works for. Long enough to be opened the next morning on
 *  another device; short enough that one left in an inbox is not a standing
 *  key. */
export const LINK_HOURS = 24;

const NOT_VALID = 'This link is not valid. Ask the council to send you a new one.';

export function hashToken(token: string): string {
  return createHash('sha256').update(String(token), 'utf8').digest('hex');
}

/** The resident app's address, which the link opens. The secure launcher's
 *  setting first, then the plain Start.bat address on this computer. */
export function residentAppUrl(): string {
  const base = process.env.LGERP_RESIDENT_APP_URL || process.env.LGERP_RESIDENT_API_URL || 'http://localhost:8081';
  return base.replace(/\/+$/, '');
}

function mask(addr: string): string {
  const [user, domain] = String(addr).split('@');
  if (!domain) return '***';
  const head = user.slice(0, Math.min(2, user.length));
  return `${head}${'*'.repeat(Math.max(1, user.length - head.length))}@${domain}`;
}

function esc(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

@Injectable()
export class PasswordLinkService {
  constructor(
    private readonly tenant: TenantService,
    private readonly email: EmailService,
    private readonly templates: MessageTemplateService,
  ) {}

  private async event(council: string, accountId: string, email: string | null, event: string, detail: string, ctx: { ip?: string; userAgent?: string } = {}) {
    try {
      await this.tenant.query(council,
        `INSERT INTO property.portal_account_event (account_id, email, event, ip, user_agent, detail)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [accountId, email, event, ctx.ip ?? null, (ctx.userAgent ?? null)?.slice(0, 300) ?? null, detail]);
    } catch { /* a log that can fail the act is worse than a gap in the log */ }
  }

  /** Voids every link still out for an account. Called by a new link, by a
   *  password shown on screen, and by a link being used. */
  async voidOutstanding(council: string, accountId: string) {
    await this.tenant.query(council,
      `UPDATE property.portal_password_link SET voided_at=now()
        WHERE account_id=$1 AND used_at IS NULL AND voided_at IS NULL`, [accountId]);
  }

  // ===========================================================================
  //  STAFF: email the link
  // ===========================================================================
  async send(council: string, userId: string | null, customerId: string) {
    const cust = (await this.tenant.query<any>(council,
      `SELECT full_name AS "fullName", email::text AS email FROM property.customer WHERE id=$1`, [customerId]))[0];
    if (!cust) throw new NotFoundException('Customer not found');

    let acct = (await this.tenant.query<any>(council,
      `SELECT id, email::text AS email, is_active AS "isActive" FROM property.portal_account WHERE customer_id=$1`, [customerId]))[0];
    if (acct && acct.isActive === false) {
      throw new BadRequestException('This customer’s resident app account has been closed, so a password link cannot be sent to it.');
    }
    /* The account's own sign-in address when there is an account, because that
       is the address the resident will sign in with; the customer's address
       when there is not yet one. */
    const to = String(acct?.email || cust.email || '').trim();
    if (!to || !to.includes('@')) {
      throw new BadRequestException('This customer has no email address. Add one to the customer record first, or show a password on screen instead.');
    }
    let created = false;
    if (!acct) {
      /* No password at all until the resident chooses one, and the address is
         NOT marked proven yet: it becomes proven when the link is opened. */
      try {
        acct = (await this.tenant.query<any>(council,
          `INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified)
           VALUES ($1,$2,NULL,false) RETURNING id, email::text AS email`, [customerId, to]))[0];
      } catch (e: any) {
        if (String(e?.code) === '23505') {
          throw new BadRequestException('Another resident app account already signs in with this email address. Check the customer record for a duplicate.');
        }
        throw e;
      }
      created = true;
    }

    await this.voidOutstanding(council, acct.id);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = (await this.tenant.query<any>(council,
      `INSERT INTO property.portal_password_link (account_id, token_hash, sent_to, expires_at, created_by)
       VALUES ($1,$2,$3, now() + ($4 || ' hours')::interval, $5) RETURNING expires_at AS "expiresAt"`,
      [acct.id, hashToken(token), to, String(LINK_HOURS), userId]))[0].expiresAt;

    const link = `${residentAppUrl()}/#setPassword=${token}`;
    const name = cust.fullName || '';
    const linkBlock =
      `<p><a href="${esc(link)}" style="display:inline-block;padding:12px 20px;background:#2A878E;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold">Choose your password</a></p>`
      + `<p>Or copy this address into your browser:<br><span style="word-break:break-all">${esc(link)}</span></p>`
      + `<p>The link works once and stops working in ${LINK_HOURS} hours.</p>`;
    const written = await this.templates
      .render(council, 'portal_account.password_link', { residentName: name, email: to, link, expiresInHours: LINK_HOURS })
      .catch(() => null);
    const html = written
      ? (String(written.html || '').includes(token) ? written.html : written.html + linkBlock)
      : `<p>Hello${name ? ' ' + esc(name) : ''},</p>`
        + `<p>The council has set up a way for you to choose a password for the resident app. Your sign-in is this email address.</p>`
        + linkBlock
        + `<p>If you did not ask the council for this, you can ignore this email and nothing will change.</p>`;

    let result: any;
    try {
      result = await this.email.send(council, {
        to,
        subject: written?.subject || 'Choose your resident app password',
        html,
      }, {
        userId,
        // The timeline says what was sent, never the link itself.
        commsBody: `A one-time link to choose a resident app password was emailed to ${to}. It stops working in ${LINK_HOURS} hours.`,
      });
    } catch (e: any) {
      await this.voidOutstanding(council, acct.id);
      throw new BadRequestException(`The email could not be sent: ${e?.message || String(e)}`);
    }
    if (!result?.sent) {
      await this.voidOutstanding(council, acct.id);
      const why = result?.withheld
        ? (result.reason || 'This copy of the system does not send emails to residents.')
        : (result?.reason || 'Email is not set up.');
      throw new BadRequestException(`No email was sent. ${why} You can show a password on screen instead.`);
    }

    await this.event(council, acct.id, to, 'password_link_sent', `Sent by a council officer, valid ${LINK_HOURS} hours`);
    return { sent: true, to, created, expiresAt, expiresInHours: LINK_HOURS };
  }

  // ===========================================================================
  //  RESIDENT: check, then use, the link. Public: there is no session.
  // ===========================================================================
  private async find(council: string, token: string) {
    const t = String(token ?? '').trim();
    if (!/^[A-Za-z0-9_-]{30,100}$/.test(t)) throw new BadRequestException(NOT_VALID);
    const row = (await this.tenant.query<any>(council,
      `SELECT l.id, l.account_id AS "accountId", l.expires_at AS "expiresAt", l.used_at AS "usedAt",
              l.voided_at AS "voidedAt", a.email::text AS email, a.is_active AS "isActive",
              c.full_name AS "fullName"
         FROM property.portal_password_link l
         JOIN property.portal_account a ON a.id = l.account_id
         LEFT JOIN property.customer c ON c.id = a.customer_id
        WHERE l.token_hash=$1`, [hashToken(t)]))[0];
    if (!row || row.isActive === false) throw new BadRequestException(NOT_VALID);
    if (row.usedAt) throw new BadRequestException('This link has already been used. If you did not use it, or you have forgotten the password, ask the council to send a new one.');
    if (row.voidedAt) throw new BadRequestException('A newer link has been sent, so this one no longer works. Use the most recent email from the council.');
    if (new Date(row.expiresAt) <= new Date()) throw new BadRequestException('This link has expired. Ask the council to send you a new one.');
    return row;
  }

  async check(council: string, token: string) {
    const row = await this.find(council, token);
    return { valid: true, email: mask(row.email), expiresAt: row.expiresAt };
  }

  async use(council: string, token: string, password: string, ctx: { ip?: string; userAgent?: string } = {}) {
    const row = await this.find(council, token);
    const pw = String(password ?? '');
    /* Assessed BEFORE the link is spent, so a password the policy refuses
       leaves the resident able to try another with the same link. */
    await passwords.assertAcceptable(this.tenant, council,
      { kind: 'resident', id: row.accountId, identifiers: [row.email, row.fullName].filter(Boolean) }, pw);

    /* Spent atomically. Two tabs submitting at once: one wins, the other is
       told the link has been used. */
    const claimed = (await this.tenant.query<any>(council,
      `UPDATE property.portal_password_link SET used_at=now()
        WHERE id=$1 AND used_at IS NULL AND voided_at IS NULL AND expires_at > now()
        RETURNING id`, [row.id]))[0];
    if (!claimed) throw new BadRequestException('This link has already been used. Ask the council to send a new one if you need to.');

    await this.tenant.query(council,
      `UPDATE property.portal_account
          SET password_hash=crypt($2, gen_salt('bf',10)), password_changed_at=now(),
              failed_login_count=0, locked_until=NULL, email_verified=true, updated_at=now()
        WHERE id=$1`, [row.accountId, pw]);
    await passwords.recordChange(this.tenant, council, { kind: 'resident', id: row.accountId, identifiers: [] });
    await this.voidOutstanding(council, row.accountId);
    await this.tenant.query(council, `DELETE FROM property.portal_session WHERE account_id=$1`, [row.accountId]);
    await this.event(council, row.accountId, row.email, 'password_set_by_link', 'Password chosen from an emailed link. Signed out everywhere.', ctx);
    return { ok: true, email: row.email };
  }
}

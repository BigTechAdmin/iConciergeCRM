import { Body, Controller, Get, Post, Param, Req, UnauthorizedException } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { AuthService } from './auth.service';
import { Public, RequirePermission, CurrentUser, PasswordChangeAllowed } from './auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { MfaService } from '../identity/mfa.service';

/**
 * Multi-factor authentication (TOTP).
 *
 * RATE LIMITING IS PART OF THE DESIGN, NOT DECORATION.
 * A six-digit code is one of a million possibilities, and with a ±1-step window
 * three of them are live at any instant. Unthrottled, that is roughly a
 * three-in-a-million chance per attempt and an attacker can make attempts as
 * fast as the network allows — which is not a second factor, it is a speed bump.
 * Two independent limits therefore apply to every verification:
 *
 *   * this per-IP window (RateLimitGuard, per process, resets on restart), and
 *   * a per-ACCOUNT counter in the database — five failures locks the factor for
 *     fifteen minutes (MfaService.verifySecondFactor). That is the one that
 *     survives a restart and covers an attacker rotating source addresses.
 *
 * The limit is env-tunable because a council behind a single NAT address has
 * every staff member arriving from one IP, and a limit that is right for the
 * internet is wrong there.
 */
const MFA_VERIFY_RATE = { limit: Number(process.env.AUTH_MFA_RATE_LIMIT ?? 12), windowMs: 60_000, scope: 'ip' as const };

@Controller('api/auth/mfa')
export class MfaController {
  constructor(private readonly auth: AuthService, private readonly mfa: MfaService) {}

  /**
   * Second half of a two-factor sign-in. PUBLIC because the caller does not have
   * a session yet — they hold a challenge ticket from the first factor, which
   * `redeemChallenge` verifies and which grants nothing except this endpoint.
   */
  @Public() @RateLimit(MFA_VERIFY_RATE) @Post('verify')
  verify(@Council() c: string, @Body() b: any, @Req() req: any) {
    return this.auth.completeMfaLogin(c, b?.mfaToken, b?.code, req.headers['user-agent']);
  }

  /**
   * Enrolment while holding only a challenge ticket — the "your council requires
   * a second factor and you do not have one yet, and there is no grace period"
   * path. Same two endpoints as the signed-in flow below, but reached with the
   * ticket instead of a session, because the person cannot get a session until
   * they have enrolled. That is the whole point of the ticket existing.
   */
  @Public() @RateLimit(MFA_VERIFY_RATE) @Post('enrol/start')
  async enrolStart(@Council() c: string, @Body() b: any) {
    const redeemed = this.auth.redeemChallenge(c, b?.mfaToken);
    if (!redeemed) throw new UnauthorizedException('That sign-in has expired. Please sign in again.');
    return this.mfa.beginEnrolment(c, redeemed.userId);
  }

  @Public() @RateLimit(MFA_VERIFY_RATE) @Post('enrol/complete')
  async enrolComplete(@Council() c: string, @Body() b: any, @Req() req: any) {
    const redeemed = this.auth.redeemChallenge(c, b?.mfaToken);
    if (!redeemed) throw new UnauthorizedException('That sign-in has expired. Please sign in again.');
    const result = await this.mfa.confirmEnrolment(c, redeemed.userId, b?.code);
    // Enrolling IS proving the second factor, so the person is signed in on the
    // spot. Making them go back to the sign-in screen having just typed a code
    // from their authenticator is a pointless extra step that reads as failure.
    //
    // The session is minted WITHOUT re-checking the code, and that is deliberate
    // rather than lazy: `confirmEnrolment` has just consumed this code's time
    // step for replay protection, so verifying the same code a second time would
    // — correctly — be refused as a replay, and enrolment would end with recovery
    // codes and no session. Checking a proof twice is not twice the security; it
    // is a self-inflicted failure.
    const session = await this.auth.sessionAfterEnrolment(c, redeemed, req.headers['user-agent']);
    return { ...result, ...session };
  }

  // ---- Signed-in self service ----------------------------------------------
  // @PasswordChangeAllowed so somebody under a forced password change can still
  // see their own security status; setting up a factor is not permitted until
  // the password change is done, which is the correct order.

  @PasswordChangeAllowed() @Get('status')
  status(@Council() c: string, @CurrentUser() u: any) { return this.mfa.status(c, u.id); }

  @Post('enrol') enrol(@Council() c: string, @CurrentUser() u: any) { return this.mfa.beginEnrolment(c, u.id); }

  @RateLimit(MFA_VERIFY_RATE) @Post('enrol/confirm')
  confirm(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.mfa.confirmEnrolment(c, u.id, b?.code); }

  @RateLimit(MFA_VERIFY_RATE) @Post('disable')
  disable(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.mfa.disable(c, u.id, b?.code); }

  @RateLimit(MFA_VERIFY_RATE) @Post('recovery-codes')
  regenerate(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.mfa.regenerateRecoveryCodes(c, u.id, b?.code); }
}

/**
 * Administration. `admin.users` — this is user administration, and it is the
 * same permission that already covers resetting somebody's password.
 */
@Controller('api/admin/mfa')
export class MfaAdminController {
  constructor(private readonly mfa: MfaService) {}

  @Get('users') @RequirePermission('admin.users')
  users(@Council() c: string) { return this.mfa.listUserFactors(c); }

  /**
   * "I have lost my phone." Removes the factor so the person can enrol a new
   * device — which also removes a security control from an account, so it is
   * audited: the write goes through `withUser`, migration 0191 extended the
   * app_user audit trigger to cover `mfa_enabled`, and the act is additionally
   * recorded in platform.login_event as 'mfa_reset'. An administrator who is
   * social-engineered into doing this leaves a name and a timestamp behind.
   */
  @Post('users/:id/reset') @RequirePermission('admin.users')
  reset(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.mfa.adminReset(c, u?.id || null, id); }

  @Post('users/:id/required') @RequirePermission('admin.users')
  setRequired(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.mfa.setUserRequired(c, u?.id || null, id, b?.required === true);
  }

  @Post('roles/:id/required') @RequirePermission('admin.users')
  setRoleRequired(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.mfa.setRoleRequired(c, u?.id || null, id, b?.required === true);
  }

  /** Flag an account as able to sign in with its local password even under a
   *  single-sign-on-only policy — the break-glass list. */
  @Post('users/:id/break-glass') @RequirePermission('admin.users')
  setBreakGlass(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.mfa.setBreakGlass(c, u?.id || null, id, b?.allowed === true);
  }
}

import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { Public } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { PortalAuthGuard } from '../portal/portal.guard';
import { PortalUser } from '../portal/portal.decorators';
import { PushService } from './push.service';
import { NativePushService } from './native-push.service';

/** Same shape as the rest of the resident write surface: per session, not per IP,
 *  because a whole council can share one public address. Subscribing happens once
 *  per device plus a refresh on each app start, so this is generous. */
const PUSH_RATE = { limit: Number(process.env.PORTAL_PUSH_RATE_LIMIT ?? 30), windowMs: 60_000, scope: 'user' as const };

/**
 * The resident's own push subscriptions.
 *
 * Mounted under `/api/portal/push` and authenticated exactly like the rest of
 * the resident surface: `@Public()` so the global STAFF guard steps aside, then
 * `PortalAuthGuard` requires a resident session and attaches the principal. The
 * customer is taken from that principal and never from the request body, so a
 * resident can only ever subscribe, list or remove their OWN devices.
 *
 * WHY THIS CONTROLLER IS NOT IN THE NOTIFICATIONS MODULE
 * -----------------------------------------------------------------------------
 * NotificationsController is staff-permissioned (`@PermModule('notifications')`)
 * and these routes are the opposite — a resident with no staff account at all.
 * Putting them here also keeps everything that knows what a push endpoint is in
 * one folder, which matters for a value that is a bearer capability.
 *
 * Like Notification Settings itself, these routes are deliberately NOT gated on
 * the council's Notifications module switch. Hiding a service is a council's
 * choice; taking away somebody's ability to stop their own phone buzzing is not.
 */
@Public()
@UseGuards(PortalAuthGuard)
@Controller('api/portal/push')
export class PushController {
  constructor(
    private readonly push: PushService,
    private readonly native: NativePushService,
  ) {}

  /**
   * Everything the app needs to decide what to draw: whether push is available
   * on this council's system at all, the applicationServerKey to subscribe with,
   * the devices already registered, and — for a store build — whether the
   * council has Apple or Google credentials at all.
   *
   * `available: false` is a real answer and the app renders it honestly rather
   * than showing a switch that would do nothing. `native.apns` / `native.fcm`
   * are the same answer for the store build: a resident on an iPhone whose
   * council has never pasted an Apple key should be told that, not left with a
   * switch that turns on and never buzzes.
   *
   * What is deliberately NOT here: the key id, the team id, the project id, the
   * reason a transport is unavailable, or anything else from the staff screen.
   * A resident needs one boolean per transport; the diagnostics are the
   * council's, and this endpoint is reachable by anyone who can register an
   * account.
   */
  @Get('config')
  async config(@Council() c: string, @PortalUser() u: any) {
    const publicKey = await this.push.publicKey(c);
    const native = await this.native.availability(c).catch(() => ({ apns: false, fcm: false }));
    return {
      // Web push needs the VAPID key; native does not. A council that has Apple
      // configured but whose VAPID keypair could not be read still has a working
      // channel for the store app, and saying otherwise would switch it off.
      available: !!publicKey || native.apns || native.fcm,
      publicKey,
      native,
      devices: await this.push.devices(c, u.customerId),
    };
  }

  /**
   * Record this NATIVE installation's device token — the store build's
   * equivalent of `subscribe`, and the reason the store builds exist at all.
   *
   * Called once the resident grants notification permission, and again on every
   * launch: it is an upsert on the token, so repeating it is free, and it is
   * what keeps `last_seen_at` current so a live installation is never pruned as
   * stale. The customer comes from the session, never from the body.
   */
  @RateLimit(PUSH_RATE) @Post('register-device')
  registerDevice(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    return this.push.registerDevice(c, u.customerId, b || {});
  }

  /** Stop pushing to THIS installation — on sign-out, and when the resident
   *  switches alerts off in the app. */
  @RateLimit(PUSH_RATE) @Post('unregister-device')
  unregisterDevice(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    return this.push.unregisterDevice(c, u.customerId, {
      token: String(b?.token || b?.deviceToken || ''),
      installationId: String(b?.installationId || ''),
    });
  }

  /** Record this browser's subscription. Called after the resident grants
   *  permission, and again on each app start so `last_seen_at` stays current —
   *  it is an upsert on the endpoint, so repeating it is free. */
  @RateLimit(PUSH_RATE) @Post('subscribe')
  subscribe(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    return this.push.subscribe(c, u.customerId, b || {});
  }

  /** Stop pushing to THIS browser — the app calls it when the resident switches
   *  push off, alongside unsubscribing from the browser's own push manager. */
  @RateLimit(PUSH_RATE) @Post('unsubscribe')
  unsubscribe(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    return this.push.removeDevice(c, u.customerId, { endpoint: String(b?.endpoint || '') });
  }

  /** Remove a device from the list — the phone they no longer have. */
  @RateLimit(PUSH_RATE) @Delete('devices/:id')
  removeDevice(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.push.removeDevice(c, u.customerId, { id });
  }
}

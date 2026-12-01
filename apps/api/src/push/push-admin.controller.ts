import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { PermModule } from '../auth/auth.decorators';
import { NativePushService, type NativeTransport } from './native-push.service';

/**
 * Administration → the council's Apple and Google push credentials.
 *
 * Staff-permissioned under `notifications`, which is the module that owns every
 * other decision about how a resident is contacted. There is no resident-facing
 * anything here.
 *
 * THE ONE RULE THIS CONTROLLER EXISTS TO KEEP
 * -----------------------------------------------------------------------------
 * The credential NEVER comes back out. `GET /api/email/settings` used to return
 * the council's mailbox password and its Entra client secret to every staff
 * member who opened the settings screen — hidden by an `<input type="password">`
 * from the person at the desk and from nobody else, since the value was in the
 * network tab, in the page's memory and in every proxy log on the way. The fix
 * was `settingsForUi`: everything except the secret, plus a boolean saying
 * whether one is stored. This follows it exactly. An Apple `.p8` is worse than a
 * mailbox password in one specific way — it is the ability to put a notification
 * on the lock screen of every resident of the local government area — so there is
 * no version of this that returns it.
 *
 * Writes are "blank means leave it alone", which is the necessary other half: a
 * screen that cannot read a secret back must not be able to wipe one by saving
 * the form with an empty box. `clear-secret` is the deliberate way to remove one,
 * the same shape as `POST /api/email/settings/clear-secret`.
 */
@PermModule('notifications')
@Controller('api/push/native')
export class PushAdminController {
  constructor(private readonly native: NativePushService) {}

  /**
   * Both transports, their identifying settings, whether a credential is stored,
   * whether this server can actually use it, and what Apple or Google last said.
   *
   * `available: false` with a `reason` is a real answer and the screen renders it
   * honestly rather than showing a switch that would do nothing — the same
   * convention the Content Manager adapter uses for `adapterAvailable: false`.
   */
  @Get('settings')
  settings(@Council() c: string) { return this.native.settingsForUi(c); }

  /** Save one transport's settings. The credential is write-only. */
  @Patch('settings/:transport')
  update(@Council() c: string, @Param('transport') transport: string, @Body() b: any) {
    return this.native.updateSettings(c, transport as NativeTransport, b || {});
  }

  /** Remove a stored credential. The counterpart to "blank means leave it alone". */
  @Post('settings/:transport/clear-secret')
  clear(@Council() c: string, @Param('transport') transport: string) {
    return this.native.clearCredential(c, transport as NativeTransport);
  }
}

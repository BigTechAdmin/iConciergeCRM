import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PushService } from './push.service';

/**
 * Push notifications on a staff member's own devices (WF-E7, migration 0351).
 *
 * No @PermModule: turning notifications on for your own browser is something
 * every signed-in staff member may do, and every route acts only on the
 * signed-in user's own devices. A resident session cannot reach it, as it
 * cannot reach any staff route.
 */
@Controller('api/staff-push')
export class StaffPushController {
  constructor(private readonly push: PushService) {}

  @Get('config') async config(@Council() c: string) {
    return { enabled: this.push.enabled, publicKey: this.push.enabled ? await this.push.publicKey(c) : null };
  }
  @Get('devices') devices(@Council() c: string, @ActingUser() u: string | null) { return u ? this.push.staffDevices(c, u) : []; }
  @Post('subscribe') subscribe(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.push.subscribeStaff(c, String(u || ''), b || {}); }
  @Post('unsubscribe') unsubscribe(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.push.unsubscribeStaff(c, String(u || ''), b?.endpoint); }
  @Delete('devices/:id') remove(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.push.removeStaffDevice(c, String(u || ''), id); }
  @Post('test') test(@Council() c: string, @ActingUser() u: string | null) {
    return this.push.sendToUser(c, String(u || ''), { v: 1, title: 'iConciergeCRM notifications are on', body: 'Approvals, returns and reminders will appear here.', tag: 'lgerp-staff-test', screen: 'home' });
  }
}

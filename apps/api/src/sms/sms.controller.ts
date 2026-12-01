import { Body, Controller, Get, Patch, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';
import { SmsService } from './sms.service';

/** The SMS provider (BR-E03). Configuration, so admin.config. */
@Controller('api/sms')
export class SmsController {
  constructor(private readonly sms: SmsService) {}

  @Get('settings') @RequirePermission('admin.config') settings(@Council() c: string) { return this.sms.settings(c); }
  @Patch('settings') @RequirePermission('admin.config')
  save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.sms.saveSettings(c, u || null, b || {}); }
  /** One text to a number the administrator gives, to prove the connection. */
  @Post('test') @RequirePermission('admin.config')
  async test(@Council() c: string, @Body() b: any) {
    const to = String(b?.to || '');
    const gate = await outboundGateFor(c, 'sms', to);
    if (!gate.allowed) { await recordWithheld(c, gate, { target: to, summary: 'SMS provider test' }); return { sent: false, reason: gate.reason }; }
    try { const r = await this.sms.send(c, to, String(b?.text || 'A test text from iConciergeCRM. Texts from your council are connected.')); return { sent: !r.simulated, simulated: r.simulated, providerId: r.providerId ?? null }; }
    catch (e: any) { return { sent: false, reason: e?.message || String(e) }; }
  }
}

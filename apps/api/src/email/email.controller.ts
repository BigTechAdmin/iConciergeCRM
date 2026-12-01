import { Body, Controller, Get, Patch, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { EmailService } from './email.service';

import { PermModule } from '../auth/auth.decorators';

@PermModule('customers')
@Controller('api/email')
export class EmailController {
  constructor(private readonly svc: EmailService) {}

  /**
   * NEVER `getConfig` — that carries the SMTP password and the Microsoft Graph
   * client secret. `settingsForUi` returns everything else plus `hasPassword` /
   * `hasClientSecret` booleans, exactly as the AI intake key and the Planning
   * Portal key are already handled.
   */
  @Get('settings')
  settings(@Council() c: string) { return this.svc.settingsForUi(c); }

  /** The recent emails, what happened to each, and the set-up checks. */
  @Get('activity')
  activity(@Council() c: string) { return this.svc.activity(c); }

  /** Put the queued emails refused in the last fortnight back in the queue. */
  @Post('retry-failed')
  retryFailed(@Council() c: string) { return this.svc.retryFailed(c); }

  @Patch('settings')
  update(@Council() c: string, @Body() b: any) { return this.svc.updateConfig(c, b); }

  /** Remove a stored secret. The counterpart to "blank means leave it alone". */
  @Post('settings/clear-secret')
  clearSecret(@Council() c: string, @Body() b: any) {
    return this.svc.clearSecrets(c, { clearPassword: !!b?.clearPassword, clearClientSecret: !!b?.clearClientSecret });
  }

  /** Send a quick test email to confirm the SMTP settings work. */
  @Post('test')
  test(@Council() c: string, @Body() b: any) {
    return this.svc.send(c, { to: b?.to || '', subject: 'iConciergeCRM test email', html: '<p>This is a test email from iConciergeCRM. Your email settings are working.</p>' });
  }
}

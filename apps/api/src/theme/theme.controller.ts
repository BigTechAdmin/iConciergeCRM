import { Body, Controller, Get, Headers, HttpCode, Logger, Param, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import { RateLimit } from '../common/rate-limit.guard';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { CurrentUser, Public, RequirePermission } from '../auth/auth.decorators';
import { PortalAuthGuard } from '../portal/portal.guard';
import { PortalPublic } from '../portal/portal.decorators';
import { ThemeService } from './theme.service';

/**
 * The council theme (Styling Migration R2 and R5).
 *
 * The staff app reads the live theme before anybody has signed in (the sign-in
 * screen is styled too), so the two reads are public. They carry colours and
 * sizes and nothing else. Changing the theme is `admin.config`; approving it
 * is also `admin.config`, and never by the person who made the change.
 */
@Controller('api/theme')
export class ThemeController {
  constructor(private readonly svc: ThemeService) {}

  @Public() @Get()
  async live(@Council() c: string, @Headers('if-none-match') inm: string | undefined, @Res() res: Response) {
    const doc = await this.svc.forStaff(c);
    const etag = this.svc.etag(doc);
    res.setHeader('ETag', etag); res.setHeader('Cache-Control', 'no-cache');
    if (inm && inm === etag) { res.status(304).end(); return; }
    res.json(doc);
  }

  @Public() @Get('css')
  async css(@Council() c: string, @Headers('if-none-match') inm: string | undefined, @Res() res: Response) {
    const { css, etag } = await this.svc.staffCss(c);
    res.setHeader('ETag', etag); res.setHeader('Cache-Control', 'no-cache'); res.setHeader('Content-Type', 'text/css; charset=utf-8');
    if (inm && inm === etag) { res.status(304).end(); return; }
    res.send(css);
  }
}

@Controller('api/theme/admin')
export class ThemeAdminController {
  constructor(private readonly svc: ThemeService) {}
  @RequirePermission('admin.config') @Get('schema') schema() { return this.svc.schema(); }
  @RequirePermission('admin.config') @Get('versions') list(@Council() c: string) { return this.svc.list(c); }
  @RequirePermission('admin.config') @Get('versions/:id') get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }
  @RequirePermission('admin.config') @Post('validate') validate(@Body() b: any) { return this.svc.validate(b?.tokens || b); }
  @RequirePermission('admin.config') @Post('versions') create(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.createDraft(c, u, b || {}); }
  @RequirePermission('admin.config') @Patch('versions/:id') update(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.updateDraft(c, u, id, b || {}); }
  @RequirePermission('admin.config') @Post('versions/:id/submit') submit(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.submit(c, u, id, b?.note); }
  @RequirePermission('admin.config') @Post('versions/:id/reopen') reopen(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.reopen(c, u, id, b?.note); }
  @RequirePermission('admin.config') @Post('versions/:id/regression') regression(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.attachRegression(c, u, id, b || {}); }
  @RequirePermission('admin.config') @Post('versions/:id/approve') approve(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.approve(c, u, id, b || {}); }
  @RequirePermission('admin.config') @Post('versions/:id/publish') publish(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.publish(c, u, id, b?.note); }
  @RequirePermission('admin.config') @Post('versions/:id/restore') restore(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.restore(c, u, id, b?.reason); }
  @RequirePermission('admin.config') @Post('versions/:id/withdraw') withdraw(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.withdraw(c, u, id, b?.note); }
  @RequirePermission('admin.config') @Post('versions/:id/preview') preview(@Council() c: string, @Param('id') id: string) { return this.svc.preview(c, id); }
}

/** The resident app's theme: public (it styles the sign-in screen), cacheable,
 *  and matched to the version of the app asking. */
@Public()
@UseGuards(PortalAuthGuard)
@Controller('api/portal')
export class PortalThemeController {
  private readonly log = new Logger('Theme');
  constructor(private readonly svc: ThemeService) {}

  /** A resident app that refused a theme it could not read says so here, so the
   *  server log shows it; the app has already kept its last good theme. */
  @PortalPublic() @RateLimit({ limit: 10, windowMs: 60_000, scope: 'ip' }) @HttpCode(204) @Post('theme/rejected')
  rejected(@Council() c: string, @Headers('x-app-version') appVersion: string | undefined, @Body() b: any) {
    this.log.warn(`${c}: a resident app (version ${String(appVersion || 'unknown').slice(0, 20)}) refused the theme: ${String(b?.reason || 'no reason given').replace(/[^\w\s.:,()-]/g, '').slice(0, 200)}`);
  }
  @PortalPublic() @Get('theme')
  async theme(@Council() c: string, @Headers('x-app-version') appVersion: string | undefined, @Headers('x-theme-schema') schema: string | undefined,
    @Headers('if-none-match') inm: string | undefined, @Query('preview') preview: string | undefined, @Res() res: Response) {
    const doc = await this.svc.forResident(c, appVersion, schema, preview);
    const etag = this.svc.etag(doc);
    res.setHeader('ETag', etag); res.setHeader('Cache-Control', 'no-cache'); res.setHeader('Vary', 'X-App-Version, X-Theme-Schema');
    if (inm && inm === etag) { res.status(304).end(); return; }
    res.json(doc);
  }
}

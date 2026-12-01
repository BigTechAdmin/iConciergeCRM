import { Body, Controller, Get, Header, NotFoundException, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { PortalAuthGuard } from '../portal/portal.guard';
import { PortalUser } from '../portal/portal.decorators';
import { SigningService } from './signing.service';
import { SIGN_JS, signPage } from './sign-page';

const ipOf = (req: any) => (req?.ip as string) || req?.socket?.remoteAddress || null;
const uaOf = (req: any) => String(req?.headers?.['user-agent'] || '');

/** Documents out for signature (build 45), with Correspondence from records. Settings need correspondence.templates. */
@PermModule('correspondence')
@Controller('api/signing')
export class SigningController {
  constructor(private readonly svc: SigningService) {}
  @Get() list(@Council() c: string, @Query() q: any) { return this.svc.list(c, q || {}); }
  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @Post('settings') @RequirePermission('correspondence.templates') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b || {}); }
  @Get('staff') staff(@Council() c: string) { return this.svc.staffList(c); }
  @Post('poll') pollNow(@Council() c: string) { return this.svc.pollProvider(c); }
  @Post('send-reminders') reminders(@Council() c: string) { return this.svc.sendReminders(c); }
  @Get(':id') detail(@Council() c: string, @Param('id') id: string) { return this.svc.detail(c, id, { staff: true }); }
  @Get(':id/document') document(@Council() c: string, @Param('id') id: string, @Query('which') w: string) { return this.svc.documentFile(c, id, w === 'signed' ? 'signed' : 'original'); }
  @Get(':id/verify') verify(@Council() c: string, @Param('id') id: string) { return this.svc.verify(c, id); }
  @Post(':id/remind') remind(@Council() c: string, @Param('id') id: string) { return this.svc.remind(c, id); }
  @Post(':id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancel(c, u || null, id, b?.reason); }
}

/** An officer's own signing, from My Workspace. Any member of staff named on a document signs it here. */
@Controller('api/me/signing')
export class MySigningController {
  constructor(private readonly svc: SigningService) {}
  private me(u: string | null): string { if (!u) throw new NotFoundException('Sign in first.'); return u; }
  @Get() mine(@Council() c: string, @ActingUser() u: string | null) { return this.svc.mineToSign(c, this.me(u)); }
  @Get(':id') detail(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    const me = this.me(u);
    return this.svc.detail(c, id).then(async (d) => { if (!d.parties.some((p: any) => p.kind === 'staff' && p.userId === me)) throw new NotFoundException('That document was not found.'); return { ...d, document: await this.svc.documentFile(c, id, d.status === 'completed' ? 'signed' : 'original') }; });
  }
  @Post(':id/sign') sign(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any, @Req() req: any) { return this.svc.sign(c, id, { kind: 'staff', id: this.me(u), ip: ipOf(req), ua: uaOf(req) }, b || {}); }
  @Post(':id/decline') decline(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any, @Req() req: any) { return this.svc.decline(c, id, { kind: 'staff', id: this.me(u), ip: ipOf(req) }, b?.reason); }
}

const WRITE = { limit: Number(process.env.PORTAL_WRITE_RATE_LIMIT ?? 30), windowMs: 60_000, scope: 'user' as const };

/** A resident's own documents to sign, in the app. */
@Public()
@UseGuards(PortalAuthGuard)
@Controller('api/portal/signing')
export class PortalSigningController {
  constructor(private readonly svc: SigningService) {}
  private me(u: any): string { if (!u?.customerId) throw new NotFoundException('Sign in first.'); return u.customerId; }
  @Get() list(@Council() c: string, @PortalUser() u: any) { return this.svc.portalList(c, this.me(u)); }
  @Get(':id') detail(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.svc.portalDetail(c, this.me(u), id); }
  @RateLimit(WRITE) @Post(':id/sign') sign(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any, @Req() req: any) { return this.svc.sign(c, id, { kind: 'customer', id: this.me(u), ip: ipOf(req), ua: uaOf(req) }, b || {}); }
  @RateLimit(WRITE) @Post(':id/decline') decline(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any, @Req() req: any) { return this.svc.decline(c, id, { kind: 'customer', id: this.me(u), ip: ipOf(req) }, b?.reason); }
}

/** The one-person signing link. The party's unguessable token is the credential. */
@Controller('api/public/sign')
export class PublicSignController {
  constructor(private readonly svc: SigningService) {}
  @Public() @Get('sign.js') @Header('Content-Type', 'text/javascript; charset=utf-8') @Header('Cache-Control', 'public, max-age=300') js() { return SIGN_JS; }
  @Public() @RateLimit({ limit: 30, windowMs: 60_000 }) @Get(':council/:token/data') data(@Param('council') c: string, @Param('token') t: string) { return this.svc.byToken(c, t); }
  @Public() @RateLimit({ limit: 10, windowMs: 60_000 }) @Post(':council/:token/sign') async sign(@Param('council') c: string, @Param('token') t: string, @Body() b: any, @Req() req: any) {
    const d = await this.svc.byToken(c, t); return this.svc.sign(c, d.requestId, { kind: 'token', id: t, ip: ipOf(req), ua: uaOf(req) }, b || {});
  }
  @Public() @RateLimit({ limit: 10, windowMs: 60_000 }) @Post(':council/:token/decline') async decline(@Param('council') c: string, @Param('token') t: string, @Body() b: any, @Req() req: any) {
    const d = await this.svc.byToken(c, t); return this.svc.decline(c, d.requestId, { kind: 'token', id: t, ip: ipOf(req) }, b?.reason);
  }
  @Public() @RateLimit({ limit: 30, windowMs: 60_000 }) @Get(':council/:token') @Header('Content-Type', 'text/html; charset=utf-8') page(@Param('council') c: string, @Param('token') t: string) { return this.svc.byToken(c, t).then((d) => signPage(c, t, d.title)); }
}

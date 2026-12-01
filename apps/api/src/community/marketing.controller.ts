import { Body, Controller, Get, Header, Param, Post, Query, Req, Res } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { MarketingService } from './marketing.service';
import { PREFS_JS, prefsPage, unsubscribePage } from './mail-pages';

/** Mail-out approval, newsletters, deliverability and engagement (build 45), under Community Engagement.
 *  Approving needs community.approve (checked in the service, with the two-person rule); sending, community.send. */
@PermModule('community')
@Controller('api/community/marketing')
export class MarketingController {
  constructor(private readonly svc: MarketingService) {}
  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @Post('settings') @RequirePermission('community.send') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b || {}); }
  @Get('engagement') engagement(@Council() c: string, @ActingUser() u: string | null) { return this.svc.engagement(c, u || null); }
  @Get('suppressions') suppressions(@Council() c: string) { return this.svc.suppressions(c); }
  @Post('suppressions/release') @RequirePermission('community.send') release(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.release(c, u || null, String(b?.address || '')); }
  @Post('check-domain') checkDomain(@Council() c: string, @Body() b: any) { return this.svc.checkDomain(c, b?.domain); }
  @Post('read-bounces') @RequirePermission('community.send') readBounces(@Council() c: string) { return this.svc.readBounceMailbox(c); }
  @Post('send-due') @RequirePermission('community.send') sendDue(@Council() c: string) { return this.svc.sendDue(c); }
  @Get('images/:id') async image(@Council() c: string, @Param('id') id: string, @Res() res: any) { const i = await this.svc.image(c, id); res.setHeader('Content-Type', i.contentType); res.setHeader('Cache-Control', 'private, max-age=300'); res.end(i.data); }
  @Get('campaigns/:id/comments') comments(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.comments(c, u || null, id); }
  @Post('campaigns/:id/submit') submit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.submit(c, u || null, id, b?.note); }
  @Post('campaigns/:id/decide') @RequirePermission('community.approve') decide(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.decide(c, { id: u?.id ?? null, permissions: u?.permissions }, id, b || {}); }
  @Post('campaigns/:id/schedule') @RequirePermission('community.send') schedule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.schedule(c, u || null, id, b?.at); }
  @Post('campaigns/:id/blocks') blocks(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveBlocks(c, u || null, id, b?.blocks || []); }
  @Post('campaigns/:id/images') upload(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.uploadImage(c, u || null, id, b || {}); }
  @Get('campaigns/:id/preview') preview(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.preview(c, u || null, id); }
  @Post('campaigns/:id/test') @RequirePermission('community.send') test(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.testSend(c, u || null, id, b?.addresses); }
  @Get('campaigns/:id/stats') stats(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.stats(c, u || null, id); }
}

/* A provider posts its events as JSON, and Amazon SNS posts JSON as text/plain,
   which no body parser here reads; the stream is then still unread. */
async function rawJson(req: any, body: any) {
  if (body && (Array.isArray(body) || Object.keys(body).length)) return body;
  if (req?.rawBody) { try { return JSON.parse(req.rawBody.toString('utf8')); } catch { return {}; } }
  if (req?.readableEnded) return {};
  const chunks: Buffer[] = []; let size = 0;
  for await (const ch of req) { size += ch.length; if (size > 2_000_000) break; chunks.push(Buffer.from(ch)); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return {}; }
}

/** What a recipient's links open: one-click unsubscribe, the preference centre, tracking, and the providers' webhooks. */
@Controller('api/public/mail')
export class PublicMailController {
  constructor(private readonly svc: MarketingService) {}
  @Public() @Get('prefs.js') @Header('Content-Type', 'text/javascript; charset=utf-8') @Header('Cache-Control', 'public, max-age=300') js() { return PREFS_JS; }
  @Public() @RateLimit({ limit: 30, windowMs: 60_000 }) @Get(':council/u/:token') @Header('Content-Type', 'text/html; charset=utf-8') unsubPage(@Param('council') c: string, @Param('token') t: string) { return unsubscribePage(c, t); }
  /* RFC 8058: the mail client POSTs "List-Unsubscribe=One-Click" here, with no other step. */
  @Public() @RateLimit({ limit: 30, windowMs: 60_000 }) @Post(':council/u/:token') unsub(@Param('council') c: string, @Param('token') t: string) { return this.svc.unsubscribe(c, t, 'one-click'); }
  @Public() @RateLimit({ limit: 30, windowMs: 60_000 }) @Get(':council/p/:token/data') prefs(@Param('council') c: string, @Param('token') t: string) { return this.svc.preferences(c, t); }
  @Public() @RateLimit({ limit: 20, windowMs: 60_000 }) @Post(':council/p/:token') savePrefs(@Param('council') c: string, @Param('token') t: string, @Body() b: any) { return this.svc.savePreferences(c, t, b || {}); }
  @Public() @RateLimit({ limit: 30, windowMs: 60_000 }) @Get(':council/p/:token') @Header('Content-Type', 'text/html; charset=utf-8') prefsHtml(@Param('council') c: string, @Param('token') t: string) { return prefsPage(c, t); }
  @Public() @RateLimit({ limit: 300, windowMs: 60_000 }) @Get(':council/o/:file') async open(@Param('council') c: string, @Param('file') f: string, @Res() res: any) {
    const gif = await this.svc.open(c, String(f).replace(/\.gif$/, ''));
    res.setHeader('Content-Type', 'image/gif'); res.setHeader('Cache-Control', 'no-store'); res.end(gif);
  }
  @Public() @RateLimit({ limit: 300, windowMs: 60_000 }) @Get(':council/c/:token/:index') async click(@Param('council') c: string, @Param('token') t: string, @Param('index') i: string, @Res() res: any) {
    const url = await this.svc.click(c, t, Math.max(0, Math.floor(Number(i) || 0)));
    res.redirect(302, url);
  }
  @Public() @RateLimit({ limit: 600, windowMs: 60_000 }) @Post(':council/webhook/:provider/:token') async webhook(@Param('council') c: string, @Param('provider') p: string, @Param('token') t: string, @Body() b: any, @Req() req: any) {
    return this.svc.webhook(c, p, t, await rawJson(req, b));
  }
}

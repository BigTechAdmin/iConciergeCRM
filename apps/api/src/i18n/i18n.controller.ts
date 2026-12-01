import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { I18nService } from './i18n.service';

/* =============================================================================
 * Languages (build 22).
 *   api/i18n           the languages offered and the translation of what a
 *                      screen shows: open before sign-in, so the sign-in
 *                      screens can be read too; only the product's wording is
 *                      ever translated
 *   api/i18n/me        a staff member's own choice
 *   api/i18n/admin     switching languages on, translating everything now,
 *                      correcting a translation, marking a language reviewed
 * ===========================================================================*/
@Controller('api/i18n')
export class I18nController {
  constructor(private readonly svc: I18nService) {}
  @Public() @Get('languages') languages(@Council() c: string) { return this.svc.publicLanguages(c); }
  @Public() @RateLimit({ limit: Number(process.env.I18N_RATE_LIMIT ?? 600), windowMs: 60_000, scope: 'ip' }) @Post('translate')
  translate(@Council() c: string, @Body() b: any) { return this.svc.translate(c, String(b?.lang || 'en'), b?.texts); }
  @Get('me') me(@Council() c: string, @ActingUser() u: string | null) { return u ? this.svc.staffPreference(c, u) : { language: null }; }
  @Put('me') setMe(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.setStaffPreference(c, u!, b?.language); }
}

@Controller('api/i18n/admin')
export class I18nAdminController {
  constructor(private readonly svc: I18nService) {}
  @RequirePermission('admin.config') @Get('languages') languages(@Council() c: string) { return this.svc.languages(c, true); }
  @RequirePermission('admin.config') @Get('catalogue') catalogue() { return this.svc.catalogueSize(); }
  @RequirePermission('admin.config') @Put('languages/:code') save(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveLanguage(c, u || null, code, b); }
  @RequirePermission('admin.config') @Post('languages/:code/prefill') prefill(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.prefill(c, u || null, code); }
  /* Build 58 (Changes v18): translation packs, and translating every offered language in one press. */
  @RequirePermission('admin.config') @Post('prefill-all') prefillAll(@Council() c: string, @ActingUser() u: string | null) { return this.svc.prefillAll(c, u || null); }
  @RequirePermission('admin.config') @Get('languages/:code/pack') exportPack(@Council() c: string, @Param('code') code: string) { return this.svc.exportPack(c, code); }
  @RequirePermission('admin.config') @Post('languages/:code/pack') importPack(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.importPack(c, u || null, code, b || {}); }
  @RequirePermission('admin.config') @Post('languages/:code/stop') stop(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.stopPrefill(c, u || null, code); }
  @RequirePermission('admin.config') @Get('languages/:code/translations') list(@Council() c: string, @Param('code') code: string, @Query('q') q?: string, @Query('origin') origin?: string, @Query('page') page?: string) { return this.svc.listTranslations(c, code, q, origin, Number(page) || 0); }
  @RequirePermission('admin.config') @Post('languages/:code/translations') correct(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.correct(c, u || null, code, b); }
  @RequirePermission('admin.config') @Delete('languages/:code/translations/:id') remove(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Param('id') id: string) { return this.svc.removeTranslation(c, u || null, code, id); }
}

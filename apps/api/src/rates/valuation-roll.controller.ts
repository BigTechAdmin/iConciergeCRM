import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { ValuationRollService } from './valuation-roll.service';

/** The Landgate valuation roll, valuation reviews and interim rating (M06
 *  WP01.15, WP01.24, WP01.16, WP01.09). Staging and reading is rates work;
 *  applying a roll or a review changes valuations and charges, so it is rates
 *  configuration. */
@PermModule('rates')
@Controller('api/rates/valuations')
export class ValuationRollController {
  constructor(private readonly svc: ValuationRollService) {}

  @Get('imports') imports(@Council() c: string) { return this.svc.imports(c); }
  @Post('imports') stage(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.stage(c, u || null, b || {}); }
  @Get('imports/:id') report(@Council() c: string, @Param('id') id: string, @Query('status') status?: string, @Query('threshold') threshold?: string) {
    return this.svc.report(c, id, { status, threshold: threshold != null ? Number(threshold) : undefined });
  }
  @Post('imports/:id/apply') @HttpCode(200) @RequirePermission('rates.config')
  apply(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.apply(c, u || null, id, b || {}); }
  @Post('imports/:id/discard') @HttpCode(200) discard(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.discard(c, u || null, id); }
  @Get('reviews') reviews(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.reviews(c, { from, to }); }
  @Post('reviews/:assessmentId') @HttpCode(200) @RequirePermission('rates.config')
  review(@Council() c: string, @ActingUser() u: string | null, @Param('assessmentId') id: string, @Body() b: any) { return this.svc.review(c, u || null, id, b || {}); }
}

import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { SearchService } from './search.service';

/**
 * Search by meaning across requests, complaints, articles and documents, and
 * a suggested reply (CRM-06). Under the Service Requests module because the
 * people who use it are the customer service staff; what each result needs
 * beyond requests.view is checked per result in the service.
 */
@PermModule('requests')
@Controller('api/sr')
export class SearchController {
  constructor(private readonly svc: SearchService) {}
  @Get('search') search(@Council() c: string, @CurrentUser() u: any, @Query('q') q: string, @Query('entity') e?: string, @Query('limit') l?: string) { return this.svc.search(c, u, q, { entity: e, limit: Number(l) || undefined }); }
  @Get('search/status') status(@Council() c: string) { return this.svc.status(c); }
  @RequirePermission('requests.admin') @Post('search/reindex') reindex(@Council() c: string) { return this.svc.drain(c, 100000).then((n) => ({ indexed: n })); }
  @Post('assist/reply') reply(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.suggestReply(c, u, b); }
  @Get('ai-features') features(@Council() c: string) { return this.svc.features(c); }
  @RequirePermission('requests.admin') @Post('ai-features') saveFeatures(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.saveFeatures(c, u?.id ?? null, b); }
}

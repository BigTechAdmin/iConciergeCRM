import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, StreamableFile } from '@nestjs/common';
import { Readable } from 'node:stream';
import { Council } from '../common/council.decorator';
import { CurrentUser, Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { TenantService } from '../database/tenant.service';
import { IntegrationClientsService } from './integration-clients.service';
import { OpenApiService } from './openapi.service';
import { CitizenService } from './citizen.service';
import { IntegrationDirectoryService } from './integration-directory.service';
import { PowerBiService } from './powerbi.service';

/**
 * Integration (M02, migration 0331).
 *
 *   POST  /api/integration/token                OAuth 2.0 client credentials
 *   GET   /api/integration/openapi.json         the API contract
 *   GET   /api/integration/clients              integration clients
 *   POST  /api/integration/clients              create one (the secret is shown once)
 *   PATCH /api/integration/clients/:id          role, rate limit, token lifetime
 *   POST  /api/integration/clients/:id/rotate   new secret; old tokens end
 *   POST  /api/integration/clients/:id/revoke   revoke; tokens end
 *   GET   /api/integration/reporting            the reporting views
 *   POST  /api/integration/reporting/rebuild    rebuild them from the tables
 *   GET   /api/integration/reporting/powerbi.pq the Power Query script for Power BI
 *   GET   /api/integration/reporting/:view/feed rows changed since a time, in pages
 *
 * The council's own resident portal, acting for a verified ratepayer (0332),
 * all on integration.citizen:
 *   POST  /api/integration/citizens/verify
 *   GET   /api/integration/citizens/:linkId
 *   GET   /api/integration/citizens/:linkId/transactions
 *   GET   /api/integration/citizens/:linkId/instalments
 *   GET   /api/integration/citizens/:linkId/notices
 *   GET   /api/integration/citizens/:linkId/notices/:noticeId/pdf
 *   GET   /api/integration/citizens/:linkId/requests
 *   GET   /api/integration/citizens/:linkId/applications
 *   POST  /api/integration/citizens/:linkId/revoke
 */
@Controller('api/integration')
export class IntegrationController {
  constructor(
    private readonly clients: IntegrationClientsService,
    private readonly openapi: OpenApiService,
    private readonly tenant: TenantService,
    private readonly citizens: CitizenService,
    private readonly directoryService: IntegrationDirectoryService,
    private readonly powerbi: PowerBiService,
  ) {}

  /* Public by necessity (it is how a client gets a token), and rate limited
     per address so a secret cannot be guessed at speed. */
  @Public() @RateLimit({ limit: Number(process.env.INTEGRATION_TOKEN_RATE_LIMIT ?? 30), windowMs: 60_000, scope: 'ip' })
  @Post('token') @HttpCode(200)
  token(@Council() c: string, @Body() b: any, @Headers('authorization') auth?: string) { return this.clients.token(c, b || {}, auth); }

  /* Any signed-in staff member or integration client may read the contract. */
  @Get('openapi.json') openapiDoc() { return this.openapi.document(); }

  /** Every outside system, whether it is on, and where its settings are (status only, no secrets). */
  @Get('directory') @RequirePermission('admin.config') directory(@Council() c: string) { return this.directoryService.directory(c); }
  @Get('clients') @RequirePermission('admin.users') list(@Council() c: string) { return this.clients.list(c); }
  @Post('clients') @RequirePermission('admin.users')
  create(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.clients.create(c, u?.id || null, b); }
  @Patch('clients/:id') @RequirePermission('admin.users')
  update(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.clients.update(c, u?.id || null, id, b); }
  @Post('clients/:id/rotate') @RequirePermission('admin.users')
  rotate(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.clients.rotate(c, u?.id || null, id); }
  @Post('clients/:id/revoke') @RequirePermission('admin.users')
  revoke(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.clients.revoke(c, u?.id || null, id); }

  // ---- the council's own resident portal, for a verified ratepayer ----
  @Post('citizens/verify') @RequirePermission('integration.citizen') @HttpCode(200)
  verifyCitizen(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.citizens.verify(c, u, b); }
  @Get('citizens/:linkId') @RequirePermission('integration.citizen')
  citizen(@Council() c: string, @CurrentUser() u: any, @Param('linkId') id: string) { return this.citizens.summary(c, u, id); }
  @Get('citizens/:linkId/transactions') @RequirePermission('integration.citizen')
  citizenTx(@Council() c: string, @CurrentUser() u: any, @Param('linkId') id: string, @Query('limit') limit?: string, @Query('offset') offset?: string) { return this.citizens.transactions(c, u, id, limit, offset); }
  @Get('citizens/:linkId/instalments') @RequirePermission('integration.citizen')
  citizenInst(@Council() c: string, @CurrentUser() u: any, @Param('linkId') id: string) { return this.citizens.instalments(c, u, id); }
  @Get('citizens/:linkId/notices') @RequirePermission('integration.citizen')
  citizenNotices(@Council() c: string, @CurrentUser() u: any, @Param('linkId') id: string) { return this.citizens.notices(c, u, id); }
  @Get('citizens/:linkId/notices/:noticeId/pdf') @RequirePermission('integration.citizen')
  async citizenNoticePdf(@Council() c: string, @CurrentUser() u: any, @Param('linkId') id: string, @Param('noticeId') nid: string) {
    const { pdf, name } = await this.citizens.noticePdf(c, u, id, nid);
    return new StreamableFile(Readable.from([pdf]), { type: 'application/pdf', disposition: `attachment; filename="${name}"`, length: pdf.length });
  }
  @Get('citizens/:linkId/requests') @RequirePermission('integration.citizen')
  citizenRequests(@Council() c: string, @CurrentUser() u: any, @Param('linkId') id: string) { return this.citizens.requests(c, u, id); }
  @Get('citizens/:linkId/applications') @RequirePermission('integration.citizen')
  citizenApplications(@Council() c: string, @CurrentUser() u: any, @Param('linkId') id: string) { return this.citizens.applications(c, u, id); }
  @Get('citizens/:linkId/application-types') @RequirePermission('integration.citizen')
  citizenApplicationTypes(@Council() c: string, @CurrentUser() u: any, @Param('linkId') id: string) { return this.citizens.applicationTypes(c, u, id); }
  @Post('citizens/:linkId/applications') @RequirePermission('integration.citizen')
  citizenLodge(@Council() c: string, @CurrentUser() u: any, @Param('linkId') id: string, @Body() b: any) { return this.citizens.lodgeApplication(c, u, id, b); }
  @Post('citizens/:linkId/revoke') @RequirePermission('integration.citizen')
  revokeCitizen(@Council() c: string, @CurrentUser() u: any, @Param('linkId') id: string, @Body() b: any) { return this.citizens.revoke(c, u, id, b?.reason); }

  /** The reporting views, with their columns, for whoever sets up Power BI. */
  @Get('reporting') @RequirePermission('admin.users')
  async reporting(@Council() c: string) {
    return this.tenant.query(c,
      `SELECT k.view_name AS "view", k.source, k.description,
              (SELECT array_agg(a.attname::text ORDER BY a.attnum) FROM pg_attribute a
                WHERE a.attrelid = to_regclass('reporting.' || k.view_name) AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
              to_regclass('reporting.' || k.view_name) IS NOT NULL AS built
         FROM reporting.catalogue k ORDER BY k.view_name`);
  }
  /** The Power Query (M) script for Power BI Desktop, one query per reporting view (ML-29). */
  @Get('reporting/powerbi.pq') @RequirePermission('admin.users')
  async powerQuery(@Council() c: string, @Query('format') f?: string) {
    const pq = await this.powerbi.powerQuery(c);
    if (f !== 'file') return pq;
    return new StreamableFile(Buffer.from(pq.script, 'utf8'), { type: 'text/plain; charset=utf-8', disposition: `attachment; filename="${pq.fileName}"` });
  }
  /** An incremental extract for a data warehouse: ?since=ISO time&after=nextAfter&limit=1000. */
  @Get('reporting/:view/feed') @RequirePermission('admin.users')
  feed(@Council() c: string, @Param('view') v: string, @Query() q: any) { return this.powerbi.feed(c, v, q || {}); }
  @Post('reporting/rebuild') @RequirePermission('admin.users')
  async rebuild(@Council() c: string, @CurrentUser() u: any) {
    return this.tenant.withUser(c, u?.id || null, async (cl) => {
      const rows = (await cl.query(`SELECT * FROM reporting.rebuild_views()`)).rows;
      await cl.query(`DO $$ BEGIN GRANT SELECT ON ALL TABLES IN SCHEMA reporting TO lgerp_reporting; EXCEPTION WHEN OTHERS THEN NULL; END $$`);
      return rows;
    });
  }
}

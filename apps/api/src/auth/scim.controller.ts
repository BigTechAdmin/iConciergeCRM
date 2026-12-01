import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, Res, UseFilters, Catch, ArgumentsHost, ExceptionFilter, HttpException } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, Public, RequirePermission } from './auth.decorators';
import { ScimError, ScimService } from './scim.service';
import { GroupRolesService } from '../identity/group-roles.service';

/** SCIM errors in SCIM's own shape and content type, whatever threw them. */
@Catch()
class ScimErrorFilter implements ExceptionFilter {
  catch(e: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    const status = e instanceof HttpException ? e.getStatus() : 500;
    const body = e instanceof ScimError ? e.getResponse()
      : { schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: String(status), detail: status === 500 ? 'The request could not be completed.' : String((e?.getResponse?.() as any)?.message || e?.message || 'Error') };
    res.status(status).type('application/scim+json').send(JSON.stringify(body));
  }
}

/**
 * /api/scim/<council>/v2: Microsoft Entra ID provisioning (WF-H8).
 *
 * Public to the staff sign-in, because Entra is not a staff member: every
 * request carries the council's SCIM token instead, checked against its hash.
 * The council comes from the path, as Entra has one tenant URL per council.
 */
@Public()
@UseFilters(ScimErrorFilter)
@Controller('api/scim/:council/v2')
export class ScimController {
  constructor(private readonly scim: ScimService) {}

  private base(req: any, council: string) {
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    return `${proto}://${req.headers.host}/api/scim/${encodeURIComponent(council)}/v2`;
  }
  private async ok(council: string, auth: string | undefined) { await this.scim.authorise(council, auth); }
  private send(res: any, status: number, body: any) { res.status(status).type('application/scim+json').send(JSON.stringify(body)); }

  @Get('ServiceProviderConfig') async spc(@Param('council') c: string, @Headers('authorization') a: string, @Res() res: any) { await this.ok(c, a); this.send(res, 200, this.scim.serviceProviderConfig()); }
  @Get('ResourceTypes') async rt(@Param('council') c: string, @Headers('authorization') a: string, @Res() res: any) { await this.ok(c, a); this.send(res, 200, this.scim.resourceTypes()); }

  @Get('Users') async listUsers(@Param('council') c: string, @Headers('authorization') a: string, @Query() q: any, @Req() req: any, @Res() res: any) {
    await this.ok(c, a); this.send(res, 200, await this.scim.listUsers(c, this.base(req, c), q));
  }
  @Get('Users/:id') async getUser(@Param('council') c: string, @Param('id') id: string, @Headers('authorization') a: string, @Req() req: any, @Res() res: any) {
    await this.ok(c, a); this.send(res, 200, await this.scim.getUser(c, this.base(req, c), id));
  }
  @Post('Users') async createUser(@Param('council') c: string, @Headers('authorization') a: string, @Body() b: any, @Req() req: any, @Res() res: any) {
    await this.ok(c, a); this.send(res, 201, await this.scim.createUser(c, this.base(req, c), b));
  }
  @Put('Users/:id') async putUser(@Param('council') c: string, @Param('id') id: string, @Headers('authorization') a: string, @Body() b: any, @Req() req: any, @Res() res: any) {
    await this.ok(c, a); this.send(res, 200, await this.scim.replaceUser(c, this.base(req, c), id, b));
  }
  @Patch('Users/:id') async patchUser(@Param('council') c: string, @Param('id') id: string, @Headers('authorization') a: string, @Body() b: any, @Req() req: any, @Res() res: any) {
    await this.ok(c, a); this.send(res, 200, await this.scim.patchUser(c, this.base(req, c), id, b));
  }
  @Delete('Users/:id') async deleteUser(@Param('council') c: string, @Param('id') id: string, @Headers('authorization') a: string, @Res() res: any) {
    await this.ok(c, a); await this.scim.deleteUser(c, id); res.status(204).end();
  }

  @Get('Groups') async listGroups(@Param('council') c: string, @Headers('authorization') a: string, @Query() q: any, @Req() req: any, @Res() res: any) {
    await this.ok(c, a); this.send(res, 200, await this.scim.listGroups(c, this.base(req, c), q));
  }
  @Get('Groups/:id') async getGroup(@Param('council') c: string, @Param('id') id: string, @Headers('authorization') a: string, @Req() req: any, @Res() res: any) {
    await this.ok(c, a); this.send(res, 200, await this.scim.getGroup(c, this.base(req, c), id));
  }
  @Post('Groups') async createGroup(@Param('council') c: string, @Headers('authorization') a: string, @Body() b: any, @Req() req: any, @Res() res: any) {
    await this.ok(c, a); this.send(res, 201, await this.scim.createGroup(c, this.base(req, c), b));
  }
  @Put('Groups/:id') async putGroup(@Param('council') c: string, @Param('id') id: string, @Headers('authorization') a: string, @Body() b: any, @Req() req: any, @Res() res: any) {
    await this.ok(c, a); this.send(res, 200, await this.scim.replaceGroup(c, this.base(req, c), id, b));
  }
  @Patch('Groups/:id') async patchGroup(@Param('council') c: string, @Param('id') id: string, @Headers('authorization') a: string, @Body() b: any, @Res() res: any) {
    await this.ok(c, a); await this.scim.patchGroup(c, id, b); res.status(204).end();
  }
  @Delete('Groups/:id') async deleteGroup(@Param('council') c: string, @Param('id') id: string, @Headers('authorization') a: string, @Res() res: any) {
    await this.ok(c, a); await this.scim.deleteGroup(c, id); res.status(204).end();
  }
}

/** Administration: the group to role mapping and the SCIM token (admin.config). */
@Controller('api/admin/sso')
export class SsoGroupsAdminController {
  constructor(private readonly groups: GroupRolesService, private readonly scim: ScimService) {}

  @Get('group-roles') @RequirePermission('admin.config')
  list(@Council() c: string) { return this.groups.list(c); }

  @Post('group-roles') @RequirePermission('admin.config')
  add(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.groups.add(c, u?.id || null, b); }

  @Delete('group-roles/:id') @RequirePermission('admin.config')
  remove(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.groups.remove(c, u?.id || null, id); }

  @Post('scim-token') @RequirePermission('admin.config') @HttpCode(200)
  token(@Council() c: string, @CurrentUser() u: any) { return this.scim.newToken(c, u?.id || null); }
}

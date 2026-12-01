import { Body, Controller, Get, Header, Param, Post, Patch, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CertificatesService } from './certificates.service';

import { PermModule } from '../auth/auth.decorators';

@PermModule('property')
@Controller('api/certificates')
export class CertificatesController {
  constructor(private readonly svc: CertificatesService) {}

  @Get('types')
  types(@Council() c: string) { return this.svc.types(c); }

  /** Every certificate issued, newest first (11 November: Certificates has a
   *  menu heading of its own, with a register across all properties). */
  @Get('register')
  register(@Council() c: string, @Query('type') type?: string, @Query('q') q?: string, @Query('status') status?: string) { return this.svc.register(c, { type, q, status }); }

  @Get('property/:pid')
  listForProperty(@Council() c: string, @Param('pid') pid: string) { return this.svc.listForProperty(c, pid); }

  @Post()
  issue(@Council() c: string, @ActingUser() u: string | null, @Body() body: any) { return this.svc.issue(c, u || null, body); }

  @Get(':id')
  getOne(@Council() c: string, @Param('id') id: string) { return this.svc.getOne(c, id); }

  @Patch(':id/content')
  updateContent(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() body: any) {
    return this.svc.updateContent(c, u || null, id, body);
  }

  @Patch(':id/cancel')
  cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cancel(c, u || null, id); }

  @Get(':id/print')
  @Header('Content-Type', 'text/html; charset=utf-8')
  print(@Council() c: string, @Param('id') id: string) { return this.svc.printHtml(c, id); }

  @Post(':id/email')
  email(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.emailCertificate(c, u || null, id, b); }
}

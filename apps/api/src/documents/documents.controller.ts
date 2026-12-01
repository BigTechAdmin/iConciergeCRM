import { Body, Controller, Delete, Get, Header, Param, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { DocumentsService } from './documents.service';

import { PermModule } from '../auth/auth.decorators';

@PermModule('property')
@Controller('api')
export class DocumentsController {
  constructor(private readonly svc: DocumentsService) {}

  // Templates (the library)
  @Get('document-templates')
  templates(@Council() c: string, @Query('all') all?: string) { return this.svc.listTemplates(c, all === '1'); }
  @Post('document-templates/extract')
  extract(@Body() b: any) { return this.svc.extractTemplate(b?.fileBase64, b?.fileName || ''); }
  @Post('document-templates')
  createTemplate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createTemplate(c, u || null, b); }
  @Patch('document-templates/:id')
  updateTemplate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.updateTemplate(c, u || null, id, b); }
  @Delete('document-templates/:id')
  deleteTemplate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteTemplate(c, u || null, id); }

  // Documents against a property
  @Get('documents/property/:pid')
  listForProperty(@Council() c: string, @Param('pid') pid: string) { return this.svc.listForProperty(c, pid); }
  @Post('documents')
  create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createDocument(c, u || null, b); }
  @Get('documents/:id')
  getOne(@Council() c: string, @Param('id') id: string) { return this.svc.getDocument(c, id); }
  @Patch('documents/:id')
  update(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.updateDocument(c, u || null, id, b); }
  @Delete('documents/:id')
  remove(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteDocument(c, u || null, id); }
  @Get('documents/:id/print')
  @Header('Content-Type', 'text/html; charset=utf-8')
  print(@Council() c: string, @Param('id') id: string) { return this.svc.printHtml(c, id); }
  @Post('documents/:id/email')
  email(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.emailDocument(c, u || null, id, b); }
}

import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { WhsService } from './whs.service';

@PermModule('people')
@Controller('api/whs')
export class WhsController {
  constructor(private readonly svc: WhsService) {}

  @Get('incidents') incidents(@Council() c: string) { return this.svc.incidents(c); }
  @Get('incidents/:id') incident(@Council() c: string, @Param('id') id: string) { return this.svc.incident(c, id); }
  @Post('incidents') create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.createIncident(c, u || null, b);
  }
  @Post('incidents/:id/actions') addAction(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.addAction(c, u || null, id, b);
  }
  @Post('incidents/:id/status') setStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.setStatus(c, u || null, id, b?.status);
  }

  // ---- documents on an incident (download is the shared GET /api/org/documents/:id) ----
  @Get('incidents/:id/documents') docs(@Council() c: string, @Param('id') id: string) {
    return this.svc.listDocuments(c, id);
  }
  @Post('incidents/:id/documents') addDoc(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.addDocument(c, u || null, id, b);
  }
}

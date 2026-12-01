import { Module } from '@nestjs/common';
import { AuditTrailController } from './audit-trail.controller';
import { AuditTrailService } from './audit-trail.service';
import { SiemService } from './siem.service';
import { SiemController } from './siem.controller';

@Module({ providers: [AuditTrailService, SiemService], controllers: [AuditTrailController, SiemController], exports: [AuditTrailService, SiemService] })
export class AuditTrailModule {}

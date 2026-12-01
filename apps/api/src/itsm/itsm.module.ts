import { Module } from '@nestjs/common';
import { SrModule } from '../servicerequests/sr.module';
import { LowcodeModule } from '../lowcode/lowcode.module';
import { PushModule } from '../push/push.module';
import { EmailModule } from '../email/email.module';
import { ItsmService } from './itsm.service';
import { ItsmConfigService } from './itsm-config.service';
import { ItsmCmdbService } from './itsm-cmdb.service';
import { ItsmProvisionService } from './itsm-provision.service';
import { ItsmController, MyItController } from './itsm.controller';

/** IT Service Management (build 41): incidents, requests, problems, changes, releases, the CMDB and software installation. */
@Module({
  imports: [SrModule, LowcodeModule, PushModule, EmailModule],
  controllers: [ItsmController, MyItController],
  providers: [ItsmService, ItsmConfigService, ItsmCmdbService, ItsmProvisionService],
  exports: [ItsmService],
})
export class ItsmModule {}

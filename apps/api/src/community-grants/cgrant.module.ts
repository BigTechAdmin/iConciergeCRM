import { Module } from '@nestjs/common';
import { PortalModule } from '../portal/portal.module';
import { GrantsModule } from '../grants/grants.module';
import { ApModule } from '../ap/ap.module';
import { ArModule } from '../ar/ar.module';
import { LowcodeModule } from '../lowcode/lowcode.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { EmailModule } from '../email/email.module';
import { BrandModule } from '../brand/brand.module';
import { CgrantService } from './cgrant.service';
import { CgrantAssessService } from './cgrant-assess.service';
import { CgrantFundingService } from './cgrant-funding.service';
import { CgrantController, MyGrantAssessmentsController, PortalGrantsController } from './cgrant.controller';

/** Community grants the council gives (build 42): rounds, applications, assessment, funding. */
@Module({
  imports: [PortalModule, GrantsModule, ApModule, ArModule, LowcodeModule, AttachmentsModule, EmailModule, BrandModule],
  controllers: [CgrantController, MyGrantAssessmentsController, PortalGrantsController],
  providers: [CgrantService, CgrantAssessService, CgrantFundingService],
  exports: [CgrantService],
})
export class CommunityGrantsModule {}

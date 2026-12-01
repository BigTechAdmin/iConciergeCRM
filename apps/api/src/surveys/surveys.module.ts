import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { SmsModule } from '../sms/sms.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SubBrandsModule } from '../subbrands/sub-brands.module';
import { PortalModule } from '../portal/portal.module';
import { SurveysService } from './surveys.service';
import { SurveyRuntimeService } from './survey-runtime.service';
import { SurveyReportService } from './survey-report.service';
import { SurveysController, PublicSurveyController, PortalSurveysController } from './surveys.controller';

/** Customer experience surveys (build 44): design, distribution, answering and reporting. */
@Module({
  imports: [EmailModule, SmsModule, NotificationsModule, SubBrandsModule, PortalModule],
  providers: [SurveysService, SurveyRuntimeService, SurveyReportService],
  controllers: [SurveysController, PublicSurveyController, PortalSurveysController],
  exports: [SurveysService],
})
export class SurveysModule {}

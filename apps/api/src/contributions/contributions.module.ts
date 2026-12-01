import { Module } from '@nestjs/common';
import { ContributionsService } from './contributions.service';
import { ContributionsController } from './contributions.controller';
import { FinanceModule } from '../finance/finance.module';
import { EmailModule } from '../email/email.module';
import { ReportingModule } from '../reporting/reporting.module';
import { DcAgreementsService } from './dc-agreements.service';
import { DcProjectsService } from './dc-projects.service';
import { DcInsightService } from './dc-insight.service';
import { DcT1Service } from './dc-t1.service';
import { DcAlertsService } from './dc-alerts.service';
import { DcReportsService } from './dc-reports.service';
import { DcDemoService } from './dc-demo.service';
import { DcController } from './dc.controller';

/* The developer contributions register, and (BTC-SPEC-DC-01) planning
   agreements, securities, infrastructure projects, the forecast, TechnologyOne,
   the alerts and the reports. JobsModule is @Global, so the maintenance tick the
   alerts hang off arrives without an import. */
@Module({
  imports: [FinanceModule, EmailModule, ReportingModule],
  providers: [ContributionsService, DcAgreementsService, DcProjectsService, DcInsightService, DcT1Service, DcAlertsService, DcReportsService, DcDemoService],
  controllers: [ContributionsController, DcController],
  exports: [ContributionsService, DcAgreementsService],
})
export class ContributionsModule {}

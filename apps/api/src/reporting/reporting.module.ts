import { TableExportController } from './table-export.controller';
import { Module } from '@nestjs/common';
import { StatutoryReportsService } from './statutory-reports.service';
import { StatutoryReportsController } from './statutory-reports.controller';
import { ReportScheduleService } from './report-schedule.service';
import { ReportScheduleController } from './report-schedule.controller';
import { LowcodeModule } from '../lowcode/lowcode.module';
import { EmailModule } from '../email/email.module';
import { ExportApprovalService } from './export-approval.service';

@Module({ imports: [LowcodeModule, EmailModule], providers: [StatutoryReportsService, ReportScheduleService, ExportApprovalService], controllers: [StatutoryReportsController, ReportScheduleController, TableExportController], exports: [ReportScheduleService, ExportApprovalService] })
export class ReportingModule {}

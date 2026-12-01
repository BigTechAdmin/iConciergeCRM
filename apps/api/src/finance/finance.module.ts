import { Module } from '@nestjs/common';
import { FinanceService } from './finance.service';
import { FinanceController } from './finance.controller';
import { OrgModule } from '../org/org.module';
import { BankStatementsService } from './bank-statements.service';
import { BankStatementsController } from './bank-statements.controller';
import { FinanceSetupService } from './finance-setup.service';
import { FinanceSetupController } from './finance-setup.controller';

/* OrgModule for the approvals engine: a council can require a journal to be
   approved by somebody other than its preparer before it posts. OrgModule
   imports only EmailModule, so there is no cycle back to here. */
@Module({ imports: [OrgModule], providers: [FinanceService, BankStatementsService, FinanceSetupService], controllers: [FinanceController, BankStatementsController, FinanceSetupController], exports: [FinanceService, FinanceSetupService] })
export class FinanceModule {}

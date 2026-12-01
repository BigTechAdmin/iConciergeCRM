import { Module } from '@nestjs/common';
import { PayrollService } from './payroll.service';
import { PayrollController } from './payroll.controller';
import { FinanceModule } from '../finance/finance.module';
import { OrgModule } from '../org/org.module';
import { EmailModule } from '../email/email.module';
import { PayrollReportsService } from './payroll-reports.service';
import { PayrollReportsController } from './payroll-reports.controller';
import { ExternalPayrollService } from './external-payroll.service';
import { ExternalPayrollController } from './external-payroll.controller';
import { PayrollAdjustmentsService } from './payroll-adjustments.service';
import { PayrollAdjustmentsController } from './payroll-adjustments.controller';
import { PayCloseService } from './pay-close.service';
import { PayCloseController } from './pay-close.controller';
import { AwardEngineService } from './award-engine.service';
import { AwardEngineController } from './award-engine.controller';
import { FlexiService } from './flexi.service';
import { AwardCurrencyService } from './award-currency.service';
import { AwardCurrencyController } from './award-currency.controller';
import { FlexiController } from './flexi.controller';

/* FinanceModule is imported so a pay run's journal goes through the same
 * poster as every other journal in the product — the same balance check, the
 * same closed-period rule, the same numbering. Re-implementing a journal here
 * would be a second general ledger, which is how the two stop agreeing. */
@Module({
  imports: [FinanceModule, OrgModule, EmailModule],
  providers: [PayrollService, PayrollReportsService, ExternalPayrollService, PayrollAdjustmentsService, PayCloseService, AwardEngineService, FlexiService, AwardCurrencyService],
  controllers: [AwardCurrencyController, FlexiController, AwardEngineController, PayCloseController, ExternalPayrollController, PayrollAdjustmentsController, PayrollReportsController, PayrollController],
  exports: [AwardCurrencyService],
})
export class PayrollModule {}

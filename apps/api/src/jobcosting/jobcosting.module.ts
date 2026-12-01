import { RecurringJobsService } from './recurring-jobs.service';
import { Module } from '@nestjs/common';
import { JobCostingService } from './jobcosting.service';
import { JobCostingController } from './jobcosting.controller';
import { JobLinksService } from './job-links.service';
import { JobLinksController } from './job-links.controller';
// FinanceModule for the one journal-posting mechanism, and ArModule because a
// private works recovery and an agency claim both end as a debtor invoice.
// Neither imports this module, so there is no cycle back here.
import { FinanceModule } from '../finance/finance.module';
import { ArModule } from '../ar/ar.module';

@Module({
  imports: [FinanceModule, ArModule],
  providers: [JobCostingService, JobLinksService, RecurringJobsService],
  controllers: [JobLinksController, JobCostingController],
  exports: [JobCostingService],
})
export class JobCostingModule {}

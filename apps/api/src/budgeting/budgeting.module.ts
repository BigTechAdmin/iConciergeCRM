import { Module } from '@nestjs/common';
import { BudgetService } from './budget.service';
import { LtfpService } from './ltfp.service';
import { BudgetReviewService } from './budget-review.service';
import { BudgetingController } from './budgeting.controller';
import { AssetsModule } from '../assets/assets.module';
import { OrgModule } from '../org/org.module';

@Module({ imports: [AssetsModule, OrgModule], providers: [BudgetService, LtfpService, BudgetReviewService], controllers: [BudgetingController], exports: [BudgetService, BudgetReviewService] })
export class BudgetingModule {}

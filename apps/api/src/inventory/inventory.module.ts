import { Module } from '@nestjs/common';
import { InventoryService } from './inventory.service';
import { InventoryController } from './inventory.controller';
import { FuelFeedService } from './fuel-feed.service';
// FinanceModule for the one journal-posting mechanism: a receipt, an issue, a
// stocktake variance and a revaluation are all ordinary subledger journals and
// none of them is allowed its own INSERT into gl_entry. Finance does not import
// this module, so there is no cycle back here.
import { FinanceModule } from '../finance/finance.module';

@Module({
  imports: [FinanceModule],
  providers: [InventoryService, FuelFeedService],
  controllers: [InventoryController],
  exports: [InventoryService],
})
export class InventoryModule {}

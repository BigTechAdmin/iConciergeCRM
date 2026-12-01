import { Module } from '@nestjs/common';
import { CostAllocationService } from './cost-allocation.service';
import { CostAllocationController } from './cost-allocation.controller';
import { FinanceModule } from '../finance/finance.module';

@Module({
  imports: [FinanceModule],
  providers: [CostAllocationService],
  controllers: [CostAllocationController],
})
export class CostAllocationModule {}

import { Module } from '@nestjs/common';
import { StatementsService } from './statements.service';
import { StatementsController } from './statements.controller';
import { FinanceModule } from '../finance/finance.module';
import { AssetsModule } from '../assets/assets.module';

@Module({
  imports: [FinanceModule, AssetsModule],
  providers: [StatementsService],
  controllers: [StatementsController],
  exports: [StatementsService],
})
export class StatementsModule {}

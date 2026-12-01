import { Module } from '@nestjs/common';
import { InvestmentsService } from './investments.service';
import { InvestmentsController } from './investments.controller';
import { FinanceModule } from '../finance/finance.module';

@Module({ imports: [FinanceModule], providers: [InvestmentsService], controllers: [InvestmentsController] })
export class InvestmentsModule {}

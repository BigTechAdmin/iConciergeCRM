import { Module } from '@nestjs/common';
import { BorrowingsService } from './borrowings.service';
import { BorrowingsController } from './borrowings.controller';
import { FinanceModule } from '../finance/finance.module';
import { ApModule } from '../ap/ap.module';

@Module({ imports: [FinanceModule, ApModule], providers: [BorrowingsService], controllers: [BorrowingsController] })
export class BorrowingsModule {}

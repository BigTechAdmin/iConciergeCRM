import { FinanceModule } from '../finance/finance.module';
import { Module } from '@nestjs/common';
import { ReservesService } from './reserves.service';
import { ReservesController } from './reserves.controller';

@Module({ imports: [FinanceModule], providers: [ReservesService], controllers: [ReservesController], exports: [ReservesService] })
export class ReservesModule {}

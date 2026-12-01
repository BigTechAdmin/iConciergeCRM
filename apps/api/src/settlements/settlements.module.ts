import { ArModule } from '../ar/ar.module';
import { FinanceModule } from '../finance/finance.module';
import { Module } from '@nestjs/common';
import { RatesModule } from '../rates/rates.module';
import { SettlementsService } from './settlements.service';
import { SettlementsController, PaybleController } from './settlements.controller';

@Module({ imports: [RatesModule, ArModule, FinanceModule], providers: [SettlementsService], controllers: [SettlementsController, PaybleController] })
export class SettlementsModule {}

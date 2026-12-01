import { ArModule } from '../ar/ar.module';
import { ApModule } from '../ap/ap.module';
import { Module } from '@nestjs/common';
import { GrantsService } from './grants.service';
import { GrantsController } from './grants.controller';
import { FinanceModule } from '../finance/finance.module';

@Module({ imports: [FinanceModule, ArModule, ApModule], providers: [GrantsService], controllers: [GrantsController], exports: [GrantsService] })
export class GrantsModule {}

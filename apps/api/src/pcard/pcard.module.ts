import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module';
import { OrgModule } from '../org/org.module';
import { PcardService } from './pcard.service';
import { PcardController } from './pcard.controller';

/** Purchasing cards (M10). OrgModule for who may approve as supervisor. */
@Module({ imports: [FinanceModule, OrgModule], providers: [PcardService], controllers: [PcardController] })
export class PcardModule {}

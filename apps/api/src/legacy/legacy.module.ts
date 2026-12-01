import { Module } from '@nestjs/common';
import { LegacyHistoryService } from './legacy-history.service';
import { LegacyArchiveController, LegacyLedgerController, LegacyPayrollController } from './legacy-history.controller';

@Module({ providers: [LegacyHistoryService], controllers: [LegacyLedgerController, LegacyPayrollController, LegacyArchiveController] })
export class LegacyModule {}

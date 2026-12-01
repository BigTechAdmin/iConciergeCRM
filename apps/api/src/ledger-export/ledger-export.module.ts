import { Module } from '@nestjs/common';
import { LedgerExportService } from './ledger-export.service';
import { LedgerExportController } from './ledger-export.controller';

/** General ledger, debtor and receipt exports for another finance system (BR-E04). */
@Module({ providers: [LedgerExportService], controllers: [LedgerExportController] })
export class LedgerExportModule {}

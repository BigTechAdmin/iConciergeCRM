import { Module } from '@nestjs/common';
import { ApService } from './ap.service';
import { ApController } from './ap.controller';
import { FinanceModule } from '../finance/finance.module';
import { OrgModule } from '../org/org.module';
import { EmailModule } from '../email/email.module';
import { ApExtrasService } from './ap-extras.service';
import { InventoryModule } from '../inventory/inventory.module';

import { OcrService } from '../common/ocr.service';
import { ApCaptureService } from './ap-capture.service';

@Module({ imports: [FinanceModule, OrgModule, EmailModule, InventoryModule], providers: [ApService, ApExtrasService, OcrService, ApCaptureService], controllers: [ApController], exports: [ApService, ApExtrasService] })
export class ApModule {}

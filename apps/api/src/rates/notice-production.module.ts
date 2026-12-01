import { Module } from '@nestjs/common';
import { RatesModule } from './rates.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { NoticeProductionService } from './notice-production.service';
import { NoticeProductionController } from './notice-production.controller';

/** Notices through a notice production supplier (M06 WP01.01, WP01.27). */
@Module({ imports: [RatesModule, AttachmentsModule], providers: [NoticeProductionService], controllers: [NoticeProductionController], exports: [NoticeProductionService] })
export class NoticeProductionModule {}

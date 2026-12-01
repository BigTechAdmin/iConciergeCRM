import { Module } from '@nestjs/common';
import { SrModule } from '../servicerequests/sr.module';
import { ConfigTransferService } from './config-transfer.service';
import { ConfigTransferController } from './config-transfer.controller';

@Module({ imports: [SrModule], providers: [ConfigTransferService], controllers: [ConfigTransferController] })
export class ConfigTransferModule {}

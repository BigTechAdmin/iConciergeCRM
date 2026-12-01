import { Module } from '@nestjs/common';
import { WhsService } from './whs.service';
import { WhsController } from './whs.controller';
import { RiskService } from './risk.service';
import { RiskController } from './risk.controller';

@Module({
  providers: [WhsService, RiskService],
  controllers: [WhsController, RiskController],
})
export class WhsModule {}

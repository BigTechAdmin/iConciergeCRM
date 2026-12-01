import { Module } from '@nestjs/common';
import { StpService } from './stp.service';
import { StpController } from './stp.controller';
import { StpLodgementService } from './stp-lodgement.service';

@Module({
  providers: [StpService, StpLodgementService],
  controllers: [StpController],
})
export class StpModule {}

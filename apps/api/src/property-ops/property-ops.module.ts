import { Module } from '@nestjs/common';
import { PropertyOpsService } from './property-ops.service';
import { PropertyOpsController } from './property-ops.controller';

@Module({
  providers: [PropertyOpsService],
  controllers: [PropertyOpsController],
})
export class PropertyOpsModule {}

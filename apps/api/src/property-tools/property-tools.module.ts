import { Module } from '@nestjs/common';
import { PropertyToolsService } from './property-tools.service';
import { PropertyToolsController } from './property-tools.controller';

@Module({
  providers: [PropertyToolsService],
  controllers: [PropertyToolsController],
})
export class PropertyToolsModule {}

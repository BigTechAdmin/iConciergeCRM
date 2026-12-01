import { Module } from '@nestjs/common';
import { HrFormsService } from './hrforms.service';
import { HrFormsController } from './hrforms.controller';

@Module({
  providers: [HrFormsService],
  controllers: [HrFormsController],
})
export class HrFormsModule {}

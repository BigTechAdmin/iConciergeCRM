import { Module } from '@nestjs/common';
import { TimeService } from './time.service';
import { TimeController } from './time.controller';
import { TimesheetPaperService } from './timesheet-paper.service';
import { OcrService } from '../common/ocr.service';

@Module({
  providers: [TimeService, TimesheetPaperService, OcrService],
  controllers: [TimeController],
})
export class TimeModule {}

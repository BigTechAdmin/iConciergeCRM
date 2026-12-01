import { Module } from '@nestjs/common';
import { PublicHolidaysController } from './public-holidays.controller';
import { PublicHolidaysService } from './public-holidays.service';
import { PublicHolidaySyncService } from './public-holiday-sync.service';

/**
 * JobsModule is @Global, so JobService, JobRegistry and MaintenanceService — the
 * queue the recompute runs on and the tick that schedules it — arrive without
 * being imported here.
 */
@Module({
  controllers: [PublicHolidaysController],
  providers: [PublicHolidaysService, PublicHolidaySyncService],
  exports: [PublicHolidaysService],
})
export class PublicHolidaysModule {}

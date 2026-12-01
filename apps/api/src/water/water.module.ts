import { Module } from '@nestjs/common';
import { WaterService } from './water.service';
import { WaterController } from './water.controller';
// NotificationsModule for the consumption alert that goes to the account holder.
// BrandService needs no import: BrandModule is @Global, because everything that
// prints needs it.
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [NotificationsModule],
  providers: [WaterService],
  controllers: [WaterController],
  exports: [WaterService],
})
export class WaterModule {}

import { Module } from '@nestjs/common';
import { DueRemindersService } from './due-reminders.service';
import { RemindersController } from './reminders.controller';
import { NotificationsModule } from '../notifications/notifications.module';
import { EmailModule } from '../email/email.module';
import { PermitsModule } from '../permits/permits.module';
import { ParkingModule } from '../parking/parking.module';

/**
 * JobsModule is @Global, so MaintenanceService — the tick this hangs off — and
 * TenantService arrive without being imported.
 *
 * PermitsModule is imported for the one sweep that is delegated rather than
 * reimplemented: expiring a permit also tells the holder, and a second copy of
 * that would drift. Permits imports Finance, Notifications, Disposal and
 * Payments, none of which import reminders, so there is no cycle.
 */
@Module({
  imports: [NotificationsModule, EmailModule, PermitsModule, ParkingModule],
  providers: [DueRemindersService],
  controllers: [RemindersController],
  exports: [DueRemindersService],
})
export class RemindersModule {}

import { Module } from '@nestjs/common';
import { ParkingService } from './parking.service';
import { ParkingPermitService } from './parking-permit.service';
import { IdentityRegistry } from './identity.registry';
import { ParkingIdentityService } from './identity.service';
import { ParkingController } from './parking.controller';
import { PermitsModule } from '../permits/permits.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AttachmentsModule } from '../attachments/attachments.module';

/**
 * Parking permits: resident, visitor and carer.
 *
 * Imports PermitsModule rather than reimplementing a permit lifecycle. A
 * parking permit is applied for, assessed, paid for, issued, expires and is
 * renewed exactly as every other permit in this product is, and all of that
 * already exists with a number, a fee ledger, conditions, an event history and
 * a resident application path. What parking adds is the area, the vehicle, the
 * household entitlement, the residency proof and the ranger's check.
 *
 * NO CYCLE: PermitsModule imports Finance, Notifications, Disposal and
 * Payments, and none of those imports parking. AttachmentsModule imports
 * nothing at all, so it cannot close one either; it is here because a residency
 * document is a document and goes through the one uploader.
 */
@Module({
  imports: [PermitsModule, NotificationsModule, AttachmentsModule],
  providers: [ParkingService, ParkingPermitService, IdentityRegistry, ParkingIdentityService],
  controllers: [ParkingController],
  /* Both exported because the PORTAL needs them: a resident applies for a
     parking permit, uploads evidence, enters a posted code, activates a visitor
     day and reads their own digital permit, and every one of those answers has
     to be composed in one place so the resident projection cannot grow a second,
     wider version of itself. */
  exports: [ParkingService, ParkingPermitService, IdentityRegistry, ParkingIdentityService],
})
export class ParkingModule {}

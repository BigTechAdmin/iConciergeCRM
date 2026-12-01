import { Module } from '@nestjs/common';
import { PortalModule } from '../portal/portal.module';
import { PortalAuthGuard } from '../portal/portal.guard';
import { AbrService } from './abr.service';
import { AbrController, PortalAbrController } from './abr.controller';

/** ABN Lookup (the Australian Business Register), for staff and the resident app. */
@Module({
  imports: [PortalModule],
  providers: [AbrService, PortalAuthGuard],
  controllers: [AbrController, PortalAbrController],
  exports: [AbrService],
})
export class AbrModule {}

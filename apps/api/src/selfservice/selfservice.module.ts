import { Module } from '@nestjs/common';
import { SelfServiceService } from './selfservice.service';
import { SelfServiceController, PoolFleetController } from './selfservice.controller';
import { TimeService } from '../time/time.service';
import { RosterService } from '../roster/roster.service';
import { PerformanceService } from '../performance/performance.service';
import { HrFormsService } from '../hrforms/hrforms.service';
import { LeaveService } from '../org/leave.service';
import { FlexiService } from '../payroll/flexi.service';
import { FieldTimeService } from './field-time.service';
import { PoolVehicleService } from './pool-vehicle.service';
import { PlantModule } from '../plant/plant.module';
import { FleetModule } from '../fleet/fleet.module';

@Module({
  imports: [PlantModule, FleetModule],
  // The underlying module services are stateless (they only use the global
  // TenantService), so we compose them here to reuse their logic behind the
  // ownership-guarded self-service surface.
  providers: [SelfServiceService, FieldTimeService, PoolVehicleService, TimeService, RosterService, PerformanceService, HrFormsService, LeaveService, FlexiService],
  controllers: [SelfServiceController, PoolFleetController],
})
export class SelfServiceModule {}

import { Module } from '@nestjs/common';
import { AnimalsModule } from '../animals/animals.module';
import { PoolFireModule } from '../poolfire/poolfire.module';
import { HealthModule } from '../health/health.module';
import { ResidentApplicationsService } from './resident-applications.service';
import { AnimalApplicationsController, PoolFireApplicationsController, PremisesApplicationsController } from './resident-applications.controller';

@Module({
  imports: [AnimalsModule, PoolFireModule, HealthModule],
  controllers: [AnimalApplicationsController, PoolFireApplicationsController, PremisesApplicationsController],
  providers: [ResidentApplicationsService],
  exports: [ResidentApplicationsService],
})
export class ResidentApplicationsModule {}

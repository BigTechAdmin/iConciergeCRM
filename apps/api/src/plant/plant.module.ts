import { Module } from '@nestjs/common';
import { PlantService } from './plant.service';
import { PlantController } from './plant.controller';
import { PlantReportsService } from './plant-reports.service';
import { PlantReportsController } from './plant-reports.controller';
import { PlantRecordsService } from './plant-records.service';
import { PlantRecordsController, AttractiveItemsController } from './plant-records.controller';
// FinanceModule for the one journal-posting mechanism (a plant recovery and a
// labour recovery are both ordinary subledger journals), and EmailModule for the
// commissioning notice. Neither imports this module, so there is no cycle.
import { FinanceModule } from '../finance/finance.module';
import { EmailModule } from '../email/email.module';

@Module({
  imports: [FinanceModule, EmailModule],
  providers: [PlantService, PlantReportsService, PlantRecordsService],
  controllers: [PlantReportsController, PlantRecordsController, AttractiveItemsController, PlantController],
  exports: [PlantService],
})
export class PlantModule {}

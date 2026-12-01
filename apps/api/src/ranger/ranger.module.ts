import { Module } from '@nestjs/common';
import { InfringementsModule } from '../infringements/infringements.module';
import { RatesModule } from '../rates/rates.module';
import { RangerController, VolunteersController } from './ranger.controller';
import { RangerService } from './ranger.service';
import { VolunteersService } from './volunteers.service';
import { RangerFieldService } from './ranger-field.service';

/** Ranger services: licensed premises, firebreaks, compliance cases, works on
 *  the rates and bushfire volunteers (WP13.13 to WP13.21). */
@Module({
  imports: [InfringementsModule, RatesModule],
  controllers: [RangerController, VolunteersController],
  providers: [RangerService, VolunteersService, RangerFieldService],
  exports: [RangerService],
})
export class RangerModule {}

import { Module } from '@nestjs/common';
import { WorksScheduleService } from './works-schedule.service';
import { WorksScheduleController } from './works-schedule.controller';

@Module({ controllers: [WorksScheduleController], providers: [WorksScheduleService], exports: [WorksScheduleService] })
export class WorksScheduleModule {}

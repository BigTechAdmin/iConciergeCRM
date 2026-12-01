import { Module } from '@nestjs/common';
import { FieldService } from './field.service';
import { FieldController } from './field.controller';
import { PlanningModule } from '../planning/planning.module';
import { RangerModule } from '../ranger/ranger.module';

@Module({ imports: [PlanningModule, RangerModule], providers: [FieldService], controllers: [FieldController] })
export class FieldModule {}

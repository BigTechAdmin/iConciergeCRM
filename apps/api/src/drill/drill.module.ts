import { Module } from '@nestjs/common';
import { DrillService } from './drill.service';
import { DrillController } from './drill.controller';

/** Drill-down from any summary figure to the transactions behind it. */
@Module({ providers: [DrillService], controllers: [DrillController], exports: [DrillService] })
export class DrillModule {}

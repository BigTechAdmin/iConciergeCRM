import { Module } from '@nestjs/common';
import { RosterService } from './roster.service';
import { RosterController } from './roster.controller';
import { RosterPlanningService } from './roster-planning.service';

@Module({
  providers: [RosterService, RosterPlanningService],
  controllers: [RosterController],
})
export class RosterModule {}

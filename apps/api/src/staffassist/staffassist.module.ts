import { Module } from '@nestjs/common';
import { StaffAssistService } from './staffassist.service';
import { StaffAssistController } from './staffassist.controller';

@Module({ providers: [StaffAssistService], controllers: [StaffAssistController] })
export class StaffAssistModule {}

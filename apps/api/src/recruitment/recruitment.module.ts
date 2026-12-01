import { Module } from '@nestjs/common';
import { RecruitmentService } from './recruitment.service';
import { RecruitmentController, PublicRecruitmentController } from './recruitment.controller';
import { NewStarterService } from './new-starter.service';
import { EmailModule } from '../email/email.module';

@Module({
  imports: [EmailModule],
  providers: [RecruitmentService, NewStarterService],
  controllers: [RecruitmentController, PublicRecruitmentController],
})
export class RecruitmentModule {}

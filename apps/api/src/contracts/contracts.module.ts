import { ApModule } from '../ap/ap.module';
import { Module } from '@nestjs/common';
import { ContractsService } from './contracts.service';
import { ContractsController } from './contracts.controller';
// EmailModule for the one notice this module sends: the records officer being
// told a closed contract's file can be archived. Everything else that fires
// before a date goes through the reminders module's watches, which is where
// every other date in the product is watched from.
import { EmailModule } from '../email/email.module';

@Module({
  imports: [EmailModule, ApModule],
  providers: [ContractsService],
  controllers: [ContractsController],
  exports: [ContractsService],
})
export class ContractsModule {}

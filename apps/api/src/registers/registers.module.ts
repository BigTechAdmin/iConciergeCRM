import { Module } from '@nestjs/common';
import { RegistersService } from './registers.service';
import { RegistersController } from './registers.controller';
// EmailModule for the one notice this module sends: the records officer being
// told which legal documents are ready for the business classification scheme.
// Every date this module watches goes through the reminders module's watches,
// which is where every other date in the product is watched from.
import { EmailModule } from '../email/email.module';
// ArModule because a cemetery fee and a lease rent are invoiced through the one
// accounts receivable mechanism. A second invoice writer would be a second set
// of figures for the finance module to disagree with.
import { ArModule } from '../ar/ar.module';

@Module({
  imports: [EmailModule, ArModule],
  providers: [RegistersService],
  controllers: [RegistersController],
  exports: [RegistersService],
})
export class RegistersModule {}

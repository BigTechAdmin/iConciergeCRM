import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { SrModule } from '../servicerequests/sr.module';
import { ComplaintsModule } from '../complaints/complaints.module';
import { InboundEmailService } from './inbound-email.service';
import { InboundEmailController } from './inbound-email.controller';

@Module({ imports: [EmailModule, AttachmentsModule, SrModule, ComplaintsModule], providers: [InboundEmailService], controllers: [InboundEmailController] })
export class InboundEmailModule {}

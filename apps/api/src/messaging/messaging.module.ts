import { Module } from '@nestjs/common';
import { MessagingController } from './messaging.controller';
import { MessageTemplateService } from './message-template.service';
import { EmailModule } from '../email/email.module';

/**
 * Message templates.
 *
 * Imports EmailModule for the test send, and nothing else: BrandModule is
 * @Global, so the council's colour arrives without an import.
 *
 * It EXPORTS MessageTemplateService, which is the point. The notifications
 * module asks it to render a notice at delivery time, and that is the single
 * integration point for the whole feature: one place where a council's own
 * wording replaces the wording written into the code, rather than a change at
 * each of the twenty-five call sites that raise a notice.
 */
@Module({
  imports: [EmailModule],
  controllers: [MessagingController],
  providers: [MessageTemplateService],
  exports: [MessageTemplateService],
})
export class MessagingModule {}

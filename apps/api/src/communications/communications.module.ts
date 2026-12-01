import { Module } from '@nestjs/common';
import { CommunicationsService } from './communications.service';
import { CommunicationsController } from './communications.controller';
import { SentMessageService } from './sent-message.service';

/**
 * The communications timeline, and the sent copies of the messages on it.
 *
 * SentMessageService is EXPORTED, and EmailModule is the only importer that
 * matters: the archive is written from `EmailService.send`, which is the one door
 * every email in this product goes out of. Nothing else in the product calls
 * `archive()`, deliberately — see the note at the top of sent-message.service.ts.
 */
@Module({
  providers: [CommunicationsService, SentMessageService],
  controllers: [CommunicationsController],
  exports: [CommunicationsService, SentMessageService],
})
export class CommunicationsModule {}

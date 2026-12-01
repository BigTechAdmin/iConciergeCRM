import { Module } from '@nestjs/common';
import { DocumentsService } from './documents.service';
import { DocumentsController } from './documents.controller';
import { EmailModule } from '../email/email.module';
import { MessagingModule } from '../messaging/messaging.module';

/* MessagingModule so a council can write the covering note. The document
 * itself is still rendered here and attached. */
@Module({ imports: [EmailModule, MessagingModule], providers: [DocumentsService], controllers: [DocumentsController] })
export class DocumentsModule {}

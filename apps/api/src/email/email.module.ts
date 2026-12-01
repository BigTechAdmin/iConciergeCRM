import { Module } from '@nestjs/common';
import { EmailService } from './email.service';
import { EmailController } from './email.controller';
import { CommunicationsModule } from '../communications/communications.module';

@Module({ imports: [CommunicationsModule], providers: [EmailService], controllers: [EmailController], exports: [EmailService] })
export class EmailModule {}

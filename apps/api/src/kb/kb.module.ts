import { Module } from '@nestjs/common';
import { KbService } from './kb.service';
import { KbController } from './kb.controller';
import { KbCommunityService } from './kb-community.service';
import { EmailModule } from '../email/email.module';
import { MessagingModule } from '../messaging/messaging.module';

@Module({ imports: [EmailModule, MessagingModule], providers: [KbService, KbCommunityService], controllers: [KbController], exports: [KbService, KbCommunityService] })
export class KbModule {}

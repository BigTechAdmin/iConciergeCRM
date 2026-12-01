import { Module } from '@nestjs/common';
import { SrModule } from '../servicerequests/sr.module';
import { SocialChannelsService } from './social-channels.service';
import { SocialChannelsController, SocialChannelsInboundController } from './social-channels.controller';
import './social-secret';

@Module({ imports: [SrModule], providers: [SocialChannelsService], controllers: [SocialChannelsInboundController, SocialChannelsController] })
export class SocialChannelsModule {}

import { Module } from '@nestjs/common';
import { SmsService } from './sms.service';
import { SmsController } from './sms.controller';

/** Sending texts through the council's SMS provider (BR-E03). Imports nothing. */
@Module({ providers: [SmsService], controllers: [SmsController], exports: [SmsService] })
export class SmsModule {}

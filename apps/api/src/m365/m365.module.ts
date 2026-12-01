import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module';
import { M365Service } from './m365.service';
import { M365Controller } from './m365.controller';

/** Exchange calendars and SharePoint through Microsoft Graph (WP17.15). */
@Module({ imports: [EmailModule], providers: [M365Service], controllers: [M365Controller], exports: [M365Service] })
export class M365Module {}

import { Global, Module } from '@nestjs/common';
import { AgencyExchangeService } from './agency-exchange.service';
import { AgencyExchangeController } from './agency-exchange.controller';
import { SftpService } from './sftp.service';

/* Global, so the planning, penalty notice, animal and meeting modules can
   queue a message without importing each other (or this) by name. */
@Global()
@Module({ providers: [AgencyExchangeService, SftpService], controllers: [AgencyExchangeController], exports: [AgencyExchangeService, SftpService] })
export class AgencyExchangeModule {}

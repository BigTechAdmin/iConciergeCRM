import { Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { AuthModule } from '../auth/auth.module';
import { RatesModule } from '../rates/rates.module';
import { PlanningModule } from '../planning/planning.module';
import { CitizenService } from './citizen.service';
import { IntegrationClientsService } from './integration-clients.service';
import { OpenApiService } from './openapi.service';
import { IntegrationController } from './integration.controller';
import { IntegrationDirectoryService } from './integration-directory.service';
import { PowerBiService } from './powerbi.service';
import { VendorIntegrationsService } from './vendor-integrations.service';
import { VendorIntegrationsController, BankVerificationController } from './vendor-integrations.controller';

@Module({
  imports: [DiscoveryModule, AuthModule, RatesModule, PlanningModule],
  providers: [IntegrationClientsService, OpenApiService, CitizenService, IntegrationDirectoryService, PowerBiService, VendorIntegrationsService],
  exports: [VendorIntegrationsService],
  controllers: [IntegrationController, VendorIntegrationsController, BankVerificationController],
})
export class IntegrationModule {}

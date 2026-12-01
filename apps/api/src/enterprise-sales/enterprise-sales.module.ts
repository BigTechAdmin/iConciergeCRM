import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { InventoryModule } from '../inventory/inventory.module';
import { EnterpriseSalesService } from './enterprise-sales.service';
import { EnterpriseSalesController } from './enterprise-sales.controller';

@Module({ imports: [ArModule, InventoryModule], controllers: [EnterpriseSalesController], providers: [EnterpriseSalesService], exports: [EnterpriseSalesService] })
export class EnterpriseSalesModule {}

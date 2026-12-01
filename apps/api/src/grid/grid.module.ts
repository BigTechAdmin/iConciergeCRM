import { Module } from '@nestjs/common';
import { GridController } from './grid.controller';
import { DynamicQueryService } from '../query/dynamic-query.service';
import { RegistersController } from './registers.controller';
import { RegistersService } from './registers.service';
import { AddressTypesController } from './address-types.controller';
import { AddressTypesService } from './address-types.service';

@Module({
  providers: [DynamicQueryService, RegistersService, AddressTypesService],
  exports: [AddressTypesService],
  controllers: [GridController, RegistersController, AddressTypesController],
})
export class GridModule {}

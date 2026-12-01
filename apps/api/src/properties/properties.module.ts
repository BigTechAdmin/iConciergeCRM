import { Module } from '@nestjs/common';
import { PropertiesService } from './properties.service';
import { PropertiesController } from './properties.controller';
import { DynamicQueryService } from '../query/dynamic-query.service';
import { EntityWriterService } from '../write/entity-writer.service';
import { AddressService } from './address.service';
import { TitleTypesService } from './title-types.service';
import { TitleTypesController } from './title-types.controller';

@Module({
  providers: [PropertiesService, DynamicQueryService, EntityWriterService, AddressService, TitleTypesService],
  controllers: [PropertiesController, TitleTypesController],
  exports: [TitleTypesService],
})
export class PropertiesModule {}

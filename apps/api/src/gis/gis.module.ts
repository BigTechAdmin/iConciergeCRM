import { MapTilesController } from './map-tiles.controller';
import { Module } from '@nestjs/common';
import { GisService } from './gis.service';
import { GisController } from './gis.controller';
import { GisLayersService } from './gis-layers.service';
import { GisLayersController } from './gis-layers.controller';

/* The layers controller is listed FIRST so `api/gis/layers/...` is matched
   before anything in GisController that could take a parameter there. */
@Module({ providers: [GisService, GisLayersService], controllers: [GisLayersController, GisController, MapTilesController], exports: [GisLayersService] })
export class GisModule {}

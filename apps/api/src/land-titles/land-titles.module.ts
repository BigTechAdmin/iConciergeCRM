import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { LandTitlesService } from './land-titles.service';
import { LandTitlesController } from './land-titles.controller';

@Module({ imports: [ArModule], controllers: [LandTitlesController], providers: [LandTitlesService], exports: [LandTitlesService] })
export class LandTitlesModule {}

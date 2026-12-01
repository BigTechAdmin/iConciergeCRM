import { Module } from '@nestjs/common';
import { SearchService } from './search.service';
import { SearchController } from './search.controller';
import { WasteModule } from '../waste/waste.module';

@Module({ imports: [WasteModule], providers: [SearchService], controllers: [SearchController], exports: [SearchService] })
export class SearchModule {}

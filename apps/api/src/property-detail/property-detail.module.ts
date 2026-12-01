import { Module } from '@nestjs/common';
import { PropertyDetailService } from './property-detail.service';
import { PropertyDetailController, LandParcelsController } from './property-detail.controller';
import { PropertyBulkService } from './property-bulk.service';
import { PropertyBulkController } from './property-bulk.controller';
import { WasteModule } from '../waste/waste.module';

/* WasteModule for the kerbside assignment and clean-up dates the bulk update and
   the property form's kerbside panel apply. Waste imports nothing of property
   detail, so this cannot be circular. */
@Module({ imports: [WasteModule], providers: [PropertyDetailService, PropertyBulkService], controllers: [PropertyDetailController, LandParcelsController, PropertyBulkController] })
export class PropertyDetailModule {}

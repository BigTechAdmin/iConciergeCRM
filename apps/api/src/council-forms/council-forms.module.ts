import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PrivacyModule } from '../privacy/privacy.module';
import { CouncilFormsService } from './council-forms.service';
import { BinRequestsController, FireTimeController, NatureStripController, PermitInspectionsController, PersonalInfoController, RatingCategoryController, RebateAppsController } from './council-forms.controller';

@Module({
  imports: [ArModule, NotificationsModule, PrivacyModule],
  controllers: [PersonalInfoController, FireTimeController, PermitInspectionsController, RatingCategoryController, RebateAppsController, BinRequestsController, NatureStripController],
  providers: [CouncilFormsService],
  exports: [CouncilFormsService],
})
export class CouncilFormsModule {}

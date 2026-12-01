import { CapitalWipService } from './capital-wip.service';
import { Module } from '@nestjs/common';
import { AssetsService } from './assets.service';
import { AssetsController } from './assets.controller';
import { FinanceModule } from '../finance/finance.module';
import { OrgModule } from '../org/org.module';
import { AssetReportsService } from './asset-reports.service';
import { AssetReportsController } from './asset-reports.controller';
import { AssetFeedService } from './asset-feed.service';

import { AssetVisionApiService } from './asset-vision-api.service';

import { LinearAssetsService } from './linear-assets.service';
import { LinearAssetsController } from './linear-assets.controller';

@Module({ imports: [FinanceModule, OrgModule], providers: [CapitalWipService, AssetsService, LinearAssetsService, AssetReportsService, AssetFeedService, AssetVisionApiService], controllers: [AssetReportsController, LinearAssetsController, AssetsController], exports: [AssetsService, AssetFeedService] })
export class AssetsModule {}

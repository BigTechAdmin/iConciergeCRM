import { Module } from '@nestjs/common';
import { SubBrandsService } from './sub-brands.service';
import { SubBrandsController } from './sub-brands.controller';

/** Sub-brands (build 44). Exported for Community Engagement and Surveys, which both scope by it. */
@Module({ providers: [SubBrandsService], controllers: [SubBrandsController], exports: [SubBrandsService] })
export class SubBrandsModule {}

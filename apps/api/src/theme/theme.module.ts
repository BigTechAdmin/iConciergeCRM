import { Module } from '@nestjs/common';
import { PortalModule } from '../portal/portal.module';
import { PortalAuthGuard } from '../portal/portal.guard';
import { ThemeService } from './theme.service';
import { ThemeAdminController, ThemeController, PortalThemeController } from './theme.controller';

/** The council theme for both apps (Styling Migration R2 and R5). */
@Module({
  imports: [PortalModule],
  providers: [ThemeService, PortalAuthGuard],
  controllers: [ThemeController, ThemeAdminController, PortalThemeController],
  exports: [ThemeService],
})
export class ThemeModule {}

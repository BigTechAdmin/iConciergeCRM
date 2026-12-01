import { Module } from '@nestjs/common';
import { PortalModule } from '../portal/portal.module';
import { LibraryCoreModule } from './library-core.module';
import { LibrariesController, PortalLibraryController } from './libraries.controller';

@Module({ imports: [PortalModule, LibraryCoreModule], controllers: [LibrariesController, PortalLibraryController] })
export class LibrariesModule {}

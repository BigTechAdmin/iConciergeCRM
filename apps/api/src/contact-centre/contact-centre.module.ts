import { Module } from '@nestjs/common';
import { SrModule } from '../servicerequests/sr.module';
import { ContactCentreService } from './contact-centre.service';
import { ContactCentreController, ContactCentreEventsController } from './contact-centre.controller';

@Module({ imports: [SrModule], providers: [ContactCentreService], controllers: [ContactCentreEventsController, ContactCentreController] })
export class ContactCentreModule {}

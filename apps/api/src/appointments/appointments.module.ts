import { Module } from '@nestjs/common';
import { AppointmentsService } from './appointments.service';
import { AppointmentsController } from './appointments.controller';
import { EmailModule } from '../email/email.module';
import { CommunicationsModule } from '../communications/communications.module';
// NotificationsModule for the customer's service-update inbox. It imports only
// EmailModule (which imports CommunicationsModule), and neither of those imports
// appointments, so bringing it in here cannot create a circular dependency.
import { NotificationsModule } from '../notifications/notifications.module';
import { M365Module } from '../m365/m365.module';

@Module({ imports: [EmailModule, CommunicationsModule, NotificationsModule, M365Module], providers: [AppointmentsService], controllers: [AppointmentsController], exports: [AppointmentsService] })
export class AppointmentsModule {}

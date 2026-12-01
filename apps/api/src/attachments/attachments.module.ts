import { Module } from '@nestjs/common';
import { AttachmentsService } from './attachments.service';
import { AttachmentsController } from './attachments.controller';
import { M365Module } from '../m365/m365.module';

/* Exported because a module that takes a DOCUMENT from a resident has to store
   it the way every other document in this product is stored: one allow-list of
   file types, one checksum of the plaintext taken before anything is written,
   one records-metadata capture, and one storage service that knows whether the
   bytes go in the column or in a bucket. Parking needs it for a residency
   document, and a second, narrower uploader written inside the parking service
   is exactly how a product comes to accept an SVG in one place and refuse it in
   another. */
@Module({ imports: [M365Module], providers: [AttachmentsService], controllers: [AttachmentsController], exports: [AttachmentsService] })
export class AttachmentsModule {}

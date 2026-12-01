import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { MessageTemplateService } from './message-template.service';
import { LetterheadService } from '../brand/letterhead.service';

/**
 * Message templates - the staff API.
 *
 * `@PermModule('messaging')`, so reading the catalogue needs messaging.view and
 * writing wording needs messaging.edit. Sending a test carries its own grant:
 * a test goes to a real mailbox through the council's real mail account, so it
 * is a send, and whoever may write the words is not automatically whoever may
 * put the council's name on an email to somebody.
 */
@PermModule('messaging')
@Controller('api/messaging')
export class MessagingController {
  constructor(
    private readonly templates: MessageTemplateService,
    private readonly letterhead: LetterheadService,
  ) {}

  /* ---- the letterhead: what sits above and below EVERY email ----------------
   *
   * On this controller rather than beside the brand, because this is the screen
   * a council is on when it thinks about what its emails look like. It is the
   * same permission as the wording (`messaging.edit`) for the same reason: it
   * is what the council says to its residents. */
  @Get('letterhead')
  letterheadGet(@Council() council: string) { return this.letterhead.get(council); }

  @Post('letterhead')
  letterheadSave(@Council() council: string, @ActingUser() user: string | null, @Body() body: any) {
    return this.letterhead.save(council, user, body);
  }

  /** Every event a resident can be told about, with its fields and whether this
   *  council has written its own wording for it. */
  @Get('events')
  events(@Council() council: string) { return this.templates.catalogue(council); }

  @Get('templates/:id')
  get(@Council() council: string, @Param('id') id: string) { return this.templates.getTemplate(council, id); }

  @Post('templates')
  save(@Council() council: string, @ActingUser() user: string | null, @Body() body: any) {
    return this.templates.save(council, user, body);
  }

  @Delete('templates/:id')
  remove(@Council() council: string, @ActingUser() user: string | null, @Param('id') id: string) {
    return this.templates.remove(council, user, id).then(() => ({ ok: true }));
  }

  /** Render the wording against the event's sample values, using the code that
   *  will send it. A preview produced by a second renderer is a preview that
   *  will one day disagree with the email. */
  @Post('preview')
  preview(@Council() council: string, @Body() body: any) {
    return this.templates.preview(council, body);
  }

  @Post('test')
  @RequirePermission('messaging.send')
  test(@Council() council: string, @ActingUser() user: string | null, @Body() body: any) {
    return this.templates.testSend(council, user, body?.to, body || {});
  }
}

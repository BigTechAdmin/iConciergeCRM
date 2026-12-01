import { PasswordLinkService } from '../portal-password/password-link.service';
import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { RecordViewsService } from '../record-views/record-views.service';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission, PermModule, CurrentUser } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { CustomersService } from './customers.service';
import { PropertyLinksService } from './property-links.service';
import { ConcessionClaimsService } from './concession-claims.service';
import { DuplicateCustomersService } from './duplicate-customers.service';

@PermModule('customers')
@Controller('api/customers')
export class CustomersController {
  constructor(private readonly svc: CustomersService, private readonly links: PropertyLinksService, private readonly passwordLinks: PasswordLinkService, private readonly views: RecordViewsService, private readonly concessions: ConcessionClaimsService, private readonly dupes: DuplicateCustomersService) {}

  // two-segment paths first so they can't be mistaken for /:id
  @Get('dashboard')         dashboard(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.dashboard(c, { from, to }); }
  @Get('search/find')       search(@Council() c: string, @Query('q') q: string, @Query('excludeId') ex?: string) { return this.svc.search(c, q || '', ex); }
  @Get('check/duplicate')   dup(@Council() c: string, @Query('email') email?: string, @Query('mobile') mobile?: string, @Query('excludeId') ex?: string) {
    return this.svc.checkDuplicate(c, { email, mobile, excludeId: ex });
  }
  /* Possible duplicate customers: the report, merging the groups ticked, and
     saying a group is not one customer (Changes for Claude v4). Reading the
     report is customers.view; changing anything is customers.merge. */
  @Get('duplicates/report') duplicateReport(@Council() c: string, @Query('minScore') minScore?: string, @Query('limit') limit?: string) { return this.dupes.report(c, { minScore: Number(minScore) || 0, limit: Number(limit) || 300 }); }
  @RequirePermission('customers.merge') @Post('duplicates/merge') mergeDuplicates(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() user: any, @Body() b: any) { return this.dupes.mergeGroups(c, u || null, user?.permissions || [], b); }
  @RequirePermission('customers.merge') @Post('duplicates/not-duplicates') notDuplicates(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.dupes.markNotDuplicates(c, u || null, b); }
  @Get('match')             matchScore(@Council() c: string, @Query('keep') keep: string, @Query('delete') del: string) { return this.svc.matchScore(c, keep, del); }
  @Get('settings')          getSettings(@Council() c: string) { return this.svc.getSettings(c); }
  @RequirePermission('customers.edit') @Patch('settings')        setSettings(@Council() c: string, @Body() b: any) { return this.svc.updateSettings(c, b); }

  // Resident "Add a property" claims — staff verify and link (declared before /:id).
  @Get('property-claims')   propertyClaims(@Council() c: string, @Query('status') status?: string) { return this.svc.listPropertyClaims(c, { status }); }
  @RequirePermission('customers.edit') @Post('property-claims/:id/resolve') resolveClaim(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.resolvePropertyClaim(c, u || null, id, b); }

  // Properties residents linked THEMSELVES in the app, for an officer to check after
  // the fact (migration 0325). Named "resident-links" because `property-links/:rid`
  // below is the council's own customer-to-property record, a different thing.
  // A resident's pensioner concession claim (0453): the card they sent, for staff to check.
  @Get('concession-claims') concessionClaims(@Council() c: string, @Query('status') status?: string, @Query('customerId') customerId?: string) { return this.concessions.list(c, { status, customerId }); }
  @RequirePermission('customers.edit') @Post('concession-claims/:id/decide') decideConcession(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.concessions.decide(c, u || null, id, b); }
  @Get('resident-links')    residentLinks(@Council() c: string, @Query('queue') queue?: string) { return this.links.staffList(c, { queue }); }
  @Get('resident-links/settings') residentLinkSettings(@Council() c: string) { return this.links.settings(c); }
  @RequirePermission('customers.edit') @Patch('resident-links/settings') setResidentLinkSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.links.updateSettings(c, u || null, b); }
  @Get('resident-links/owners-of-record/:propertyId') ownersOfRecord(@Council() c: string, @Param('propertyId') pid: string) { return this.links.ownersOfRecord(c, pid); }
  @Get('resident-links/:id/events') residentLinkEvents(@Council() c: string, @Param('id') id: string) { return this.links.staffEvents(c, id); }
  @RequirePermission('customers.edit') @Post('resident-links/:id/act') residentLinkAct(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.links.staffAct(c, u || null, id, b); }

  @RequirePermission('customers.edit') @Post()                   create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.create(c, u || null, b); }
  @Get(':id')               async getOne(@Council() c: string, @Param('id') id: string, @Req() req: any) {
    const out = await this.svc.getOne(c, id);
    void this.views.record(c, req, 'customer', id);
    return out;
  }
  @RequirePermission('customers.edit') @Patch(':id')             update(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.update(c, u || null, id, b); }
  @RequirePermission('customers.delete') @Delete(':id')            remove(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.remove(c, u || null, id); }

  @Get(':id/properties')    props(@Council() c: string, @Param('id') id: string) { return this.svc.listProperties(c, id); }
  @Post(':id/properties')   addProp(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addProperty(c, u || null, id, b); }
  // Exactly two paths for a customer-to-property link, and each does what its verb
  // says. PATCH ends the link (or brings it back) and keeps the history; DELETE
  // removes the link record itself, for one keyed against the wrong customer. The
  // two further spellings of the soft unlink that used to sit here, DELETE
  // `properties/:rid` and PATCH `property-links/:rid/end`, are gone: neither had a
  // caller, and the DELETE one was a delete that did not delete.
  @Patch('property-links/:rid')  editLink(@Council() c: string, @ActingUser() u: string | null, @Param('rid') rid: string, @Body() b: any) { return this.svc.updateLink(c, u || null, rid, b); }
  @Delete('property-links/:rid') removeLink(@Council() c: string, @ActingUser() u: string | null, @Param('rid') rid: string) { return this.svc.deleteLink(c, u || null, rid); }

  /* customers.merge gets the officer through the door; the service asks for
     governance.confidential as well on the two cases where a merge would move an
     elected member's entitlement to closed session papers. The permission set is
     passed down rather than declared here because @RequirePermission REPLACES the
     tier this controller derives instead of adding to it, which is the same reason
     the governance module checks its confidential grants inside its services. */
  @RequirePermission('customers.merge') @Post(':id/merge')        merge(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() user: any, @Param('id') id: string, @Body() b: any) { return this.svc.merge(c, u || null, user?.permissions || [], id, b.sourceIds || []); }

  // financial position (rates + AR balances)
  @Get(':id/financial-position') financial(@Council() c: string, @Param('id') id: string) { return this.svc.financialPosition(c, id); }
  @Get(':id/payments') payments(@Council() c: string, @Param('id') id: string) { return this.svc.paymentHistory(c, id); }
  @Get(':id/rates') rates(@Council() c: string, @Param('id') id: string) { return this.svc.ratesForCustomer(c, id); }
  @Get(':id/applications') applications(@Council() c: string, @Param('id') id: string) { return this.svc.applicationsForCustomer(c, id); }

  // related contacts (agents, POA, company contacts)
  @Get(':id/contacts')      contacts(@Council() c: string, @Param('id') id: string) { return this.svc.listContacts(c, id); }
  @RequirePermission('customers.edit') @Post(':id/contacts')     saveContact(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveContact(c, u || null, id, b); }
  @RequirePermission('customers.edit') @Delete('contacts/:cid')  delContact(@Council() c: string, @ActingUser() u: string | null, @Param('cid') cid: string) { return this.svc.deleteContact(c, u || null, cid); }

  // ---- Customer action-menu operations --------------------------------------
  /* Setting the Councillor flag on somebody in the elected members register is
     half of the entitlement to a meeting's confidential pack, so the service asks
     for governance.confidential on top of this customers.edit. Clearing it does
     not. See the note above CustomersService.setFlags and migration 0271. */
  @RequirePermission('customers.edit') @Patch(':id/flags') setFlags(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() user: any, @Param('id') id: string, @Body() b: any) { return this.svc.setFlags(c, u || null, user?.permissions || [], id, b || {}); }
  @RequirePermission('customers.edit') @RateLimit({ limit: 30, scope: 'user' }) @Post(':id/sms') sendSms(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.sendSms(c, u || null, id, b?.body); }
  @RequirePermission('customers.edit') @RateLimit({ limit: 15, scope: 'user' }) @Post(':id/portal-password') genPassword(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.generatePortalPassword(c, u || null, id); }
  /* The emailed alternative: a one-time link the resident opens to choose their
     own password, so the password is never on the officer's screen or in an
     email. Refused in words, and the link voided, when the email cannot go. */
  @RequirePermission('customers.edit') @RateLimit({ limit: 15, scope: 'user' }) @Post(':id/portal-password-link') sendPasswordLink(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.passwordLinks.send(c, u || null, id); }
  /* THE COUNTER A RESIDENT WILL ACTUALLY REACH. A second factor that cannot be
     reset is a locked door, and a resident losing a phone is the ordinary case
     rather than the exception. Behind `customers.edit`, the same permission
     that already generates a portal password, because this is the same act:
     an officer with the customer's record open, who has checked who they are
     speaking to, putting them back in. */
  @RequirePermission('customers.edit') @RateLimit({ limit: 15, scope: 'user' }) @Post(':id/portal-mfa-reset')
  resetPortalMfa(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.resetPortalMfa(c, u || null, id);
  }
  @Get(':id/direct-debits') directDebits(@Council() c: string, @Param('id') id: string) { return this.svc.listDirectDebits(c, id); }
  @RequirePermission('customers.edit') @Post(':id/direct-debits') addDirectDebit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addDirectDebit(c, u || null, id, b || {}); }
  @RequirePermission('customers.edit') @Delete('direct-debits/:ddid') cancelDirectDebit(@Council() c: string, @ActingUser() u: string | null, @Param('ddid') ddid: string) { return this.svc.cancelDirectDebit(c, u || null, ddid); }
}

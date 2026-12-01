import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Perms } from '../common/perms.decorator';
import { PermModule, PermScope, RequirePermission } from '../auth/auth.decorators';
import { ApprovalsService } from './approvals.service';
import { ApprovalAuthorityService } from './approval-authority.service';
import { OrgService } from './org.service';

@PermModule('people')
@Controller('api/approvals')
/* The inbox is approvals.view and deciding is approvals.edit, which follow
   People until a role sets them apart (auth.decorators.ts). Who may decide a
   particular request is then the organisation chart's answer, in the service. */
@PermScope('approvals')
export class ApprovalsController {
  constructor(
    private readonly svc: ApprovalsService,
    private readonly authority: ApprovalAuthorityService,
    private readonly org: OrgService,
  ) {}

  @Get('inbox') inbox(@Council() c: string, @ActingUser() u: string | null,
      @Query('scope') scope?: string, @Query('kind') kind?: string, @Query('status') status?: string) {
    return this.svc.inbox(c, u || null, { scope, kind, status });
  }
  @Get('summary') summary(@Council() c: string, @ActingUser() u: string | null, @Query('scope') scope?: string) {
    return this.svc.summary(c, u || null, { scope });
  }

  // ---- the council's paths and settings ----
  @Get('kinds') kinds(@Council() c: string) { return this.svc.kinds(c); }
  @Post('kinds') @RequirePermission('approvals.configure')
  saveKind(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveKind(c, u || null, b); }
  @Get('settings') settings(@Council() c: string) { return this.authority.settings(c); }
  @Patch('settings') @RequirePermission('approvals.configure')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.authority.updateSettings(c, u || null, b); }

  // ---- planned delegations ----
  @Get('delegations') delegations(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Query('scope') scope?: string) {
    return this.svc.delegations(c, u || null, scope, p);
  }
  @Post('delegations') addDelegation(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Body() b: any) {
    return this.svc.createDelegation(c, u || null, b, p);
  }
  @Post('delegations/:id/revoke') revokeDelegation(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string) {
    return this.svc.revokeDelegation(c, u || null, id, p);
  }

  // ---- many at once ----
  @Post('bulk-approve') bulk(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Body() b: any) {
    return this.svc.bulkApprove(c, u || null, b?.ids, b?.note, p);
  }

  /* Reminders and escalation run on their own every few minutes. This runs
     them now, for an administrator who has just changed a path. */
  @Post('sweep') @RequirePermission('approvals.configure')
  sweep(@Council() c: string) { return this.svc.sweep(c); }

  @Post() create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.create(c, u || null, b);
  }
  @Get(':id/history') history(@Council() c: string, @Param('id') id: string) {
    return this.svc.history(c, id);
  }
  @Post(':id/approve') approve(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string, @Body() b: any = {}) {
    return this.svc.decide(c, u || null, id, 'approved', b?.note, p);
  }
  @Post(':id/decline') decline(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string, @Body() b: any = {}) {
    return this.svc.decide(c, u || null, id, 'declined', b?.note, p);
  }
  @Post(':id/return') giveBack(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string, @Body() b: any = {}) {
    return this.svc.decide(c, u || null, id, 'returned', b?.note, p);
  }
  @Post(':id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string, @Body() b: any = {}) {
    return this.svc.withdraw(c, u || null, id, b?.reason, p);
  }
  @Get('held/:kind/:recordId') held(@Council() c: string, @Param('kind') kind: string, @Param('recordId') recordId: string) {
    return this.svc.pendingChange(c, kind, recordId);
  }
  @Post(':id/resubmit') resubmit(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string, @Body() b: any = {}) {
    return this.svc.resubmit(c, u || null, id, b?.note, p);
  }

  // ---- documents on an approval ----
  @Get(':id/documents') docs(@Council() c: string, @Param('id') id: string) {
    return this.org.listDocuments(c, 'approval', id);
  }
  @Post(':id/documents') addDoc(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.org.addDocument(c, u || null, 'approval', id, b);
  }
}

import { Body, Controller, Delete, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { KbService } from './kb.service';
import { KbCommunityService } from './kb-community.service';
import { sendFileStream } from '../common/file-response';

/** Knowledge Base API. Gated `@PermModule('kb')`: reads need kb.view, writes kb.edit. */
@PermModule('kb')
@Controller('api/kb')
export class KbController {
  constructor(private readonly svc: KbService, private readonly community: KbCommunityService) {}

  /* Help and Information (CRM-04): which articles residents may read, the
     request types to suggest them on, and what residents said about them. */
  @Get('community-feedback') communityFeedback(@Council() c: string) { return this.community.feedbackReport(c); }
  @Get('articles/:id/community') communityFor(@Council() c: string, @Param('id') id: string) { return this.community.communityFor(c, id); }
  @Post('articles/:id/community') setCommunity(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.community.setCommunity(c, u || null, id, b); }

  @Get('dashboard') dashboard(@Council() c: string, @ActingUser() u: string | null) { return this.svc.dashboard(c, u || null); }

  @Get('categories') categories(@Council() c: string) { return this.svc.listCategories(c); }
  @Get('authors') authors(@Council() c: string) { return this.svc.listAuthors(c); }
  @Post('categories') saveCategory(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCategory(c, u || null, b); }
  @Delete('categories/:id') deleteCategory(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteCategory(c, u || null, id); }

  @Get('articles') articles(@Council() c: string, @ActingUser() u: string | null, @Query() q: any) { return this.svc.listArticles(c, u || null, q || {}); }
  /* How many articles the same filters really match. Unlike every other capped
     register here, this one is not a record of what happened: it exists so an officer
     with a resident on the phone can find the answer, and an article that cannot be
     found does not exist. Counted for the SAME user, because the favourites filter
     depends on who is asking. Separate endpoint, called once per screen open; see
     common/register-cap.ts.
     DECLARED BEFORE 'articles/:id', which would otherwise swallow "count" as an id -
     and worse than a 404 here, since getArticle increments the view counter. */
  @Get('articles/count') articlesCount(@Council() c: string, @ActingUser() u: string | null, @Query() q: any) { return this.svc.articlesCount(c, u || null, q || {}); }
  @Get('articles/:id') article(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.getArticle(c, u || null, id, { countView: true }); }
  /* Build 33 (item 12): approval. Approving is its own permission, separate from editing. */
  @Get('approval-settings') approvalSettings(@Council() c: string) { return this.svc.approvalSettings(c); }
  @RequirePermission('admin.config') @Post('approval-settings') saveApprovalSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveApprovalSettings(c, u || null, b || {}); }
  @Get('articles/:id/approvals') approvals(@Council() c: string, @Param('id') id: string) { return this.svc.approvals(c, id); }
  @Post('articles/:id/submit') submit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.submitForApproval(c, u || null, id); }
  @RequirePermission('kb.approve') @Post('articles/:id/approve') approve(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.approve(c, u || null, id, b || {}); }
  @RequirePermission('kb.approve') @Post('articles/:id/send-back') sendBack(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.sendBack(c, u || null, id, b || {}); }
  @Post('articles') saveArticle(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveArticle(c, u || null, b); }
  @Delete('articles/:id') deleteArticle(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteArticle(c, u || null, id); }
  @Post('articles/:id/favorite') favorite(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setFavorite(c, u || null, id, b?.on !== false); }

  @Post('generate') generate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.generateFromUrl(c, u || null, b || {}); }
  @Post('articles/:id/email') emailArticle(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.emailArticle(c, u || null, id, b || {}); }
  @Get('articles/:id/email-preview') emailPreview(@Council() c: string, @Param('id') id: string, @Query('audience') audience?: string) { return this.svc.previewEmail(c, id, audience || 'external'); }

  @Get('articles/:id/attachments') attachments(@Council() c: string, @Param('id') id: string) { return this.svc.listAttachments(c, id); }
  @Post('articles/:id/attachments') addAttachment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addAttachment(c, u || null, id, b); }
  @Post('attachments/:id/public') setPublic(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setAttachmentPublic(c, u || null, id, b?.isPublic === true); }
  @Delete('attachments/:id') deleteAttachment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteAttachment(c, u || null, id); }
  /**
   * Serve an attachment's bytes.
   *
   * `Content-Disposition` is decided by the TYPE, not by the uploader. Rendering
   * an attachment INLINE means the browser executes it in this API's origin, so
   * only the types that are safe to render — real images (never SVG, which is a
   * script container) and PDFs — are previewed; everything else is sent as a
   * download, which no browser executes. `nosniff` stops a file mislabelled as
   * text/plain being sniffed back into HTML, which is the other half of the same
   * bug. Upload-time filtering (KbService.allowed) already refuses HTML and SVG;
   * this is the second lock, because rows predating that filter are still in the
   * table and the type is attacker-supplied either way.
   *
   * The four headers are unchanged, byte for byte, INCLUDING the type-driven choice
   * between `inline` and `attachment`: that decision is a security control and the
   * filename is what the officer's saved file is called, so neither may drift
   * because the bytes now travel differently. All that has changed is that the file
   * is piped when it lives on the share or in the bucket, rather than read whole
   * into the heap first.
   */
  @Get('attachments/:id') async attachment(@Council() c: string, @Param('id') id: string, @Res() res: Response) {
    const a = await this.svc.openAttachment(c, id);
    const ct = String(a.contentType || '').toLowerCase();
    const previewable = (/^image\//.test(ct) && !/^image\/svg/.test(ct)) || ct.startsWith('application/pdf');
    const headers = {
      'Content-Type': a.contentType,
      'Content-Disposition': `${previewable ? 'inline' : 'attachment'}; filename="${encodeURIComponent(a.filename)}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=300',
    };
    const body = await a.body();
    if (body.kind === 'stream') {
      // The store's length, not the row's — see common/file-response.ts.
      await sendFileStream(res, headers, body.stream, `knowledge base attachment ${id}`, body.size);
      return;
    }
    res.set(headers);
    res.send(body.data);
  }
}

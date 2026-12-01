import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService, BlobDelivery } from '../storage/attachment-storage.service';
import { RecordMetadataService } from '../records/record-metadata.service';
import { randomUUID } from 'node:crypto';
import { EmailService } from '../email/email.service';
import { assertPublicUrl, fetchWithTimeout } from '../common/http-client';
import { sanitizeRichHtml } from '../common/html-sanitize';
import { BrandService } from '../brand/brand.service';
import { AiService } from '../ai/ai.service';
import { LetterheadService } from '../brand/letterhead.service';
import { MessageTemplateService } from '../messaging/message-template.service';
import { brandedEmail } from '../common/email-template';
import { RegisterCount } from '../common/register-cap';

/* The row ceiling the article register applies, named once so the list read and
   the count endpoint beside it cannot drift apart. */
const ARTICLES_CAP = 500;

/**
 * Knowledge Base — corporate knowledge articles with a split internal (staff)
 * body and external (customer-facing) body. Articles can be favourited, carry
 * attachments (internal or public), be generated from a URL (AI when configured,
 * otherwise a clean heuristic), and emailed to a customer as formatted HTML.
 */
@Injectable()
export class KbService {
  private static readonly ATT_MAX = 12 * 1024 * 1024;
  constructor(private readonly tenant: TenantService, private readonly email: EmailService,
              private readonly brand: BrandService, private readonly storage: AttachmentStorageService,
              private readonly records: RecordMetadataService, private readonly ai: AiService,
              private readonly letterhead: LetterheadService,
              private readonly templates: MessageTemplateService) {}

  private slug(s: string) { return String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80); }

  // ---- categories -----------------------------------------------------------
  listCategories(council: string) {
    return this.tenant.query(council,
      `SELECT c.id, c.name, c.description, c.sort_order AS "sortOrder", c.is_active AS "isActive",
              c.parent_id AS "parentId", p.name AS "parentName",
              (SELECT count(*)::int FROM property.kb_article a WHERE a.category_id=c.id) AS "articleCount"
         FROM property.kb_category c
         LEFT JOIN property.kb_category p ON p.id=c.parent_id
        ORDER BY COALESCE(p.sort_order, c.sort_order), COALESCE(p.name, c.name), (c.parent_id IS NOT NULL), c.sort_order, c.name`);
  }
  saveCategory(council: string, user: string | null, dto: any) {
    if (!dto.name) throw new BadRequestException('A category needs a name');
    if (dto.id && dto.parentId === dto.id) throw new BadRequestException('A category cannot be its own parent');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) { await c.query(`UPDATE property.kb_category SET name=$2, description=$3, sort_order=$4, is_active=$5, parent_id=$6, updated_at=now() WHERE id=$1`, [dto.id, dto.name, dto.description || null, Number(dto.sortOrder) || 100, dto.isActive !== false, dto.parentId || null]); return { id: dto.id }; }
      const r = await c.query(`INSERT INTO property.kb_category (name, description, sort_order, parent_id) VALUES ($1,$2,$3,$4) RETURNING id`, [dto.name, dto.description || null, Number(dto.sortOrder) || 100, dto.parentId || null]);
      return { id: r.rows[0].id };
    });
  }

  /** Staff who can be set as an article's author. */
  listAuthors(council: string) {
    return this.tenant.query(council,
      `SELECT id, display_name AS "name", email FROM platform.app_user WHERE is_active IS NOT false ORDER BY display_name`);
  }
  /**
   * DELETING A CATEGORY REFUSES RATHER THAN DETACHING WHAT IS IN IT.
   *
   * This was a bare `DELETE FROM property.kb_category WHERE id=$1`, and both
   * foreign keys that point at the row are ON DELETE SET NULL
   * (kb_article.category_id in migration 0123, kb_category.parent_id in 0153).
   * So deleting a parent category answered 200 and silently did two things: set
   * its articles' category_id to null, which drops them out of every category
   * view and off the Categories tab's counts while leaving them in the search
   * index; and set its child categories' parent_id to null, which promotes them
   * to top level beside the one they used to sit under. Nothing said so, nothing
   * could be undone, and the officer who pressed it saw a drawer close.
   *
   * "Destroyed is destroyed" is a principle of this product, and its other half
   * is that nothing is destroyed by accident. A category holding articles or
   * child categories is therefore REFUSED, in words that name what is in it and
   * say what to do instead, rather than quietly emptied. Where those articles
   * should go is a decision about where the council's knowledge belongs, and it
   * belongs to the person filing them, not to a side effect of a delete.
   */
  deleteCategory(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const counts = (await c.query(
        `SELECT (SELECT count(*)::int FROM property.kb_article a WHERE a.category_id=$1) AS articles,
                (SELECT count(*)::int FROM property.kb_category k WHERE k.parent_id=$1) AS children`, [id])).rows[0];
      const articles = Number(counts?.articles || 0);
      const children = Number(counts?.children || 0);
      if (articles || children) {
        const held = [
          articles ? `${articles} article${articles === 1 ? '' : 's'}` : '',
          children ? `${children} sub-categor${children === 1 ? 'y' : 'ies'}` : '',
        ].filter(Boolean).join(' and ');
        throw new BadRequestException(
          `This category still holds ${held}. Move ${articles && children ? 'them' : 'it'} to another category first, `
          + 'then delete this one. Deleting it now would leave them filed under nothing.');
      }
      await c.query(`DELETE FROM property.kb_category WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  // ---- articles -------------------------------------------------------------
  /**
   * One predicate for the article register and the count beside it.
   *
   * `$1` is always the signed-in user, because the favourite join is per-user and
   * `favoritesOnly` filters on it: the count therefore has to keep that join, or
   * "my favourites" would be counted as everybody's. This is the one register here
   * where the predicate is genuinely different for two officers looking at the same
   * screen, so the shared predicate is doing real work rather than tidying.
   */
  private articlesWhere(userId: string | null, q: { q?: string; categoryId?: string; status?: string; favoritesOnly?: string }) {
    const where: string[] = []; const params: any[] = [userId];
    if (q.categoryId) { params.push(q.categoryId); where.push(`a.category_id=$${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`a.status=$${params.length}`); }
    if (q.q) { params.push(`%${q.q}%`); const i = params.length; where.push(`(a.title ILIKE $${i} OR a.tags ILIKE $${i} OR a.summary ILIKE $${i} OR a.internal_body ILIKE $${i} OR a.external_body ILIKE $${i})`); }
    if (q.favoritesOnly === '1' || q.favoritesOnly === 'true') where.push(`fav.user_id IS NOT NULL`);
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  /**
   * How many knowledge-base articles the filters really match, against the 500 the
   * register shows.
   *
   * A knowledge base is the one register in this product where the CAP AND THE
   * PURPOSE ARE IN DIRECT OPPOSITION. Every other capped register is a record of
   * what happened; this one exists so that an officer with a resident on the phone
   * can find the answer. An article that cannot be found does not exist, and a
   * knowledge base that quietly stops at its five hundredth article trains staff to
   * stop looking things up in it, which is a harder failure to recover from than a
   * missing row: they go back to asking the person next to them.
   *
   * It is ordered favourites first, then `updated_at DESC`, so the articles that
   * fall off are the settled ones nobody has had to correct. Those are the good
   * articles. A well-maintained knowledge base hides its best content first.
   *
   * No aggregate to correct, so this is a bare count over the same predicate,
   * keeping the favourite join because `favoritesOnly` depends on it.
   */
  async articlesCount(council: string, userId: string | null, q: { q?: string; categoryId?: string; status?: string; favoritesOnly?: string } = {}): Promise<RegisterCount> {
    const { wsql, params } = this.articlesWhere(userId, q);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM property.kb_article a
         LEFT JOIN property.kb_favorite fav ON fav.article_id=a.id AND fav.user_id=$1
        ${wsql}`, params);
    return { total: Number(r?.n || 0), cap: ARTICLES_CAP };
  }

  listArticles(council: string, userId: string | null, q: { q?: string; categoryId?: string; status?: string; favoritesOnly?: string } = {}) {
    const { wsql, params } = this.articlesWhere(userId, q);
    return this.tenant.query(council,
      `SELECT a.id, a.article_number AS "articleNumber", a.title, a.summary, a.status, a.tags,
              a.is_ai_generated AS "isAiGenerated", a.source_url AS "sourceUrl", a.view_count AS "viewCount",
              a.updated_at AS "updatedAt", a.published_at AS "publishedAt",
              a.review_date AS "reviewDate", (a.review_date IS NOT NULL AND a.review_date <= current_date) AS "reviewDue",
              au.display_name AS "author", a.author_user_id AS "authorUserId",
              cat.name AS "category", a.category_id AS "categoryId", pcat.name AS "parentCategory",
              (fav.user_id IS NOT NULL) AS "isFavorite",
              (SELECT count(*)::int FROM property.kb_attachment at WHERE at.article_id=a.id) AS "attachmentCount"
         FROM property.kb_article a
         LEFT JOIN property.kb_category cat ON cat.id=a.category_id
         LEFT JOIN property.kb_category pcat ON pcat.id=cat.parent_id
         LEFT JOIN platform.app_user au ON au.id=a.author_user_id
         LEFT JOIN property.kb_favorite fav ON fav.article_id=a.id AND fav.user_id=$1
        ${wsql}
        ORDER BY (fav.user_id IS NOT NULL) DESC, a.updated_at DESC LIMIT ${ARTICLES_CAP}`, params);
  }

  async getArticle(council: string, userId: string | null, id: string, opts: { countView?: boolean } = {}) {
    const a = (await this.tenant.query<any>(council,
      `SELECT a.*, a.article_number AS "articleNumber", a.category_id AS "categoryId", a.internal_body AS "internalBody",
              a.external_body AS "externalBody", a.source_url AS "sourceUrl", a.is_ai_generated AS "isAiGenerated",
              a.view_count AS "viewCount", a.published_at AS "publishedAt", a.updated_at AS "updatedAt",
              a.review_date AS "reviewDate", (a.review_date IS NOT NULL AND a.review_date <= current_date) AS "reviewDue",
              a.author_user_id AS "authorUserId", au.display_name AS "author",
              cat.name AS "category", pcat.id AS "parentCategoryId", pcat.name AS "parentCategory",
              (SELECT count(*)::int FROM property.kb_favorite f WHERE f.article_id=a.id AND f.user_id=$2) AS "favMine",
              (SELECT count(*)::int FROM property.kb_favorite f WHERE f.article_id=a.id) AS "favTotal",
              u.display_name AS "createdByName", uu.display_name AS "updatedByName"
         FROM property.kb_article a
         LEFT JOIN property.kb_category cat ON cat.id=a.category_id
         LEFT JOIN property.kb_category pcat ON pcat.id=cat.parent_id
         LEFT JOIN platform.app_user au ON au.id=a.author_user_id
         LEFT JOIN platform.app_user u ON u.id=a.created_by
         LEFT JOIN platform.app_user uu ON uu.id=a.updated_by
        WHERE a.id=$1`, [id, userId]))[0];
    if (!a) throw new NotFoundException('Article not found');
    // Defence in depth, and the retroactive fix. saveArticle now stores clean
    // HTML, but this re-sanitises on the way out so that (a) a row written before
    // this fix, or edited directly in the database, or loaded by a demo/seed, is
    // still safe at the sink, and (b) the guarantee does not depend on every
    // future write path remembering to sanitise. This body feeds
    // dangerouslySetInnerHTML in the staff article view and is reloaded into the
    // editor, so it must be safe here regardless of how it got into the column.
    if (a.internalBody != null) a.internalBody = sanitizeRichHtml(a.internalBody);
    if (a.externalBody != null) a.externalBody = sanitizeRichHtml(a.externalBody);
    a.isFavorite = Number(a.favMine) > 0;
    a.approvals = await this.approvals(council, id);
    a.approvalRequired = (await this.approvalSettings(council)).approvalRequired;
    a.favorites = Number(a.favTotal);
    a.attachments = await this.listAttachments(council, id);
    if (opts.countView) await this.tenant.query(council, `UPDATE property.kb_article SET view_count=view_count+1 WHERE id=$1`, [id]).catch(() => {});
    return a;
  }

  // ---- Build 33 (item 12): approval ------------------------------------------------
  async approvalSettings(council: string) {
    const r = (await this.tenant.query<any>(council, `SELECT approval_required AS "approvalRequired", author_may_approve AS "authorMayApprove" FROM property.kb_settings WHERE id=1`))[0];
    return r || { approvalRequired: false, authorMayApprove: false };
  }
  async saveApprovalSettings(council: string, user: string | null, dto: any) {
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.kb_settings (id, approval_required, author_may_approve, updated_by) VALUES (1,$1,$2,$3)
       ON CONFLICT (id) DO UPDATE SET approval_required=EXCLUDED.approval_required, author_may_approve=EXCLUDED.author_may_approve, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [dto?.approvalRequired === true, dto?.authorMayApprove === true, user]));
    return this.approvalSettings(council);
  }
  private async logApproval(c: any, id: string, user: string | null, action: string, comment: string | null) {
    const me = user ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0]?.display_name : null;
    await c.query(`INSERT INTO property.kb_article_approval (article_id, action, comment, acted_by, acted_name) VALUES ($1,$2,$3,$4,$5)`, [id, action, comment, user, me || null]);
  }
  async approvals(council: string, id: string) {
    return this.tenant.query<any>(council,
      `SELECT id, action, comment, acted_name AS "actedBy", acted_at AS "actedAt" FROM property.kb_article_approval WHERE article_id=$1 ORDER BY acted_at, id`, [id]);
  }
  async submitForApproval(council: string, user: string | null, id: string) {
    await this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT status FROM property.kb_article WHERE id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Article not found');
      if (!['draft'].includes(a.status)) throw new BadRequestException(a.status === 'submitted' ? 'This article is already waiting for approval.' : 'Only a draft can be submitted for approval.');
      await c.query(`UPDATE property.kb_article SET status='submitted', submitted_at=now(), submitted_by=$2, updated_by=$2, updated_at=now() WHERE id=$1`, [id, user]);
      await this.logApproval(c, id, user, 'submitted', null);
    });
    return { ok: true, status: 'submitted' };
  }
  async approve(council: string, user: string | null, id: string, dto: any) {
    const settings = await this.approvalSettings(council);
    await this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT status, author_user_id, created_by, submitted_by FROM property.kb_article WHERE id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Article not found');
      if (a.status !== 'submitted') throw new BadRequestException('Only an article submitted for approval can be approved.');
      const mine = user && [a.author_user_id, a.created_by, a.submitted_by].includes(user);
      if (mine && !settings.authorMayApprove) throw new ForbiddenException('You wrote or submitted this article, so someone else must approve it.');
      const publish = dto?.publish === true;
      await c.query(`UPDATE property.kb_article SET status=$3, approved_at=now(), approved_by=$2, updated_by=$2, updated_at=now(),
                       published_at=CASE WHEN $3='published' THEN COALESCE(published_at, now()) ELSE published_at END WHERE id=$1`, [id, user, publish ? 'published' : 'approved']);
      await this.logApproval(c, id, user, 'approved', String(dto?.comment || '').trim().slice(0, 1000) || null);
      if (publish) await this.logApproval(c, id, user, 'published', null);
    });
    return { ok: true, status: dto?.publish === true ? 'published' : 'approved' };
  }
  async sendBack(council: string, user: string | null, id: string, dto: any) {
    const comment = String(dto?.comment || '').trim();
    if (!comment) throw new BadRequestException('Say what needs to change. The author sees your comment on the article.');
    await this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT status FROM property.kb_article WHERE id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Article not found');
      if (a.status !== 'submitted') throw new BadRequestException('Only an article submitted for approval can be sent back.');
      await c.query(`UPDATE property.kb_article SET status='draft', updated_by=$2, updated_at=now() WHERE id=$1`, [id, user]);
      await this.logApproval(c, id, user, 'sent_back', comment.slice(0, 1000));
    });
    return { ok: true, status: 'draft' };
  }

  async saveArticle(council: string, user: string | null, dto: any) {
    if (!dto.title) throw new BadRequestException('An article needs a title');
    /* Build 33 (item 12): with approval on, an article is published only once
       approved; changing an approved or submitted article sends it back to
       draft; and the approval states are reached only through their actions. */
    const approval = (await this.approvalSettings(council)).approvalRequired;
    if (['submitted', 'approved'].includes(dto.status)) {
      const now = dto.id ? (await this.tenant.query<any>(council, `SELECT status FROM property.kb_article WHERE id=$1`, [dto.id]))[0]?.status : null;
      if (now !== dto.status) throw new BadRequestException('Use Submit for approval or Approve, rather than setting the status by hand.');
    }
    let lapsed = false, publishedNow = false;
    if (approval) {
      const cur = dto.id ? (await this.tenant.query<any>(council, `SELECT status, title, summary, internal_body, external_body FROM property.kb_article WHERE id=$1`, [dto.id]))[0] : null;
      const curStatus = cur?.status || null;
      const changed = !!cur && (cur.title !== dto.title || (cur.summary || null) !== (dto.summary || null)
        || (dto.internalBody != null && sanitizeRichHtml(dto.internalBody) !== (cur.internal_body ?? null))
        || (dto.externalBody != null && sanitizeRichHtml(dto.externalBody) !== (cur.external_body ?? null)));
      if (dto.status === 'published' && curStatus !== 'published' && (curStatus !== 'approved' || changed))
        throw new BadRequestException(curStatus === 'approved' ? 'The article changed after it was approved, so it needs approval again before it is published.' : 'This article needs approval before it can be published. Submit it for approval first.');
      if (changed && ['approved', 'submitted'].includes(curStatus) && dto.status !== 'archived') { dto.status = 'draft'; lapsed = true; }
      else if (!dto.status && curStatus) dto.status = curStatus;
      publishedNow = dto.status === 'published' && curStatus === 'approved';
    }
    const publishing = dto.status === 'published';
    // Sanitise BOTH bodies at the point of storage, so the canonical copy in the
    // database is already safe and nothing downstream — the article view
    // (dangerouslySetInnerHTML), the email preview (iframe srcdoc, which EXECUTES
    // script), or an emailed copy — can be handed markup a browser would run. The
    // editor is a contentEditable box that round-trips whatever HTML it is given
    // and the "generate from URL" path pulls in remote markup, so the untrusted
    // input arrives here regardless of who is typing. Absent stays null (not '')
    // so an article with only an internal body is unchanged.
    const internalBody = dto.internalBody != null ? sanitizeRichHtml(dto.internalBody) : null;
    const externalBody = dto.externalBody != null ? sanitizeRichHtml(dto.externalBody) : null;
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(
          `UPDATE property.kb_article SET title=$2, slug=$3, category_id=$4, summary=$5, internal_body=$6, external_body=$7,
             tags=$8, status=$9, source_url=$10, author_user_id=COALESCE($12, author_user_id), review_date=$13, updated_by=$11, updated_at=now(),
             published_at=CASE WHEN $9='published' AND published_at IS NULL THEN now() WHEN $9<>'published' THEN NULL ELSE published_at END
           WHERE id=$1`,
          [dto.id, dto.title, this.slug(dto.slug || dto.title), dto.categoryId || null, dto.summary || null, internalBody, externalBody,
           dto.tags || null, dto.status || 'draft', dto.sourceUrl || null, user, dto.authorUserId || null, dto.reviewDate || null]);
        if (lapsed) await this.logApproval(c, dto.id, user, 'withdrawn', 'Changed after it was submitted or approved, so it is a draft again.');
        if (publishedNow) await this.logApproval(c, dto.id, user, 'published', null);
        if (approval && dto.status === 'archived') await this.logApproval(c, dto.id, user, 'archived', null);
        return { id: dto.id, status: dto.status || 'draft' };
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('KB_ARTICLE_NUMBER') AS n`)).rows[0].n;
      const r = await c.query(
        `INSERT INTO property.kb_article (article_number, title, slug, category_id, summary, internal_body, external_body, tags, status, source_url, is_ai_generated, author_user_id, review_date, created_by, updated_by, published_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$13,$14,$12,$12, CASE WHEN $9='published' THEN now() ELSE NULL END) RETURNING id`,
        [num, dto.title, this.slug(dto.slug || dto.title), dto.categoryId || null, dto.summary || null, internalBody, externalBody,
         dto.tags || null, dto.status || 'draft', dto.sourceUrl || null, !!dto.isAiGenerated, user, dto.authorUserId || user, dto.reviewDate || null]);
      return { id: r.rows[0].id, articleNumber: num };
    });
  }

  deleteArticle(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => { await c.query(`DELETE FROM property.kb_article WHERE id=$1`, [id]); return { ok: true }; });
  }

  async setFavorite(council: string, user: string | null, id: string, on: boolean) {
    if (!user) throw new BadRequestException('Sign in to favourite articles');
    await this.tenant.withUser(council, user, async (c) => {
      if (on) await c.query(`INSERT INTO property.kb_favorite (article_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, user]);
      else await c.query(`DELETE FROM property.kb_favorite WHERE article_id=$1 AND user_id=$2`, [id, user]);
    });
    return { id, isFavorite: on };
  }

  // ---- attachments ----------------------------------------------------------
  /**
   * Which attachment types may be stored.
   *
   * `text/html` and `image/svg+xml` are refused, and that is the whole point: the
   * attachment route serves these bytes back from OUR OWN ORIGIN, so an HTML file
   * or an SVG (which is a script container, not a picture) uploaded here would
   * execute in a staff member's session — a stored XSS that has nothing to do with
   * the article BODY and which sanitising the body therefore does not fix. The
   * resident-facing upload paths have refused SVG on these grounds since the
   * previous security pass; this path had not caught up, and additionally allowed
   * text/html outright. A council that genuinely needs to attach a web page can
   * attach a PDF of it.
   */
  private allowed(ct: string) {
    const t = String(ct || '').toLowerCase();
    if (/^image\/svg/.test(t) || /^text\/html/.test(t) || /^application\/xhtml/.test(t)) return false;
    return /^image\//.test(t) || /^(application\/pdf|text\/plain|application\/msword|application\/vnd\.openxmlformats|application\/octet-stream)/.test(t);
  }
  listAttachments(council: string, articleId: string) {
    return this.tenant.query(council,
      `SELECT id, filename, content_type AS "contentType", byte_size AS "byteSize", is_public AS "isPublic",
              ('/api/kb/attachments/' || id) AS "url", (content_type LIKE 'image/%') AS "isImage", created_at AS "createdAt"
         FROM property.kb_attachment WHERE article_id=$1 ORDER BY created_at`, [articleId]);
  }
  async addAttachment(council: string, user: string | null, articleId: string, dto: any) {
    const exists = (await this.tenant.query<any>(council, `SELECT id FROM property.kb_article WHERE id=$1`, [articleId]))[0];
    if (!exists) throw new NotFoundException('Article not found');
    const raw = String(dto.dataBase64 || dto.data || '').replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(raw, 'base64');
    if (!buf.length) throw new BadRequestException('The file is empty');
    if (buf.length > KbService.ATT_MAX) throw new BadRequestException('The file is too large (max 12 MB)');
    const ct = dto.contentType || 'application/octet-stream';
    if (!this.allowed(ct)) throw new BadRequestException('That file type is not allowed');
    // Knowledge-base files are staff-authored procedure documents rather than
    // resident records, so they are the least sensitive pile here — but they are
    // still council documents in the same backup and the same file share. They
    // went through sealBlob directly and therefore ALWAYS landed in the database,
    // whatever ATTACHMENT_STORAGE said. That is worse than not offering the
    // setting: an administrator who configures a file share reasonably believes
    // it applies to the files the council uploads, and four of the seven tables
    // quietly did not. The id is minted here so the ciphertext is bound to the
    // row (storage/blob-crypto.ts) and so the storage key can be built from it.
    const attId = randomUUID();
    const placed = await this.storage.put(
      { council, table: 'property.kb_attachment', column: 'data', rowKey: attId }, 'kb', buf, ct);
    const id = await this.tenant.withUser(council, user, async (c) => {
      const name = (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user]).catch(() => ({ rows: [] as any[] }))).rows[0]?.display_name || null;
      const r = await c.query(
        `INSERT INTO property.kb_attachment (id, article_id, filename, content_type, byte_size, data, storage, storage_key, storage_sealed, is_public, uploaded_by, uploaded_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [attId, articleId, dto.filename || 'file', ct, buf.length,
         placed.inline, placed.storage, placed.key, placed.sealedKeyId,
         dto.isPublic === true, user, name]);
      // Describe it as a RECORD. Knowledge-base files are the council's own
      // procedure documents rather than resident records — the least sensitive
      // pile here — but they are still council records in the same backup and
      // under the same disposal authority, and a council that later moves to an
      // EDRMS moves these too. The marking follows `is_public`, which is what
      // decides whether a resident is shown the file at all.
      await this.records.capture(council, {
        blobTable: 'property.kb_attachment', blobColumn: 'data', rowId: attId,
        registeredBy: user, metadataSource: 'captured', client: c,
      });
      return r.rows[0].id;
    });
    return { id };
  }
  async setAttachmentPublic(council: string, user: string | null, id: string, isPublic: boolean) {
    await this.tenant.withUser(council, user, async (c) => { await c.query(`UPDATE property.kb_attachment SET is_public=$2 WHERE id=$1`, [id, isPublic]); });
    return { id, isPublic };
  }
  deleteAttachment(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      // Read where the bytes live BEFORE deleting the row that points at them,
      // or the stored object is orphaned with nothing left referencing it.
      const a = (await c.query(`SELECT storage, storage_key FROM property.kb_attachment WHERE id=$1`, [id])).rows[0];
      await c.query(`DELETE FROM property.kb_attachment WHERE id=$1`, [id]);
      if (a) await this.storage.remove(a.storage, a.storage_key);
      return { ok: true };
    });
  }
  /**
   * Open an article attachment FOR DOWNLOAD.
   *
   * The row comes back WITHOUT its `data` column and the bytes arrive from
   * `body()`, so nothing is loaded until the controller asks. A knowledge base
   * attachment is the least sensitive of these files, but it is often the largest:
   * a procedure with its scanned appendices, or a worked example a whole
   * organisation opens on the morning a process changes, which is the concurrency
   * that made buffering expensive.
   *
   * `body()` streams what is on the share or in the bucket and returns a bounded
   * buffer for a `bytea` or an encrypted envelope — see
   * `AttachmentStorageService.openStored`.
   */
  async openAttachment(council: string, id: string): Promise<{
    filename: string; contentType: string; byteSize: number; body: () => Promise<BlobDelivery>;
  }> {
    const a = (await this.tenant.query<any>(council,
      `SELECT filename, content_type AS "contentType", byte_size AS "byteSize", storage, storage_key AS "storageKey"
         FROM property.kb_attachment WHERE id=$1`, [id]))[0];
    if (!a) throw new NotFoundException('Attachment not found');
    // Follow the ROW, not the configuration — for where the bytes are and for
    // whether they are encrypted. A file stored before either setting changed
    // still resolves.
    const ref = { council, table: 'property.kb_attachment', column: 'data', rowKey: id };
    return {
      filename: a.filename, contentType: a.contentType, byteSize: Number(a.byteSize || 0),
      body: () => this.storage.openStored(ref, a.storage, a.storageKey, Number(a.byteSize || 0),
        async () => (await this.tenant.query<any>(council,
          `SELECT data FROM property.kb_attachment WHERE id=$1`, [id]))[0]?.data ?? null),
    };
  }

  // ---- AI / URL generation --------------------------------------------------
  /**
   * Fetch a URL and pull readable text (title, headings, paragraphs).
   *
   * The URL comes from a staff member typing it into "generate an article from
   * this page", and the server fetches it. On a laptop that is harmless; on a
   * server sitting inside a council's network it means anything the API can reach
   * can be pulled into an article — an internal admin console, the database host,
   * or the cloud metadata endpoint at 169.254.169.254, which hands out the
   * instance's credentials to anyone who asks. `assertPublicUrl` resolves the
   * hostname first and refuses every address that is not public, so the fetch can
   * only leave the network. `fetchWithTimeout` keeps the 12s ceiling this always
   * had, without a hand-rolled AbortController.
   */
  private async scrape(url: string): Promise<{ title: string; text: string; blocks: string[] }> {
    const safe = await assertPublicUrl(url);
    const res = await fetchWithTimeout(safe.toString(), { headers: { 'User-Agent': 'LGERP-KnowledgeBase/1.0' }, timeoutMs: 12000 });
    if (!res.ok) throw new BadRequestException(`The page returned ${res.status}.`);
    let html = await res.text();
    html = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
    const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = this.stripTags(titleM ? titleM[1] : '').trim();
    // Pull heading + paragraph blocks in order.
    const blocks: string[] = [];
    const re = /<(h1|h2|h3|p|li)[^>]*>([\s\S]*?)<\/\1>/gi; let m: RegExpExecArray | null;
    while ((m = re.exec(html)) && blocks.length < 120) { const t = this.stripTags(m[2]).replace(/\s+/g, ' ').trim(); if (t.length > 2) blocks.push((m[1].toLowerCase() === 'li' ? '• ' : '') + t); }
    const text = blocks.join('\n');
    return { title, text: text.slice(0, 8000), blocks };
  }
  private stripTags(s: string) { return String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&rsquo;|&lsquo;/g, "'").replace(/&quot;/g, '"'); }
  private esc(s: string) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  /** Build clean HTML bodies from scraped blocks (heuristic fallback). */
  private heuristicBodies(title: string, blocks: string[], url: string) {
    const paras = blocks.filter((b) => !b.startsWith('•'));
    const bullets = blocks.filter((b) => b.startsWith('•')).slice(0, 12);
    const summary = paras[0] ? paras[0].slice(0, 280) : (title || 'Summary');
    const bodyParas = paras.slice(0, 8).map((p) => `<p>${this.esc(p)}</p>`).join('');
    const bulletHtml = bullets.length ? `<ul>${bullets.map((b) => `<li>${this.esc(b.replace(/^•\s*/, ''))}</li>`).join('')}</ul>` : '';
    const internal = `<h2>${this.esc(title)}</h2>${bodyParas}${bulletHtml}<p style="color:#888;font-size:12px">Drafted from <a href="${this.esc(url)}">${this.esc(url)}</a>. Review before publishing.</p>`;
    const external = `<h2>${this.esc(title)}</h2><p>${this.esc(summary)}</p>${bulletHtml}`;
    return { summary, internal, external };
  }

  /**
   * Ask the council's configured model to write the bodies. Returns null on any
   * problem so the caller falls back to the heuristic.
   *
   * ======================= IT USED TO SPEAK ONE PROTOCOL ======================
   *
   * This method read `sr_ai_config` itself and POSTed an OpenAI-compatible
   * chat-completions body to whatever endpoint it found there. The configured
   * DEFAULT for this product is Anthropic. So on a council running the
   * recommended configuration, "generate an article from this page" called
   * Anthropic with an OpenAI request, got a 4xx, returned null, and fell back to
   * the heuristic - every time, for ever, with nothing in a log, because falling
   * back is a legitimate outcome and looks exactly like one. The staff member
   * saw a rougher article and assumed that was what the AI produced.
   *
   * It also ran with no circuit breaker: during a provider outage each attempt
   * cost twenty seconds here while the resident intake path beside it was
   * failing instantly and correctly.
   *
   * Both are gone because both calls are now the same call. See ai/ai.service.ts.
   */
  private async llmBodies(council: string, title: string, text: string, url: string): Promise<any | null> {
    const sys = 'You write concise knowledge-base articles for an Australian local council. From the supplied page text produce compact JSON only: {"summary":"1-2 sentences","internalHtml":"HTML for staff - thorough, with process notes","externalHtml":"HTML a resident can read - plain English, shorter, no internal-only detail"}. Use simple tags (h2,h3,p,ul,li,b). No <html> or <body> wrappers. Use Australian English spelling.';
    const usr = `Title: ${title || '(none)'}\nSource: ${url}\n\nPage text:\n${text}`;
    const json: any = await this.ai.completeJson(council, sys, usr, { maxTokens: 2048 });
    if (!json?.internalHtml && !json?.externalHtml) return null;
    return { summary: json.summary || '', internal: json.internalHtml || json.externalHtml, external: json.externalHtml || json.internalHtml };
  }

  /** Generate a DRAFT article from a URL. Uses the AI endpoint when configured,
   *  otherwise a clean heuristic. Returns a draft the staff member can edit/save. */
  async generateFromUrl(council: string, _user: string | null, dto: { url?: string; title?: string }) {
    if (!dto.url || !/^https?:\/\//i.test(dto.url)) throw new BadRequestException('Enter a valid http(s) URL to generate from.');
    let scraped;
    try { scraped = await this.scrape(dto.url); }
    catch (e: any) { throw new BadRequestException(e?.message || 'Could not read that page.'); }
    const title = dto.title || scraped.title || 'Generated article';
    if (!scraped.blocks.length) throw new BadRequestException('No readable content was found on that page.');
    const llm = await this.llmBodies(council, title, scraped.text, dto.url);
    const built = llm || this.heuristicBodies(title, scraped.blocks, dto.url);
    const engine = llm ? 'ai' : 'heuristic';
    // The heuristic path already escapes, but the LLM path returns whatever the
    // model emitted (`internalHtml`/`externalHtml`) — and the model was fed the
    // text of an arbitrary page, so a prompt-injected page could steer it into
    // emitting an <img onerror> or a javascript: link. This draft is dropped
    // straight into the editor's rich-text field, so sanitise it here too rather
    // than trusting the model's output.
    return {
      title, summary: built.summary,
      internalBody: sanitizeRichHtml(built.internal), externalBody: sanitizeRichHtml(built.external),
      sourceUrl: dto.url, isAiGenerated: true, status: 'draft', engine,
    };
  }

  // ---- email an article to a customer --------------------------------------
  /**
   * A knowledge article, emailed to a resident.
   *
   * It was the worst of the five templates: the header band was #4b2367 — the
   * product's ABANDONED legacy purple, a colour neither app has used since the
   * teal — and the footer was #999 on white, which measures 2.85:1. So a
   * council's own help article went out looking as though it came from a
   * different product, in text a reader with any visual impairment could not
   * follow. Now the same template every other sender uses, in the council's own
   * colour, with the audited muted grey.
   */
  private async brandedHtml(council: string, title: string, bodyHtml: string, summary?: string) {
    /* Through the letterhead, so this carries the council's crest and contact
       block like every other email it sends. Note the footer sentence: it used
       to say "do not reply" and give the resident nothing to use instead, on an
       email they were sent BECAUSE they rang up with a question. The contact
       block under it now says how to reach a person. */
    return this.letterhead.render(council, {
      title,
      bodyHtml: (summary ? `<p style="color:#5f6672">${this.esc(summary)}</p>` : '') + (bodyHtml || ''),
      footer: "Sent from your council's customer service centre. This message is not monitored for replies.",
    });
  }
  /**
   * Email an article to somebody, usually while a staff member is on the phone
   * to them.
   *
   * This is the one customer-facing email in the product that is NOT a
   * notification, and it stays that way deliberately. A notification is
   * something the council decided to tell a resident, so it goes through their
   * consent and their channel choices. This is a resident asking, on a call,
   * for the page to be sent to them - honouring a "no service updates by email"
   * preference by refusing to send the thing they just asked for would be
   * absurd, and the address is often not even a customer record.
   *
   * It does take the council's own WORDING where one exists, because the
   * covering note around a help article is exactly the kind of thing a council
   * wants to write for itself. The article body is appended to it; it cannot be
   * a merge field, because merge fields are escaped and an article is HTML.
   */
  async emailArticle(council: string, user: string | null, id: string, dto: { to?: string; audience?: string; customerId?: string }) {
    if (!dto.to || !dto.to.includes('@')) throw new BadRequestException('Enter a valid recipient email address.');
    const a = (await this.tenant.query<any>(council, `SELECT title, summary, internal_body AS "internalBody", external_body AS "externalBody" FROM property.kb_article WHERE id=$1`, [id]))[0];
    if (!a) throw new NotFoundException('Article not found');
    const useExternal = dto.audience !== 'internal';
    const body = useExternal ? (a.externalBody || a.internalBody) : (a.internalBody || a.externalBody);
    if (!body) throw new BadRequestException(`This article has no ${useExternal ? 'external' : 'internal'} content to send.`);
    // Sanitise before the body is wrapped and sent — an email leaves our control
    // entirely, so a script/tracking payload smuggled into a body must never ride
    // out in it, and legacy rows are cleaned here the same way the read path does.
    const clean = sanitizeRichHtml(body);
    const officer = user
      ? (await this.tenant.query<any>(council, `SELECT display_name AS "name" FROM platform.app_user WHERE id=$1`, [user]))[0]?.name
      : null;
    const customer = dto.customerId
      ? (await this.tenant.query<any>(council, `SELECT full_name AS "name" FROM property.customer WHERE id=$1`, [dto.customerId]))[0]?.name
      : null;
    const tpl = await this.templates.render(council, 'kb.article_sent',
      { articleTitle: a.title, officerName: officer || '', customerName: customer || '' },
      { appendHtml: clean, appendText: this.stripTags(clean).replace(/\s+/g, ' ').trim() }).catch(() => null);
    const html = tpl ? tpl.html : await this.brandedHtml(council, a.title, clean, a.summary);
    const res = await this.email.send(council,
      { to: dto.to, subject: tpl ? tpl.subject : a.title, html, ...(tpl ? { text: tpl.text } : {}) },
      { userId: user, commsKind: 'email', commsBody: `KB article: ${a.title}` });
    return res;
  }

  /** The email HTML preview (what the customer will receive) — external by default. */
  async previewEmail(council: string, id: string, audience = 'external') {
    const a = (await this.tenant.query<any>(council, `SELECT title, summary, internal_body AS "internalBody", external_body AS "externalBody" FROM property.kb_article WHERE id=$1`, [id]))[0];
    if (!a) throw new NotFoundException('Article not found');
    const body = audience === 'internal' ? (a.internalBody || a.externalBody) : (a.externalBody || a.internalBody);
    // This preview is rendered into an <iframe srcdoc> in the staff app, which
    // EXECUTES script in our origin — the most dangerous of the KB sinks — so the
    // body is sanitised here before it is wrapped, not merely trusted from store.
    return { html: await this.brandedHtml(council, a.title, sanitizeRichHtml(body || ''), a.summary) };
  }

  async dashboard(council: string, userId: string | null) {
    const s = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE status='published')::int AS published,
              count(*) FILTER (WHERE status='draft')::int AS draft,
              count(*) FILTER (WHERE is_ai_generated)::int AS ai,
              COALESCE(sum(view_count),0)::int AS views
         FROM property.kb_article`))[0];
    const mine = Number((await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.kb_favorite WHERE user_id=$1`, [userId]))[0]?.n || 0);
    return { total: Number(s.total), published: Number(s.published), draft: Number(s.draft), ai: Number(s.ai), views: Number(s.views), myFavorites: mine };
  }
}

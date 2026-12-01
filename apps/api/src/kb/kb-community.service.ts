import { CONCEPTS } from '../search/search.service';
/* =============================================================================
 * kb-community.service.ts: Help and Information for residents (CRM-04).
 *
 * THE ONE RULE: a resident, signed in or not, reaches an article only when it
 * is PUBLISHED, marked for the community, and has an external body; they get
 * the external body and the public attachments, never the internal body or an
 * internal attachment. Every read below goes through VISIBLE, so a direct link
 * to an internal article, or to an internal attachment on a visible one, is a
 * 404 exactly like a link to nothing.
 *
 * NOT CACHED. "A published article appears in the app within one minute"
 * holds because every read is a fresh, indexed query; there is no cache to go
 * stale.
 * ===========================================================================*/
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { KbService } from './kb.service';
import { sanitizeRichHtml } from '../common/html-sanitize';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VISIBLE = `a.status = 'published' AND a.community_visible AND COALESCE(btrim(a.external_body), '') <> ''`;

@Injectable()
export class KbCommunityService {
  constructor(private readonly tenant: TenantService, private readonly kb: KbService) {}

  categories(council: string) {
    return this.tenant.query(council,
      `SELECT c.id, c.name, c.description, count(a.id)::int AS articles
         FROM property.kb_category c JOIN property.kb_article a ON a.category_id = c.id AND ${VISIBLE}
        WHERE c.is_active GROUP BY c.id ORDER BY c.sort_order, c.name`);
  }

  async articles(council: string, q: { q?: string; categoryId?: string } = {}) {
    const text = String(q?.q || '').trim().slice(0, 200);
    const words = text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2).slice(0, 8);
    const args: any[] = [UUID.test(String(q?.categoryId || '')) ? q.categoryId : null, words.map((w) => `%${w}%`)];
    return this.tenant.query(council,
      `SELECT a.id, a.slug, a.title, a.summary, c.name AS "categoryName", a.published_at AS "publishedAt"
         FROM property.kb_article a LEFT JOIN property.kb_category c ON c.id = a.category_id
        WHERE ${VISIBLE} AND ($1::uuid IS NULL OR a.category_id = $1)
          AND (cardinality($2::text[]) = 0 OR (SELECT count(*) FROM unnest($2::text[]) w
                WHERE a.title ILIKE w OR a.summary ILIKE w OR a.external_body ILIKE w OR a.tags::text ILIKE w) > 0)
        ORDER BY (SELECT count(*) FROM unnest($2::text[]) w WHERE a.title ILIKE w) DESC, a.title
        LIMIT 100`, args);
  }

  async article(council: string, idOrSlug: string) {
    const key = String(idOrSlug || '').trim();
    const byId = UUID.test(key);
    const a = (await this.tenant.query<any>(council,
      `SELECT a.id, a.slug, a.title, a.summary, a.external_body AS body, c.name AS "categoryName", a.published_at AS "publishedAt", a.updated_at AS "updatedAt"
         FROM property.kb_article a LEFT JOIN property.kb_category c ON c.id = a.category_id
        WHERE ${VISIBLE} AND ${byId ? 'a.id = $1::uuid' : 'a.slug = $1'}`, [key]))[0];
    if (!a) throw new NotFoundException('That article is not available.');
    const attachments = await this.tenant.query(council,
      `SELECT id, filename, content_type AS "contentType", byte_size AS "byteSize" FROM property.kb_attachment
        WHERE article_id=$1 AND is_public ORDER BY created_at`, [a.id]);
    await this.tenant.query(council, `UPDATE property.kb_article SET view_count = COALESCE(view_count,0) + 1 WHERE id=$1`, [a.id]).catch(() => undefined);
    return { ...a, body: sanitizeRichHtml(a.body), attachments };
  }

  /** A public attachment on a visible article, and nothing else. */
  async attachment(council: string, articleId: string, attachmentId: string) {
    if (!UUID.test(String(articleId)) || !UUID.test(String(attachmentId))) throw new NotFoundException('Not found');
    const ok = (await this.tenant.query<any>(council,
      `SELECT 1 FROM property.kb_attachment t JOIN property.kb_article a ON a.id = t.article_id
        WHERE t.id=$1 AND t.article_id=$2 AND t.is_public AND ${VISIBLE}`, [attachmentId, articleId]))[0];
    if (!ok) throw new NotFoundException('Not found');
    return this.kb.openAttachment(council, attachmentId);
  }

  async feedback(council: string, articleId: string, dto: any, who: { customerId?: string | null; channel: 'app' | 'web' }) {
    if (typeof dto?.helpful !== 'boolean') throw new BadRequestException('Say whether the article helped.');
    if (!UUID.test(String(articleId))) throw new NotFoundException('That article is not available.');
    const a = (await this.tenant.query<any>(council, `SELECT a.id FROM property.kb_article a WHERE a.id=$1 AND ${VISIBLE}`, [articleId]))[0];
    if (!a) throw new NotFoundException('That article is not available.');
    await this.tenant.query(council,
      `INSERT INTO property.kb_article_feedback (article_id, helpful, comment, customer_id, channel) VALUES ($1,$2,$3,$4,$5)`,
      [articleId, dto.helpful, dto?.comment ? String(dto.comment).slice(0, 1000) : null, who.customerId || null, who.channel]);
    return { ok: true };
  }

  /** Articles to offer while a resident lodges a request: those the council
   *  linked to the type first, then those matching the words typed. */
  async suggest(council: string, q: { typeId?: string; text?: string }) {
    const typeId = UUID.test(String(q?.typeId || '')) ? q.typeId : null;
    /* By meaning as well as by word: "my garbage was not taken" finds "When are
       bins collected", through the same concept groups Search by Meaning uses. */
    const typed = String(q?.text || '').toLowerCase();
    const base = typed.split(/[^a-z0-9]+/).filter((w) => w.length > 3).slice(0, 8);
    const padded = ' ' + typed.replace(/[^a-z0-9]+/g, ' ') + ' ';
    const related = CONCEPTS.filter((c) => c.some((t) => padded.includes(' ' + t + ' ') || padded.includes(' ' + t + 's ')))
      .flatMap((c) => c.filter((t) => !t.includes(' ') && t.length > 3));
    const words = [...new Set([...base, ...related])].slice(0, 40).map((w) => `%${w}%`);
    return this.tenant.query(council,
      `SELECT a.id, a.slug, a.title, a.summary,
              (EXISTS (SELECT 1 FROM property.kb_article_request_type t WHERE t.article_id=a.id AND t.type_id=$1))::int * 10
              + (SELECT count(*) FROM unnest($2::text[]) w WHERE a.title ILIKE w OR a.summary ILIKE w)::int AS score
         FROM property.kb_article a
        WHERE ${VISIBLE}
          AND (EXISTS (SELECT 1 FROM property.kb_article_request_type t WHERE t.article_id=a.id AND t.type_id=$1)
               OR (cardinality($2::text[]) > 0 AND EXISTS (SELECT 1 FROM unnest($2::text[]) w WHERE a.title ILIKE w OR a.summary ILIKE w)))
        ORDER BY score DESC, a.title LIMIT 3`, [typeId, words]);
  }

  // ---- staff ----------------------------------------------------------------
  async setCommunity(council: string, user: string | null, articleId: string, dto: any) {
    if (!UUID.test(String(articleId))) throw new NotFoundException('Article not found');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.kb_article SET community_visible=$2, updated_by=$3, updated_at=now() WHERE id=$1 RETURNING id, external_body`,
        [articleId, dto?.visible === true, user]);
      if (!r.rowCount) throw new NotFoundException('Article not found');
      if (dto?.visible === true && !String(r.rows[0].external_body || '').trim()) {
        throw new BadRequestException('Write the external (customer facing) body first. Only that body is ever shown to residents.');
      }
      if (Array.isArray(dto?.typeIds)) {
        await c.query(`DELETE FROM property.kb_article_request_type WHERE article_id=$1`, [articleId]);
        for (const t of dto.typeIds.filter((x: any) => UUID.test(String(x)))) {
          await c.query(`INSERT INTO property.kb_article_request_type (article_id, type_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [articleId, t]);
        }
      }
      return { ok: true };
    });
  }

  async communityFor(council: string, articleId: string) {
    const a = (await this.tenant.query<any>(council, `SELECT community_visible AS "visible" FROM property.kb_article WHERE id=$1`, [articleId]))[0];
    if (!a) throw new NotFoundException('Article not found');
    const types = await this.tenant.query(council,
      `SELECT t.id, t.name FROM property.kb_article_request_type x JOIN property.sr_request_type t ON t.id=x.type_id WHERE x.article_id=$1 ORDER BY t.name`, [articleId]);
    return { ...a, types };
  }

  feedbackReport(council: string) {
    return this.tenant.query(council,
      `SELECT a.id, a.title, a.community_visible AS "visible", a.view_count AS views,
              count(f.id) FILTER (WHERE f.helpful)::int AS helpful, count(f.id) FILTER (WHERE NOT f.helpful)::int AS "notHelpful",
              (SELECT json_agg(json_build_object('comment', f2.comment, 'helpful', f2.helpful, 'at', f2.created_at) ORDER BY f2.created_at DESC)
                 FROM (SELECT * FROM property.kb_article_feedback WHERE article_id=a.id AND comment IS NOT NULL ORDER BY created_at DESC LIMIT 5) f2) AS comments
         FROM property.kb_article a LEFT JOIN property.kb_article_feedback f ON f.article_id = a.id
        WHERE a.status='published' GROUP BY a.id ORDER BY count(f.id) DESC, a.title LIMIT 500`);
  }
}

/* =============================================================================
 * loaders.kb.ts — THE KNOWLEDGE BASE a council already has.
 *
 * ---- WHY THIS FILE EXISTS ---------------------------------------------------
 *
 * The knowledge base is the one register where a council arriving at LGERP is
 * certain to have hundreds of rows and certain to have them in a format a
 * machine can read. Every CRM a council has ever run has had a knowledge base
 * behind the counter, because the alternative is twelve officers each answering
 * "when is my green bin due" differently. A medium council brings between two
 * hundred and two thousand articles.
 *
 * Without a loader, "Set Up Your Council" said nothing about the module, and the
 * only migration path was an officer with two browser windows open. The predicted
 * outcome of that is not a slow migration; it is a knowledge base with the
 * fifteen most-used articles in it and a counter that goes back to answering
 * from memory.
 *
 *   7.70  Knowledge Base Categories   property.kb_category
 *   7.71  Knowledge Base Articles     property.kb_article
 *
 * ---- THE PART THAT IS ABOUT SAFETY, NOT CONVENIENCE ------------------------
 *
 * An article has two bodies. The INTERNAL body is what an officer reads and may
 * contain the council's own working, the escalation path and the name of the
 * person to ring. The EXTERNAL body is published to residents in the app.
 *
 * Both are rich text, which means both are HTML, which means a loader that wrote
 * what the file said into the column would be an import route for a script tag
 * straight onto a page the council serves to the public. So both bodies go
 * through the SAME sanitiser the staff screen uses, on the way in, every row.
 * This is asserted by the suite rather than left to be believed, because it is
 * the only loader in the product that moves markup.
 *
 * ---- THE THREE THINGS REFUSED OR REPORTED ----------------------------------
 *
 * 1. AN ARTICLE PUBLISHED TO RESIDENTS WITH NO EXTERNAL BODY. Published means it
 *    appears in the resident app; with nothing in the external body it appears
 *    as a title and a blank page. Refused, with the sentence that says to load
 *    it as a draft instead.
 *
 * 2. A REVIEW DATE IN THE PAST on a published article is loaded and REPORTED:
 *    an old knowledge base is exactly what a council is migrating away from, and
 *    the point of bringing the dates across is to be told how much of it is out
 *    of date on the day of go-live rather than a year later.
 *
 * 3. AN ARTICLE IN NO CATEGORY is loaded. A category is navigation, not meaning,
 *    and refusing would block a council whose old system had none. Counted, so
 *    an operator knows how much filing is waiting.
 * ===========================================================================*/
import { BadRequestException } from '@nestjs/common';
import type {
  ApplyOutcome, IndexQuery, LoaderDefinition, PrepareResult,
} from './loader.types';
import { dateCell, lookupIndex, resolveLookup, viaClient } from './loaders';
import { sanitizeRichHtml } from '../common/html-sanitize';

const intOr = (raw: string, dflt: number): number => {
  const n = Number(String(raw ?? '').trim());
  return Number.isFinite(n) ? Math.round(n) : dflt;
};

const yesNo = (raw: string, dflt: boolean): boolean => {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return dflt;
  return ['y', 'yes', 'true', '1', 't'].includes(v);
};

const STATUSES = ['draft', 'published', 'archived'] as const;

const categoryIndex = async (q: IndexQuery) => lookupIndex(
  await q(`SELECT id, name AS code, name AS label FROM property.kb_category ORDER BY name`),
  'the Knowledge Base Categories loaded at the previous step');

const slugify = (s: string) => String(s || '').trim().toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);

/* =========================================================================
 *  7.70  THE CATEGORIES
 * ====================================================================== */
export function kbCategories(): LoaderDefinition {
  return {
    key: 'kb_categories', module: 'kb', label: 'Knowledge Base Categories', order: 7.70,
    naturalKey: {
      field: 'name', label: 'Category Name',
      describe: 'A category is identified by its name, because that is what the articles file points at and what an officer reads in the navigation. Re-loading the same file updates each category rather than creating a second one with the same name.',
    },
    guidance: 'The headings the knowledge base is filed under: Waste, Rates, Roads, Animals, Development. Load the categories before the articles, because an article names its category by this name. A council whose old system had no categories can skip this step entirely and load the articles uncategorised.',
    fields: [
      { code: 'name', label: 'Category Name', required: true },
      { code: 'description', label: 'Description', hint: 'What belongs in it. For officers.' },
      { code: 'sortOrder', label: 'Sort Order', kind: 'number' },
      { code: 'isActive', label: 'In Use', kind: 'boolean', hint: 'Blank is in use' },
    ],
    sample: ['Waste and recycling', 'Bins, collection days, bulky waste and the tip.', '10', 'Y'],

    async validate(ctx, row) {
      const name = ctx.cell(row, 'name');
      if (!name) throw new BadRequestException('Category name is required');
      return {
        line: row.line,
        naturalKey: name.trim().toLowerCase(),
        data: {
          name: name.trim(),
          description: ctx.cell(row, 'description') || null,
          sortOrder: intOr(ctx.cell(row, 'sortOrder'), 100),
          isActive: yesNo(ctx.cell(row, 'isActive'), true),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT id, lower(btrim(name)) AS k FROM property.kb_category
          WHERE lower(btrim(name)) = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.kb_category SET name=$2, description=$3, sort_order=$4, is_active=$5, updated_at=now() WHERE id=$1`,
            [id, d.name, d.description, d.sortOrder, d.isActive]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        const ins = await ctx.c.query(
          `INSERT INTO property.kb_category (name, description, sort_order, is_active)
           VALUES ($1,$2,$3,$4) RETURNING id`,
          [d.name, d.description, d.sortOrder, d.isActive]);
        ctx.record('property.kb_category', ins.rows[0].id, 'insert');
        existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: 'insert', id: ins.rows[0].id });
      }
      return out;
    },
  };
}

/* =========================================================================
 *  7.71  THE ARTICLES
 * ====================================================================== */
export function kbArticles(): LoaderDefinition {
  return {
    key: 'kb_articles', module: 'kb', label: 'Knowledge Base Articles', order: 7.71,
    dependsOn: ['kb_categories'],
    chunkSize: 200,
    naturalKey: {
      field: 'reference', label: 'Your Own Reference',
      describe: 'Your reference from the old system, kept as the article number so a link, a script or an officer\'s bookmark that quotes it still finds the article here. Re-loading the same file updates each article rather than adding it twice. Leave the column blank and this product numbers them itself, in which case a second run of the same file would load everything again, so supply it where you have it.',
    },
    guidance: 'An article has TWO bodies and the difference matters. The Officer Answer is what staff read at the counter: it may name the escalation path, the person to ring and the council\'s own working. The Resident Answer is PUBLISHED IN THE RESIDENT APP, so it must contain nothing the council would not print. Both may be HTML and both are cleaned on the way in, so a tag this product does not allow on a page is removed rather than stored. Status Published means it appears in the resident app immediately: load anything you have not re-read as a Draft, which is the whole value of doing this as an import rather than by hand.',
    fields: [
      { code: 'reference', label: 'Your Own Reference', aliases: ['articleNumber', 'number', 'id'],
        hint: 'From the old system. Kept. Blank lets this product number it.' },
      { code: 'title', label: 'Title', required: true },
      { code: 'category', label: 'Category', kind: 'lookup',
        hint: 'By name, from the previous step. Blank files it nowhere, which is allowed.',
        accepts: (o) => categoryIndex(o.query) },
      { code: 'summary', label: 'Summary', hint: 'One line, shown in search results' },
      { code: 'internalBody', label: 'Officer Answer', aliases: ['internal', 'staffAnswer'],
        hint: 'Never shown to a resident' },
      { code: 'externalBody', label: 'Resident Answer', aliases: ['external', 'publicAnswer'],
        hint: 'PUBLISHED in the resident app when the status is Published' },
      { code: 'tags', label: 'Tags', hint: 'Comma separated. Searched.' },
      { code: 'status', label: 'Status', kind: 'lookup', hint: 'draft, published or archived. Blank is draft.',
        accepts: async () => lookupIndex(STATUSES.map((s) => ({ id: s, code: s, label: s })), 'the article statuses') },
      { code: 'sourceUrl', label: 'Where It Came From', hint: 'The page in the old system. Kept for an officer checking.' },
      { code: 'reviewDate', label: 'Review By', kind: 'date',
        hint: 'When it next needs re-reading. Bring the old dates across: that is how you find out what is already stale.' },
    ],
    sample: ['KB-00412', 'When is my green bin collected?', 'Waste & Recycling',
      'Green bins are collected fortnightly on the same day as the red bin.',
      '<p>Check the property in Waste, then Property Services. If the resident disputes the day, raise a Collection Enquiry.</p>',
      '<p>Your green bin is collected fortnightly, on the same day as your red bin. Put it out the night before.</p>',
      'bins, green bin, garden organics, collection', 'published', '', '2027-06-30'],

    prepare: async (ctx) => ({ categories: await categoryIndex(viaClient(ctx)) }),

    async validate(ctx, row, prep: PrepareResult) {
      const title = ctx.cell(row, 'title');
      if (!title) throw new BadRequestException('Title is required');
      const categoryId = resolveLookup(prep.categories, ctx.cell(row, 'category'), 'Category', { required: false });
      const rawStatus = String(ctx.cell(row, 'status') || '').trim().toLowerCase();
      const status = rawStatus ? (STATUSES as readonly string[]).find((s) => s === rawStatus) : 'draft';
      if (!status) {
        throw new BadRequestException(`"${rawStatus}" is not an article status. Use one of: ${STATUSES.join(', ')}.`);
      }
      /* BOTH BODIES THROUGH THE SANITISER, which is the reason this loader is
         allowed to move markup at all. The staff screen does the same thing to
         the same columns, so a loaded article and a typed one are subject to
         one rule rather than two. */
      const internalBody = ctx.cell(row, 'internalBody') ? sanitizeRichHtml(ctx.cell(row, 'internalBody')) : null;
      const externalBody = ctx.cell(row, 'externalBody') ? sanitizeRichHtml(ctx.cell(row, 'externalBody')) : null;
      /* PUBLISHED WITH NOTHING TO PUBLISH. The resident app would list the title
         and open a blank page, which is worse than the article being absent. */
      if (status === 'published' && !externalBody) {
        throw new BadRequestException(
          `"${title}" is marked published but has no Resident Answer, so the resident app would list it and open a blank page. `
          + 'Fill in the Resident Answer, or load it as a draft and publish it once somebody has written one.');
      }
      const reference = (ctx.cell(row, 'reference') || '').trim() || null;
      /* The council's own numbers are kept, so the product's own generator is
         pushed past the highest of them: without this the first article added
         after go-live takes a number the import already used. */
      if (reference) ctx.claimSequence('KB_ARTICLE_NUMBER', reference);
      return {
        line: row.line,
        naturalKey: reference ? reference.toLowerCase() : `line:${row.line}`,
        data: {
          reference, title: title.trim(), categoryId,
          summary: ctx.cell(row, 'summary') || null,
          internalBody, externalBody,
          tags: ctx.cell(row, 'tags') || null,
          status,
          sourceUrl: ctx.cell(row, 'sourceUrl') || null,
          reviewDate: dateCell(ctx, row, 'reviewDate', 'Review By'),
        },
      };
    },

    findExisting: async (ctx, keys) => {
      const r = await ctx.c.query(
        `SELECT id, lower(article_number) AS k FROM property.kb_article
          WHERE lower(article_number) = ANY($1::text[])`, [keys]);
      return new Map(r.rows.map((x: any) => [x.k as string, x.id as string]));
    },

    apply: async (ctx, rows, _p, existing) => {
      const out: ApplyOutcome[] = [];
      for (const r of rows) {
        const d = r.data;
        const id = existing.get(r.naturalKey!);
        if (id) {
          await ctx.c.query(
            `UPDATE property.kb_article
                SET title=$2, slug=$3, category_id=$4, summary=$5, internal_body=$6, external_body=$7,
                    tags=$8, status=$9, source_url=$10, review_date=$11, updated_at=now(),
                    published_at = CASE WHEN $9='published' AND published_at IS NULL THEN now()
                                        WHEN $9<>'published' THEN NULL ELSE published_at END
              WHERE id=$1`,
            [id, d.title, slugify(d.title), d.categoryId, d.summary, d.internalBody, d.externalBody,
              d.tags, d.status, d.sourceUrl, d.reviewDate]);
          out.push({ line: r.line, action: 'update', id });
          continue;
        }
        /* The council's own reference becomes the article number where they
           supplied one, and the product's own sequence is used where they did
           not, so a link in somebody's bookmarks still resolves. */
        const number = d.reference || await ctx.seq('KB_ARTICLE_NUMBER');
        const ins = await ctx.c.query(
          `INSERT INTO property.kb_article
             (article_number, title, slug, category_id, summary, internal_body, external_body,
              tags, status, source_url, review_date, is_ai_generated, published_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,false,
                   CASE WHEN $9='published' THEN now() ELSE NULL END)
           ON CONFLICT (article_number) DO UPDATE SET title=EXCLUDED.title
           RETURNING id, (xmax=0) AS inserted`,
          [number, d.title, slugify(d.title), d.categoryId, d.summary, d.internalBody, d.externalBody,
            d.tags, d.status, d.sourceUrl, d.reviewDate]);
        const created = ins.rows[0].inserted;
        if (created) ctx.record('property.kb_article', ins.rows[0].id, 'insert');
        if (d.reference) existing.set(r.naturalKey!, ins.rows[0].id);
        out.push({ line: r.line, action: created ? 'insert' : 'update', id: ins.rows[0].id });
      }
      return out;
    },

    report: async (ctx) => {
      const r = (await ctx.c.query(
        `SELECT count(*)::int AS articles,
                count(*) FILTER (WHERE status='published')::int AS published,
                count(*) FILTER (WHERE category_id IS NULL)::int AS unfiled,
                count(*) FILTER (WHERE status='published' AND review_date IS NOT NULL AND review_date < current_date)::int AS stale
           FROM property.kb_article`)).rows[0];
      const staleTitles = (await ctx.c.query(
        `SELECT title FROM property.kb_article
          WHERE status='published' AND review_date IS NOT NULL AND review_date < current_date
          ORDER BY review_date LIMIT 8`)).rows.map((x: any) => x.title);
      return {
        checks: [
          {
            key: 'kb_articles_loaded', label: 'Knowledge base articles',
            state: r.articles > 0 ? 'ok' : 'fail',
            count: r.articles,
            detail: r.articles > 0
              ? `${r.articles} article(s), ${r.published} of them published to residents.`
              : 'No articles. The counter has nothing to answer from and the resident app has nothing to show.',
          },
          {
            key: 'kb_articles_stale', label: 'Published articles already past their review date',
            state: r.stale ? 'warn' : 'ok',
            count: r.stale,
            detail: r.stale
              ? `${r.stale} published article(s) were due for review before today. They are live in the resident app now. This is the number worth knowing on the day of go-live rather than a year into it, and it is the reason the old review dates are worth bringing across.`
              : 'Nothing published is past its review date.',
            examples: staleTitles,
          },
          {
            key: 'kb_articles_unfiled', label: 'Articles in no category',
            state: r.unfiled ? 'warn' : 'ok',
            count: r.unfiled,
            detail: r.unfiled
              ? `${r.unfiled} article(s) are in no category, so they are found by search and not by browsing.`
              : 'Every article is filed under a category.',
          },
        ],
      };
    },
  };
}

export function kbLoaders(): LoaderDefinition[] {
  return [kbCategories(), kbArticles()];
}

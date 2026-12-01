import { Injectable, NotFoundException } from '@nestjs/common';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { dirname, join } from 'path';

/* =============================================================================
 * USER MANUALS AND FAQS (WP18.07, WP18.13)
 *
 * One manual per module, written in plain words and shipped in docs/manuals,
 * served to the staff app so an officer reads them where they work, under
 * their name in the top corner, User manuals and FAQs.
 *
 * They are files, not database rows, on purpose: a manual describes the build
 * it shipped with, so it arrives and leaves with the build, and an upgrade
 * never leaves an old manual describing a new screen.
 * ========================================================================== */

type Manual = { key: string; title: string; summary: string; text: string; faqs: number };

/* Build 54: the OUTERMOST docs/manuals wins. In the installed folder that is
   the real docs/manuals at the top; inside the API's container, where only
   apps/api is copied, it is the copy package.sh puts in apps/api/docs/manuals. */
function findManualsDir(): string | null {
  let dir = __dirname; let found: string | null = null;
  for (let i = 0; i < 7; i++) {
    const cand = join(dir, 'docs', 'manuals');
    if (existsSync(cand) && statSync(cand).isDirectory()) found = cand;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return found;
}

@Injectable()
export class ManualsService {
  private cache: { at: number; list: Manual[] } | null = null;

  private load(): Manual[] {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache.list;
    const dir = process.env.LGERP_MANUALS_DIR || findManualsDir();
    const list: Manual[] = [];
    if (dir && existsSync(dir)) {
      for (const f of readdirSync(dir).filter((x) => /^[a-z0-9-]+\.md$/.test(x)).sort()) {
        const text = readFileSync(join(dir, f), 'utf8').replace(/^\uFEFF/, '');
        const title = (text.match(/^#\s+(.+)$/m)?.[1] || f.replace(/\.md$/, '')).replace(/:\s*user manual$/i, '').trim();
        const summary = (text.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#')) || '').trim().slice(0, 240);
        const faqs = (text.match(/^\*\*Q:/gm) || []).length;
        list.push({ key: f.replace(/\.md$/, ''), title, summary, text, faqs });
      }
    }
    list.sort((a, b) => (a.key === 'index' ? -1 : b.key === 'index' ? 1 : a.title.localeCompare(b.title)));
    this.cache = { at: Date.now(), list };
    return list;
  }

  list() {
    return this.load().map(({ key, title, summary, faqs }) => ({ key, title, summary, faqs }));
  }

  get(key: string) {
    const m = this.load().find((x) => x.key === key);
    if (!m) throw new NotFoundException('There is no manual called that.');
    return { key: m.key, title: m.title, text: m.text };
  }

  /** Every line of every manual that holds all the words asked, FAQs first. */
  search(q: string) {
    const words = String(q || '').toLowerCase().split(/\s+/).filter((w) => w.length > 1).slice(0, 8);
    if (!words.length) return [];
    const hits: Array<{ key: string; title: string; heading: string; line: string; faq: boolean }> = [];
    for (const m of this.load()) {
      let heading = m.title;
      const lines = m.text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (/^#{2,4}\s/.test(l)) { heading = l.replace(/^#+\s*/, ''); continue; }
        const faq = /^\*\*Q:/.test(l);
        const block = faq ? `${l} ${lines[i + 1] || ''}` : l;
        const low = block.toLowerCase();
        if (block.trim() && words.every((w) => low.includes(w))) {
          hits.push({ key: m.key, title: m.title, heading, line: block.replace(/\*\*/g, '').trim().slice(0, 400), faq });
        }
      }
    }
    hits.sort((a, b) => Number(b.faq) - Number(a.faq));
    return hits.slice(0, 60);
  }
}

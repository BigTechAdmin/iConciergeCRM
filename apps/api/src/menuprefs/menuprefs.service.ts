import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * THE STAFF MENU, AS EACH OFFICER AND EACH COUNCIL WANTS IT (11 November,
 * Changes for Claude v1).
 *
 *   FAVOURITES belong to one officer and are kept here rather than in the
 *   browser, so they follow the officer to any computer ("carry the changes
 *   regardless of which browser the user logs into"). A favourite is a menu
 *   item's key and its label; the menu decides whether the officer may still
 *   open it, so a favourite never grants anything.
 *
 *   THE LAYOUT belongs to the council: the name, place and visibility of each
 *   menu heading and sub heading. It changes only what the menu is called and
 *   where things sit; every row keeps its own permission.
 * ===========================================================================*/
export type MenuLayoutEntry = { label?: string; order?: number; hidden?: boolean; icon?: string };
/* `items` (Changes v3, 12 November) holds only an icon per menu item: an item's
   name and place come from its module, and only its picture is the council's. */
export type MenuLayout = { sections?: Record<string, MenuLayoutEntry>; groups?: Record<string, MenuLayoutEntry>; items?: Record<string, MenuLayoutEntry> };
/** An icon is stored by name; the staff app draws a name it does not know as its default. */
const ICON_RE = /^[a-z0-9-]{1,40}$/;

const KEY_RE = /^[A-Za-z0-9:_.& \-/()]{1,120}$/;

@Injectable()
export class MenuPrefsService {
  constructor(private readonly tenant: TenantService) {}

  async mine(council: string, user: string | null) {
    const favourites = user ? await this.tenant.query<any>(council,
      `SELECT item_key AS "key", label FROM platform.user_menu_favourite WHERE user_id=$1 ORDER BY sort_order, created_at`, [user]).catch(() => []) : [];
    return { favourites, layout: await this.layout(council) };
  }

  async setFavourites(council: string, user: string | null, items: any) {
    if (!user) throw new ForbiddenException('Sign in to keep favourites.');
    if (!Array.isArray(items)) throw new BadRequestException('Send the favourites as a list.');
    const clean: Array<{ key: string; label: string }> = [];
    const seen = new Set<string>();
    for (const it of items.slice(0, 40)) {
      const key = String(it?.key ?? '').trim(); const label = String(it?.label ?? '').trim().slice(0, 160);
      if (!KEY_RE.test(key) || !label || seen.has(key)) continue;
      seen.add(key); clean.push({ key, label });
    }
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM platform.user_menu_favourite WHERE user_id=$1`, [user]);
      let i = 0;
      for (const f of clean) await c.query(`INSERT INTO platform.user_menu_favourite (user_id, item_key, label, sort_order) VALUES ($1,$2,$3,$4)`, [user, f.key, f.label, (i++) * 10]);
    });
    return this.mine(council, user);
  }

  async layout(council: string): Promise<MenuLayout> {
    const row = (await this.tenant.query<any>(council, `SELECT layout FROM platform.menu_layout WHERE id=1`).catch(() => []))[0];
    return (row?.layout && typeof row.layout === 'object') ? row.layout : {};
  }

  async setLayout(council: string, user: string | null, body: any) {
    const tidy = (src: any, iconOnly = false): Record<string, MenuLayoutEntry> => {
      const out: Record<string, MenuLayoutEntry> = {};
      if (!src || typeof src !== 'object') return out;
      for (const [k, v] of Object.entries(src).slice(0, 1500)) {
        if (!KEY_RE.test(k) || !v || typeof v !== 'object') continue;
        const e: MenuLayoutEntry = {};
        const icon = String((v as any).icon ?? '').trim();
        if (ICON_RE.test(icon)) e.icon = icon;
        if (iconOnly) { if (e.icon) out[k] = e; continue; }
        const label = String((v as any).label ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
        if (label) e.label = label;
        const order = Number((v as any).order);
        if (Number.isFinite(order)) e.order = Math.max(0, Math.min(10000, Math.round(order)));
        if ((v as any).hidden === true) e.hidden = true;
        if (Object.keys(e).length) out[k] = e;
      }
      return out;
    };
    const layout: MenuLayout = { sections: tidy(body?.sections), groups: tidy(body?.groups), items: tidy(body?.items, true) };
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `INSERT INTO platform.menu_layout (id, layout, updated_by, updated_at) VALUES (1, $1::jsonb, $2, now())
         ON CONFLICT (id) DO UPDATE SET layout = EXCLUDED.layout, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [JSON.stringify(layout), user]);
    });
    return layout;
  }
}

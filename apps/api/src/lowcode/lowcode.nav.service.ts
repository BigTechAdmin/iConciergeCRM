import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CacheService, CACHE_NS } from '../common/cache.service';
import { hasPermission } from '../auth/auth.decorators';
import { dataPermissionForSource } from './lowcode.query';
import { MODULE_SWITCHES } from '../config/modules.catalogue';

/** The resident module keys a 'module' nav item may name. */
const RESIDENT_MODULE_KEYS = MODULE_SWITCHES.filter((m) => m.side === 'resident');
const RESIDENT_MODULE_SET = new Set(RESIDENT_MODULE_KEYS.map((m) => m.key));

const AUDIENCES = ['staff', 'resident', 'both'];
const TARGET_TYPES = ['screen', 'query', 'url', 'module'];

/**
 * LowcodeNavService — the navigation designer. Administrators place published
 * forms / lists (and URLs) into named menu sections; the runtimes render the
 * active items. Kept as a live config (activate/deactivate) for this slice.
 *
 * SINCE MIGRATION 0294 IT ALSO COMPOSES THE RESIDENT APP'S MENU, which is what
 * 0129 said this table was for and what never got wired up. The resident
 * runtime is PortalService.residentNav and its long note explains what the app
 * does with these rows. This service is the front door, and the three rules it
 * is the front door of are written out at `save` below.
 */
@Injectable()
export class LowcodeNavService {
  constructor(private readonly tenant: TenantService, private readonly cache: CacheService) {}

  private map(r: any) {
    return {
      id: r.id, section: r.section, label: r.label, subLabel: r.sub_label ?? null, icon: r.icon,
      targetType: r.target_type, targetKey: r.target_key, url: r.url,
      sortOrder: r.sort_order, isActive: r.is_active,
      audience: r.audience || 'staff', showOnHome: r.show_on_home === true,
    };
  }

  async list(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT * FROM meta.nav_item ORDER BY audience, section, sort_order, label`);
    return rows.map((r) => this.map(r));
  }

  /** The resident modules an item may be pointed at, for the designer's picker. */
  residentModules() {
    return RESIDENT_MODULE_KEYS.map((m) => ({ key: m.key, label: m.shownAs || m.label }));
  }

  /* =========================================================================
   * WHAT A MENU ITEM IS ALLOWED TO BE.
   *
   * THREE RULES, and the first is the one with consequences.
   *
   * A RESIDENT MENU MAY NOT NAME A LIST. target_type='query' points at a
   * published low-code list, which is a SELECT over an allow-listed BUSINESS
   * source — service requests, customers, tendered prices. The runtime that
   * runs one requires `lowcode.run` plus the data permission for that source,
   * and nothing in that engine scopes a row to one person. There is no
   * resident-scoped source. So a resident-facing list is a list of OTHER
   * RESIDENTS' records, which is precisely what this product's privacy model
   * exists to prevent: every portal read is scoped to the signed-in resident's
   * customer_id.
   *
   * It is refused HERE with the reason said out loud, dropped again by the
   * resident runtime, and refused a third time by a CHECK constraint in
   * migration 0294. Three because the first two are code: a later route that
   * forgets cannot write the row.
   *
   * The refusal names the alternative, because a council asking for this
   * usually wants something they can have — a FORM is fine, since a form
   * collects rather than discloses, and the built-in screens already show a
   * resident their own requests, bookings, permits and rates.
   *
   * A 'module' ITEM MUST NAME A MODULE THAT EXISTS. The key goes into the
   * resident app, which matches it against its own registry of built-in
   * destinations; a typo would be an item the app silently skips and an
   * administrator who cannot see why their change did nothing. So it is
   * checked against the catalogue here, where there is somebody to tell.
   *
   * A URL MUST BE http(s). `javascript:` in a menu is the oldest trick there
   * is. The resident app also opens a URL item in a new window rather than
   * navigating itself away — the resident who lost the app to Google Maps with
   * no way back is why — but a scheme check belongs at the door as well.
   * ========================================================================= */
  async save(council: string, userId: string | null, dto: any) {
    const label = String(dto?.label || '').trim();
    if (!label) throw new BadRequestException('A menu label is required');
    const type = dto?.targetType;
    if (!TARGET_TYPES.includes(type)) throw new BadRequestException('Choose what the menu item opens');
    const audience = AUDIENCES.includes(dto?.audience) ? dto.audience : 'staff';

    if (type === 'query' && audience !== 'staff') {
      throw new BadRequestException(
        'A list cannot be put in the resident menu. A list runs over the whole council\'s records and '
        + 'there is no way to narrow it to the resident reading it, so every resident would see everybody '
        + 'else\'s. A form can go in the resident menu, and the app already shows each resident their own '
        + 'requests, bookings, permits and rates.',
      );
    }
    if (type === 'url') {
      const url = String(dto?.url || '').trim();
      if (!url) throw new BadRequestException('Enter a URL');
      if (!/^https?:\/\//i.test(url)) throw new BadRequestException('A web link must start with http:// or https://');
    }
    if ((type === 'screen' || type === 'query') && !String(dto?.targetKey || '').trim()) {
      throw new BadRequestException('Choose which form or list to open');
    }
    if (type === 'module') {
      const key = String(dto?.targetKey || '').trim();
      if (!key) throw new BadRequestException('Choose which part of the resident app this entry opens');
      if (!RESIDENT_MODULE_SET.has(key)) {
        throw new BadRequestException(`"${key}" is not a part of the resident app. Choose one from the list.`);
      }
      if (audience === 'staff') {
        throw new BadRequestException('An entry that opens part of the resident app has to be in the resident menu. Change who sees it.');
      }
    }

    const sub = String(dto?.subLabel || '').trim() || null;
    const home = dto?.showOnHome === true;
    const out = await this.tenant.withUser(council, userId, async (c) => {
      if (dto.id) {
        const r = await c.query(
          `UPDATE meta.nav_item SET section=$2, label=$3, icon=$4, target_type=$5, target_key=$6, url=$7,
                  sort_order=$8, is_active=$9, updated_by=$10, audience=$11, show_on_home=$12, sub_label=$13
             WHERE id=$1 RETURNING id`,
          [dto.id, dto.section || 'Menu', label, dto.icon || null, type, dto.targetKey || null, dto.url || null,
            dto.sortOrder ?? 100, dto.isActive !== false, userId, audience, home, sub]);
        if (!r.rowCount) throw new NotFoundException('Menu item not found');
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO meta.nav_item (section, label, icon, target_type, target_key, url, sort_order, is_active,
                                    created_by, updated_by, audience, show_on_home, sub_label)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12) RETURNING id`,
        [dto.section || 'Menu', label, dto.icon || null, type, dto.targetKey || null, dto.url || null,
          dto.sortOrder ?? 100, dto.isActive !== false, userId, audience, home, sub]);
      return { id: r.rows[0].id };
    });
    /* The resident runtime caches its menu in the COUNCIL namespace, so a
       change made here has to bump it or an administrator would watch their
       own edit do nothing until a TTL expired and conclude the screen is
       broken. Exactly the reason ModulesService.save bumps it. */
    await this.cache.bump(council, CACHE_NS.COUNCIL);
    return out;
  }

  async remove(council: string, userId: string | null, id: string) {
    const out = await this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(`DELETE FROM meta.nav_item WHERE id=$1 RETURNING id`, [id]);
      if (!r.rowCount) throw new NotFoundException('Menu item not found');
      return { deleted: id };
    });
    await this.cache.bump(council, CACHE_NS.COUNCIL);
    return out;
  }

  /* ===========================================================================
   * THE MENU CANNOT NAME A LIST THE VIEWER WOULD BE REFUSED.
   *
   * WHAT WAS WRONG. This is the application shell's own request, made on every
   * page load with nothing but a session behind it, and it returned EVERY active
   * menu item. A nav item of type 'query' carries the KEY of a published
   * low-code list, and a published list can be a SELECT over almost any business
   * table — which is why the runtime that runs one needs `lowcode.run` AND the
   * permission of the data the definition names (see
   * LowcodeQueryService.assertMaySee and dataPermissionForSource). The catalogue,
   * the builder list and the published-list route were all filtered by the
   * caller's own permission for exactly that reason. This one was not, so a
   * rates officer's sidebar could carry "Tendered Prices By Panel Score" or
   * "Staff On Performance Plans" and answer 403 on the click.
   *
   * It discloses a LABEL rather than a row, which is why it was left, and a label
   * is not nothing: it is the same menu-shaped hint the published-list route's
   * own comment says it was written to avoid ("a list of report names is itself a
   * small disclosure"), and the person who typed the label was describing the
   * data. A menu full of entries that all refuse is also the worse experience of
   * the two.
   *
   * ---- WHAT IS DROPPED, AND WHAT DELIBERATELY IS NOT ----------------------
   *
   * DROPPED: an item whose target RESOLVES to a data source the viewer may not
   * read, and any 'screen' or 'query' item at all for a viewer without
   * `lowcode.run`, because the runtime controllers refuse both of those outright.
   * The test is the same function the run applies, on the same source, so the
   * menu and the click cannot disagree.
   *
   * KEPT: an item whose query has no published version, or none by that key at
   * all. There is no source to judge and no data to read — `run` answers 404 for
   * everybody, including an administrator — so dropping it would hide a
   * misconfiguration from the only people who can fix it while protecting
   * nothing. It stays visible here and, more usefully, in the navigation
   * DESIGNER's own list, which is where a broken item is repaired. A `url` item
   * is likewise untouched: the council typed the address and this module knows
   * nothing about what is behind it.
   *
   * ---- THE COST, WHICH IS THE PART THAT CONSTRAINS THE DESIGN -------------
   *
   * Every page load in the staff app makes this request, so a per-item lookup was
   * never available: ten menu entries would be ten round trips before the shell
   * could draw. The source of every item is therefore resolved in the SAME query
   * that reads the menu, by two left joins — meta.query on the key, and its
   * published meta.query_version — so the request costs exactly what it cost
   * before: one query, one round trip. The filter itself is then a regex and a
   * set lookup per item, in memory.
   *
   * MEASURED, on the demonstration council's menu (EXPLAIN ANALYZE, warm):
   *
   *   before   0.056 ms planning + 0.025 ms execution  = 0.081 ms
   *   after    0.146 ms planning + 0.097 ms execution  = 0.243 ms
   *
   * So the two joins cost about 0.16 ms and no extra round trip. The alternative
   * was measured too, because "a lookup per item" is the obvious way to write this
   * and it is worth knowing what it would have cost: resolving ONE query key on its
   * own is 0.090 ms planning + 0.306 ms execution = 0.396 ms — already more than
   * the whole joined menu — and it would be a separate round trip for every entry
   * on the menu, on every page load. The permission test itself adds no query at
   * all: a regex and a set lookup per item, in memory.
   *
   * The published source is read from the published VERSION's definition rather
   * than from meta.query.source_code, and that is not fussiness: source_code is
   * rewritten by every draft save, so a draft re-pointed at another table while
   * the published version still reads the old one would make this column
   * disagree with what `run` actually executes. `run` reads
   * `v.definition->>'source'`, so this reads the same thing from the same row.
   * ========================================================================= */
  /**
   * Active menu items grouped by section, for the runtime — filtered to the ones
   * this viewer could actually open.
   *
   * `permissions` is REQUIRED rather than optional, for the reason
   * LowcodeQueryService gives about its own checks: "undefined means skip" is how
   * a sibling route ended up with no check at all. An internal caller that
   * genuinely wants the unfiltered menu asks list() above, which is the
   * designer's view and is gated by the `lowcode` permission.
   */
  async runtime(council: string, permissions: string[]) {
    const rows = await this.tenant.query<any>(council,
      `SELECT n.*, v.definition->>'source' AS resolved_source, (v.query_id IS NOT NULL) AS query_published
         FROM meta.nav_item n
         LEFT JOIN meta.query q
                ON n.target_type = 'query' AND q.key = n.target_key AND q.is_active
         LEFT JOIN meta.query_version v
                ON v.query_id = q.id AND v.state = 'published'
        WHERE n.is_active AND n.audience IN ('staff', 'both')
        ORDER BY n.section, n.sort_order, n.label`);
    const mayRun = hasPermission(permissions, 'lowcode.run');
    const sections: Array<{ section: string; items: any[] }> = [];
    for (const r of rows) {
      if (!this.mayOpen(r, permissions, mayRun)) continue;
      let sec = sections.find((s) => s.section === r.section);
      if (!sec) { sec = { section: r.section, items: [] }; sections.push(sec); }
      sec.items.push(this.map(r));
    }
    return sections;
  }

  /**
   * Would the runtime serve this item to this viewer?
   *
   * Written as the two gates the runtime controllers apply, in their order, so
   * that it reads as the same decision rather than as a similar one:
   * `lowcode.run` on the controller, then the data permission inside the service.
   */
  private mayOpen(r: any, permissions: string[], mayRun: boolean): boolean {
    /* A part of the RESIDENT app is not a staff destination. `save` refuses to
       store a 'module' item with a staff audience, so the only way one reaches
       here is an item marked for both menus — and in the staff sidebar it would
       be a label with nothing behind it, because the staff app has no screen for
       a resident module key. */
    if (r.target_type === 'module') return false;
    if (r.target_type === 'url') return true;
    // Both runtime controllers are @RequirePermission('lowcode.run'), so without
    // it a form and a list are equally unreachable. Seed 0081 gave it to every
    // role that holds anything at all, so in practice this drops nothing except
    // for a role an administrator has deliberately withheld it from.
    if (!mayRun) return false;
    if (r.target_type !== 'query') return true;
    // No published version behind the key: nothing to judge, nothing to leak.
    if (r.query_published !== true) return true;
    return hasPermission(permissions, dataPermissionForSource(String(r.resolved_source ?? '')));
  }
}

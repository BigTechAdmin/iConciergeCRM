import { Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CacheService, CACHE_NS, CACHE_TTL } from '../common/cache.service';
import {
  MODULE_SWITCHES, ModuleMaps, Placement, Side, effectiveModules, placementOf, qual, wouldAlsoGoOff, labelOf, switchesFor,
} from './modules.catalogue';

/**
 * The one place that answers "is this module on for this council".
 *
 * It is read on EVERY staff request that carries a @PermModule, so it is cached
 * in the COUNCIL namespace, which is the namespace every write to
 * platform.council.settings already bumps. That matters more here than it does
 * for a setting read once a screen: a council's switches changing must take
 * effect on the next request, not after a TTL, or an administrator switching a
 * module off would watch officers keep working in it and conclude the switch
 * does nothing.
 */
@Injectable()
export class ModulesService {
  constructor(private readonly tenant: TenantService, private readonly cache: CacheService) {}

  /** The raw stored maps, exactly as an administrator left them. */
  async maps(council: string): Promise<ModuleMaps> {
    return this.cache.wrap(council, CACHE_NS.COUNCIL, 'moduleSwitches', CACHE_TTL.council, async () => {
      const rows = await this.tenant.query<any>(council,
        `SELECT settings->'staffApp'->'modules'      AS s,
                settings->'residentApp'->'modules'   AS r,
                settings->'residentApp'->'placement' AS p
           FROM platform.council LIMIT 1`);
      return {
        staff: (rows[0]?.s || {}) as Record<string, boolean>,
        resident: (rows[0]?.r || {}) as Record<string, boolean>,
        placement: (rows[0]?.p || {}) as Record<string, Placement>,
      };
    });
  }

  /** What is actually on, dependencies settled. Keys are "staff:x"/"resident:x". */
  async effective(council: string): Promise<Record<string, boolean>> {
    return effectiveModules(await this.maps(council));
  }

  /** Is this staff permission module available to officers in this council. */
  async staffOn(council: string, permModule: string): Promise<boolean> {
    // A permission module with no switch row (there is none today, and the suite
    // ratchets that) is ON. A module nobody can switch off cannot be off, and
    // failing closed here would turn a forgotten catalogue row into a 403 on a
    // route that works.
    if (!MODULE_SWITCHES.some((m) => m.side === 'staff' && m.key === permModule)) return true;
    return (await this.effective(council))[qual('staff', permModule)] !== false;
  }

  /** The label an officer should be shown when a module is switched off. */
  staffLabel(permModule: string): string {
    return MODULE_SWITCHES.find((m) => m.side === 'staff' && m.key === permModule)?.label || permModule;
  }

  /**
   * The whole picture for the administration screen: the catalogue, where the
   * switches are, what is actually on, and for each switch what turning it off
   * would take with it.
   *
   * The consequence is computed HERE rather than in the screen, so the warning
   * the administrator reads and the state the server will arrive at are the same
   * calculation. A warning derived separately from the rule it warns about is a
   * warning that will one day be wrong.
   */
  async overview(council: string, proposed?: ModuleMaps) {
    const maps = proposed || await this.maps(council);
    const placement = (proposed as any)?.placement || (await this.maps(council)).placement || {};
    const on = effectiveModules(maps);
    const row = (side: Side) => switchesFor(side).map((m) => {
      const q = qual(side, m.key);
      const stored = (side === 'staff' ? maps.staff : maps.resident)[m.key] !== false;
      const alsoOff = m.alwaysOn ? [] : wouldAlsoGoOff(maps, q);
      return {
        key: m.key, side, label: m.label, blurb: m.blurb, alwaysOn: !!m.alwaysOn,
        /* What a resident sees it called, when that is not the label. Sent as
           null rather than left out when the two agree, so the screen has one
           shape to draw and does not have to guess from an absent field. */
        shownAs: m.shownAs || null,
        covers: m.covers || [],
        /** What the administrator set. */
        switchedOn: m.alwaysOn ? true : stored,
        /** What is true after dependencies. */
        on: on[q] !== false,
        /** Why it is off despite being switched on. Empty when it is not. */
        offBecause: (stored && on[q] === false)
          ? m.needs.filter((n) => on[n] === false).map(labelOf) : [],
        /** What switching this off would take with it, by name, today. */
        alsoOff: alsoOff.map(labelOf),
        needs: m.needs.map(labelOf),
        /* WHERE it appears, which is presentation and not access. Staff rows
           carry it too so the shape is one shape, and it is always both there:
           the staff app has one menu and no home tiles to choose between. */
        placement: side === 'resident' && !m.alwaysOn ? placementOf(placement, m.key) : { home: true, menu: true },
        /* A module shown in NEITHER place cannot be reached, which looks exactly
           like being off while the switch still says On. Named rather than left
           for somebody to notice. */
        unreachable: side === 'resident' && !m.alwaysOn && on[q] !== false
          && !placementOf(placement, m.key).home && !placementOf(placement, m.key).menu,
      };
    });
    /* ---- AND THE PLACEMENT-ONLY CARDS -------------------------------------
     *
     * A part of the resident app that can be shown or hidden ON THE HOME SCREEN
     * but is not a module, because it has no screen of its own and switching it
     * off closes no door.
     *
     * `bin_days` is the card at the top of the home screen saying which bin
     * goes out and when. A council that runs the property register but does not
     * want a bin reminder there, or whose kerbside collection is somebody
     * else's, had no way to say so: the card rode on the properties module, and
     * switching THAT off would have taken the property register with it. Off the
     * home screen the bin calendar is still reached from the property, which is
     * what makes this presentation rather than access.
     *
     * It is served from here rather than left to the app's own default so that
     * the screen which edits placement has a row to draw: a setting the app
     * honours and the council cannot see is a setting nobody can change. */
    const extras = [
      {
        key: 'bin_days',
        label: 'Bin days on the home screen',
        blurb: 'The card at the top of a resident\'s home screen that says which bin goes out and when. Hiding it '
          + 'leaves the bin calendar reachable from the property, so nothing is switched off: the home screen simply '
          + 'does not lead with it. A council whose kerbside collection is run by somebody else, or which would '
          + 'rather the home screen led with something else, turns it off here.',
        placement: placementOf(placement, 'bin_days'),
      },
    ];
    return { staff: row('staff'), resident: row('resident'), extras };
  }

  /** Save the switches and the placement. Bumps the namespace the clients read
   *  through, so an administrator sees their own change rather than a TTL. */
  async save(council: string, next: ModuleMaps) {
    await this.tenant.query(council,
      `UPDATE platform.council
          SET settings = COALESCE(settings,'{}'::jsonb)
                       || jsonb_build_object('staffApp',
                            COALESCE(settings->'staffApp','{}'::jsonb) || jsonb_build_object('modules', $1::jsonb))
                       || jsonb_build_object('residentApp',
                            COALESCE(settings->'residentApp','{}'::jsonb)
                              || jsonb_build_object('modules', $2::jsonb)
                              || jsonb_build_object('placement', $3::jsonb))`,
      [JSON.stringify(next.staff), JSON.stringify(next.resident), JSON.stringify(next.placement || {})]);
    await this.cache.bump(council, CACHE_NS.COUNCIL);
  }
}

import { Body, Controller, Delete, Get, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { TenantService } from '../database/tenant.service';
import { CouncilIdentityService } from './council-identity.service';
import { BrandService } from '../brand/brand.service';
import { CacheService, CACHE_NS } from '../common/cache.service';
import { ModulesService } from './modules.service';
import { cleanMap, cleanPlacement } from './modules.catalogue';

/** Serves council-level configuration (map provider/key, council defaults) to the clients. */
import { RequirePermission, CurrentUser, hasPermission } from '../auth/auth.decorators';

@Controller('api/config')
export class ConfigController {
  constructor(
    private readonly tenant: TenantService,
    private readonly identity: CouncilIdentityService,
    private readonly brand: BrandService,
    private readonly cache: CacheService,
    private readonly modulesSvc: ModulesService,
  ) {}

  @Get()
  async get(@Council() council: string, @CurrentUser() user: any) {
    const rows = await this.tenant.query(council, `SELECT code, name, jurisdiction, settings FROM platform.council LIMIT 1`);
    const c = rows[0] || {};
    const maps = c.settings?.maps ?? { provider: 'osm', googleApiKey: '', defaultCenter: { lat: -33.8688, lng: 151.2093 }, defaultZoom: 12 };
    // The Google Maps key is only handed to users who actually work on a
    // map-bearing screen (property / rates / customers / GIS admin). For everyone
    // else we withhold the key and fall back to the keyless OSM basemap, so the
    // key isn't broadcast to every authenticated account that never sees a map.
    const perms = user?.permissions;
    const canMaps = hasPermission(perms, 'property.view') || hasPermission(perms, 'rates.view')
      || hasPermission(perms, 'customers.view') || hasPermission(perms, 'admin.config');
    if (!canMaps) { maps.googleApiKey = ''; maps.provider = 'osm'; }
    // Google Places typeahead is available whenever a Google key is configured.
    maps.addressTypeahead = {
      useRegister: maps.addressTypeahead?.useRegister ?? true,
      useGooglePlaces: !!maps.googleApiKey,
    };
    const gis = c.settings?.gis ?? { enabled: false, provider: 'register', url: '' };
    // Council-wide defaults for a new property's location fields.
    /* Build 60 (Changes v20): the State a new property starts with IS the council's
       jurisdiction (Council Identity). It was a second box for the same answer on
       Council Details; now there is one, and the defaults carry it. */
    const propertyDefaults = { ...(c.settings?.propertyDefaults ?? {}), ...(c.jurisdiction ? { state: c.jurisdiction } : {}) };
    // The signed-in staff member's display name. There is no SSO yet, so this is
    // a configurable placeholder (council settings.currentUser) used for the
    // greeting and, later, audit attribution.
    const currentUser = c.settings?.currentUser ?? 'Gloria Jean';
    return { council: { code: c.code, name: c.name }, maps, gis, propertyDefaults, currentUser };
  }

  // =========================================================================
  //  The council's own identity — its NAME, and what its documents print
  // =========================================================================
  /**
   * Administration → Council Identity.
   *
   * These four routes exist because the go-live checklist's loudest failure —
   * "this council is still called Demo Regional Council, and that name is
   * printed on every rate notice, certificate, invoice, letter and receipt this
   * system produces" — had NOTHING BEHIND IT. `platform.council.name` was
   * returned by GET / above and written by nothing; Council Details edits the
   * default LOCATION fields of a new property, which is a different thing.
   *
   * Gated on `admin.config`, which is what the neighbouring settings routes in
   * this controller use, and audited — see council-identity.service.ts and
   * migration 0200 for why a change here is a change to the council's legal
   * identity and why the `settings` blob is redacted out of the audit row.
   *
   * The code is split onto its own pair of routes on purpose: the name is
   * display text and the code is the tenant key, and putting them behind one
   * PATCH would invite a screen that treats them as two text boxes.
   */
  @RequirePermission('admin.config') @Get('council-identity')
  councilIdentity(@Council() council: string) {
    return this.identity.get(council);
  }

  @RequirePermission('admin.config') @Patch('council-identity')
  setCouncilIdentity(@Council() council: string, @ActingUser() user: string | null, @Body() body: any) {
    return this.identity.update(council, user || null, body);
  }

  /** Whether the tenant key can still be set, and — when it cannot — what is
   *  bound to it and what re-keying would actually involve. */
  @RequirePermission('admin.config') @Get('council-code')
  councilCode(@Council() council: string) {
    return this.identity.codeStatus(council);
  }

  /** Set the tenant key. Refuses once anything is bound to it; see the service. */
  @RequirePermission('admin.config') @Patch('council-code')
  setCouncilCode(@Council() council: string, @ActingUser() user: string | null, @Body() body: any) {
    return this.identity.setCode(council, user || null, body);
  }

  // =========================================================================
  //  The council's BRAND — the one colour, the short name and the logo
  // =========================================================================
  /**
   * Administration → Council Identity → Brand.
   *
   * These four routes exist for the same reason the four above do: the thing
   * they write had NO SCREEN AND NO ROUTE. `BrandService` read
   * `settings->'brand'` and every server-rendered notice, certificate and email
   * took its colour from there — but nothing in the product could write it, so a
   * council could only set their own brand with a psql prompt. Meanwhile the two
   * static front ends read a `brand.json` on disk, which the API never sees. A
   * council who edited that file got branded apps and rate notices still in the
   * supplier's teal, and would not have found out until something came off a
   * printer.
   *
   * They live HERE rather than beside the public read on /api/brand because they
   * are the same kind of thing as the routes above them: an `admin.config`
   * change to the council's identity, made on the same screen, audited in the
   * same table. The public read stays where it is precisely because it is NOT
   * that kind of thing — see the note on BrandController.
   *
   * There is no separate GET: the Brand tab reads the same `/api/brand` a
   * signed-out sign-in screen does, which means a council officer previewing
   * their brand is looking at the identical answer the apps will get, rather
   * than at a staff-only view that could differ from it.
   */
  @RequirePermission('admin.config') @Patch('council-brand')
  setCouncilBrand(@Council() council: string, @ActingUser() user: string | null, @Body() body: any) {
    return this.brand.save(council, user || null, body);
  }

  /** Upload the council's logo. Validated by MAGIC NUMBER, not by the name or
   *  the declared type — see brand.service.ts and common/image-magic.ts, and
   *  note that this file is served inline from the API's own origin to a page
   *  with no session, which is what makes the stricter check necessary. */
  @RequirePermission('admin.config') @Post('council-brand/logo')
  uploadCouncilLogo(@Council() council: string, @ActingUser() user: string | null, @Body() body: any) {
    return this.brand.saveLogo(council, user || null, body);
  }

  @RequirePermission('admin.config') @Delete('council-brand/logo')
  async removeCouncilLogo(@Council() council: string, @ActingUser() user: string | null) {
    await this.brand.removeLogo(council, user || null);
    return { removed: true };
  }

  /** What a colour would become, without storing it — the correction, the nine
   *  tokens and the named contrast checks. The screen computes the same answer
   *  locally as the officer types (it imports the same brand.ts), so this is
   *  here for anything that is not that screen: an operator with curl, a script
   *  checking a colour before a rollout, a future client. */
  @RequirePermission('admin.config') @Get('council-brand/preview')
  previewCouncilBrand(@Query('colour') colour: string, @Query('color') color: string) {
    return this.brand.preview(String(colour ?? color ?? ''));
  }

  /** Save the council's default location details (LGA, County, Parish, etc.).
   *  New properties pre-fill their Location fields from these. */
  @RequirePermission('property.edit') @Patch('property-defaults')
  async setDefaults(@Council() council: string, @ActingUser() user: string | null, @Body() body: any) {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(body || {})) if (v != null && String(v).trim() !== '') clean[k] = String(v).trim();
    /* Build 60: State is the council's jurisdiction, set on Council Identity, not a default of its own. */
    delete clean.state;
    /* Through withUser so the audit trigger on platform.council has somebody to
       record. A configuration change nobody can be asked about is the first
       thing an ISO 27001 auditor finds, and `platform.council` is audited
       precisely so this question can be answered. */
    await this.tenant.withUser(council, user || null, (c) => c.query(
      `UPDATE platform.council SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{propertyDefaults}', $1::jsonb, true)`,
      [JSON.stringify(clean)]));
    return { propertyDefaults: clean };
  }

  /* =========================================================================
   * THE MODULE SWITCHES: BOTH APPS, ONE SCREEN, ONE CATALOGUE.
   *
   * The catalogue is SERVED rather than duplicated in the staff app, so there
   * is no second list to keep in step and no parity suite needed to police one.
   * The consequence of each switch — what else goes off with it — is computed
   * by the same code that enforces it, so the warning an administrator reads
   * and the state the server arrives at cannot disagree with each other.
   * ======================================================================= */

  @RequirePermission('admin.config') @Get('modules')
  async modules(@Council() council: string) {
    return this.modulesSvc.overview(council);
  }

  @RequirePermission('admin.config') @Patch('modules')
  async setModules(@Council() council: string, @Body() body: any) {
    await this.modulesSvc.save(council, {
      staff: cleanMap(body?.staff), resident: cleanMap(body?.resident), placement: cleanPlacement(body?.placement),
    });
    return this.modulesSvc.overview(council);
  }

  /**
   * The same picture, for switches that have not been saved.
   *
   * The screen needs to tell an administrator what a switch will cost BEFORE
   * they commit to it, and it has to stay right as they go on changing other
   * switches, because the answer to "what does turning Financials off take with
   * it" changes once Rates is already off. Working that out in the browser would
   * mean a second copy of the dependency graph in the staff app, and a warning
   * computed separately from the rule it warns about is a warning that will one
   * day be wrong. So the screen asks the server, and the number it shows is the
   * number the server will act on.
   *
   * A POST that changes nothing. It is not a GET because the proposed state is a
   * body rather than a query string, and it is not a PATCH because nothing is
   * written: this is the one place the product deliberately computes a
   * consequence without causing it.
   */
  @RequirePermission('admin.config') @Post('modules/preview')
  async previewModules(@Council() council: string, @Body() body: any) {
    return this.modulesSvc.overview(council, {
      staff: cleanMap(body?.staff), resident: cleanMap(body?.resident), placement: cleanPlacement(body?.placement),
    });
  }

  /**
   * What the signed-in officer's own app should offer.
   *
   * Deliberately NOT behind admin.config: every officer's menu is built from
   * this, and an officer who could not read it would be shown entries into
   * modules their council has switched off and a 403 when they pressed one. It
   * returns which staff modules are on and nothing else — no catalogue, no
   * blurbs, nothing about the resident app — because that is all a menu needs
   * and the rest is an administrator's business.
   */
  @Get('modules/enabled')
  async modulesEnabled(@Council() council: string) {
    const on = await this.modulesSvc.effective(council);
    const staff: Record<string, boolean> = {};
    for (const [q, v] of Object.entries(on)) if (q.startsWith('staff:')) staff[q.slice('staff:'.length)] = v;
    return { staff };
  }

  /** Which resident-app modules are enabled. A module missing from the map means
   *  enabled (default-on); admins turn a module off by setting it false. */
  @RequirePermission('admin.config') @Get('resident-app')
  async residentApp(@Council() council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT settings->'residentApp'->'modules' AS m FROM platform.council LIMIT 1`);
    return { modules: rows[0]?.m || {} };
  }

  @RequirePermission('admin.config') @Patch('resident-app')
  async setResidentApp(@Council() council: string, @ActingUser() user: string | null, @Body() body: any) {
    // Store a clean boolean map, never arbitrary values.
    const clean: Record<string, boolean> = {};
    for (const [k, v] of Object.entries((body?.modules ?? {}) as Record<string, any>)) {
      if (/^[a-z0-9_]{1,40}$/.test(k)) clean[k] = !!v;
    }
    // Merge under settings.residentApp.modules without needing the parent to pre-exist.
    // withUser, so the audit trigger on platform.council records the officer who
    // switched a resident module off rather than leaving a blank.
    await this.tenant.withUser(council, user || null, (c) => c.query(
      `UPDATE platform.council
          SET settings = COALESCE(settings,'{}'::jsonb)
                       || jsonb_build_object('residentApp',
                            COALESCE(settings->'residentApp','{}'::jsonb) || jsonb_build_object('modules', $1::jsonb))`,
      [JSON.stringify(clean)]));
    // The resident API reads these switches through the COUNCIL cache namespace
    // (PortalService.appConfig), so the write has to say so — otherwise an
    // administrator switching a module off would watch the tile stay live for the
    // TTL and conclude the switch does not work, which is exactly the failure the
    // brand save avoids by bumping here too.
    await this.cache.bump(council, CACHE_NS.COUNCIL);
    return { modules: clean };
  }

  /**
   * Installed versus in-browser, over the last 90 days.
   *
   * This is the reading end of `platform.resident_app_reach` (see migration
   * 0210 for why that table holds nothing about a person). It is the only
   * question the data can answer, so it is the only shape offered: totals per
   * platform, and how many of each were launched from the home screen.
   *
   * It matters because on iOS web push works ONLY once the resident has added
   * the app to their home screen, and nothing in the browser lets an app detect
   * or prompt for that. If the installed share on iOS stays low after the
   * explanation card, iOS push is not a channel this council can rely on — which
   * is the case for a native build, and the only part of it that is evidence
   * rather than opinion (NATIVE-APP.md).
   */
  @RequirePermission('admin.config') @Get('resident-app/reach')
  async residentAppReach(@Council() council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT platform,
              SUM(devices) FILTER (WHERE display_mode = 'installed')::int AS installed,
              SUM(devices) FILTER (WHERE display_mode = 'browser')::int   AS browser,
              MIN(day) AS "from", MAX(day) AS "to"
         FROM platform.resident_app_reach
        WHERE day >= CURRENT_DATE - INTERVAL '90 days'
        GROUP BY platform
        ORDER BY platform`);
    return {
      days: 90,
      // An empty array is a real answer — "nobody has opened the app since this
      // was switched on" — and the screen says so rather than drawing zeroes.
      platforms: rows.map((r) => ({
        platform: r.platform,
        installed: r.installed || 0,
        browser: r.browser || 0,
        from: r.from,
        to: r.to,
      })),
    };
  }
}

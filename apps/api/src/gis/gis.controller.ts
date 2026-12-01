import { BadRequestException, Body, Controller, Get, Patch, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { TenantService } from '../database/tenant.service';
import { GisService } from './gis.service';

import { PermModule } from '../auth/auth.decorators';
import { assertConfiguredUrl } from '../common/http-client';

@PermModule('property')
@Controller('api/gis')
export class GisController {
  constructor(private readonly gis: GisService, private readonly tenant: TenantService) {}

  /** Search addresses via the configured GIS provider (or the register). */
  @Get('address-search')
  search(@Council() council: string, @Query('q') q: string) {
    return this.gis.search(council, q || '');
  }

  /** Current GIS integration settings. */
  @Get('settings')
  async getSettings(@Council() council: string) {
    const rows = await this.tenant.query(council, `SELECT settings->'gis' AS gis FROM platform.council LIMIT 1`);
    return rows[0]?.gis || { enabled: false, provider: 'register', url: '' };
  }

  /** Update GIS integration settings (provider, url, enabled). */
  @Patch('settings')
  async updateSettings(@Council() council: string, @ActingUser() user: string | null, @Body() body: any) {
    const patch: any = {};
    if (body.enabled !== undefined) patch.enabled = !!body.enabled;
    if (body.provider !== undefined) patch.provider = String(body.provider || 'register');
    if (body.url !== undefined) {
      patch.url = String(body.url || '');
      /* A stored integration URL, so it is checked here AND again next to the
         request in GisService. This one fetches a URL an officer set and hands
         the PARSED RESPONSE back to whoever searched, so an unvalidated value
         turns an address lookup into a reader for anything inside the network
         that answers with JSON - the cloud metadata endpoint included. Only
         `property.edit` was ever needed to set it. */
      if (patch.url) await assertConfiguredUrl(patch.url, 'GIS address service', { when: 'saving' });
    }
    // withUser: the GIS address service is a URL this server will fetch, so who
    // set it is exactly the question that gets asked afterwards.
    await this.tenant.withUser(council, user || null, (c) => c.query(
      `UPDATE platform.council
          SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{gis}',
                COALESCE(settings->'gis','{}'::jsonb) || $1::jsonb, true)`,
      [JSON.stringify(patch)]));
    const rows = await this.tenant.query(council, `SELECT settings->'gis' AS gis FROM platform.council LIMIT 1`);
    return rows[0]?.gis;
  }

  /** Current Google Maps settings (provider + API key). The key is a browser key,
   *  public by design and restricted by HTTP referrer, so it's safe to return. */
  @Get('maps')
  async getMaps(@Council() council: string) {
    const rows = await this.tenant.query(council, `SELECT settings->'maps' AS maps FROM platform.council LIMIT 1`);
    return rows[0]?.maps || { provider: 'osm', googleApiKey: '' };
  }

  /** Set the Google Maps API key / provider from the Administration screen, so
   *  it no longer has to be edited in the database by hand. */
  @Patch('maps')
  async updateMaps(@Council() council: string, @ActingUser() user: string | null, @Body() body: any) {
    const patch: any = {};
    if (body.googleApiKey !== undefined) patch.googleApiKey = String(body.googleApiKey || '').trim();
    if (body.provider !== undefined) patch.provider = body.provider === 'google' ? 'google' : 'osm';
    /* Build 46: the address the staff app's maps take their tiles from, when the council has
       its own tile server or a commercial one. https only, with {z}, {x} and {y}. */
    if (body.tileUrl !== undefined) {
      const t = String(body.tileUrl || '').trim();
      if (t && !/^https:\/\/[^\s]+\{z\}[^\s]*\{x\}[^\s]*\{y\}/.test(t)) throw new BadRequestException('A tile address starts with https:// and contains {z}, {x} and {y}, for example https://tiles.council.nsw.gov.au/{z}/{x}/{y}.png.');
      patch.tileUrl = t;
    }
    if (body.tileAttribution !== undefined) patch.tileAttribution = String(body.tileAttribution || '').trim().slice(0, 200);
    await this.tenant.withUser(council, user || null, (c) => c.query(
      `UPDATE platform.council
          SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{maps}',
                COALESCE(settings->'maps','{}'::jsonb) || $1::jsonb, true)`,
      [JSON.stringify(patch)]));
    const rows = await this.tenant.query(council, `SELECT settings->'maps' AS maps FROM platform.council LIMIT 1`);
    return rows[0]?.maps;
  }
}

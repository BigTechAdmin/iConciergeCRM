import { BadRequestException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { createHash } from 'crypto';
import { mkdir, readFile, readdir, rename, stat } from 'fs/promises';
import { join, resolve } from 'path';
import { MaintenanceService } from '../jobs/maintenance.service';
import { TenantService } from '../database/tenant.service';
import { InventoryService } from './inventory.service';

/* =============================================================================
 * THE FUEL BOWSER FEED (WP10.13; migration 0427)
 *
 * The council's fob-based bowser writes its transaction file to a folder on
 * the server. Every fifteen minutes LGERP reads what is waiting there, each
 * file once (by the hash of its bytes), into the same fuel import batch an
 * officer would have made by hand. Fob and plant identifiers resolve through
 * the plant number, the registration or a mapping the council made before, so
 * a fob seen once and mapped is recognised in every later file. Anything that
 * does not resolve is held on the batch for an officer.
 *
 * The folder is FUEL_PICKUP_DIR in the server's environment file, never typed
 * on a screen. Where one server hosts several councils, a subfolder named by
 * the council code is used when it exists.
 *
 * A batch is posted by the feed only when the council has switched auto_post
 * on AND every row resolved. Otherwise it waits in Fuel Imports exactly as a
 * hand-loaded one does.
 * ========================================================================== */
const trim = (v: any) => { const s = v == null ? '' : String(v).trim(); return s || null; };

@Injectable()
export class FuelFeedService implements OnApplicationBootstrap {
  private readonly log = new Logger('FuelBowserFeed');
  private readonly lastPick = new Map<string, number>();
  constructor(private readonly tenant: TenantService, private readonly inventory: InventoryService,
              private readonly maintenance: MaintenanceService) {}

  onApplicationBootstrap(): void {
    if (!process.env.FUEL_PICKUP_DIR) return;
    this.maintenance.onCouncilTick('fuel.pickup', async (council) => {
      const now = Date.now();
      if (now - (this.lastPick.get(council) || 0) < 15 * 60 * 1000) return;
      this.lastPick.set(council, now);
      const s = await this.settingsRow(council).catch(() => null);
      if (!s?.enabled) return;
      await this.pickUp(council, null).catch((e) => this.log.warn(`Fuel file pick-up for ${council}: ${e?.message || e}`));
    });
  }

  private async folder(council: string): Promise<string | null> {
    const root = String(process.env.FUEL_PICKUP_DIR || '').trim();
    if (!root) return null;
    const sub = resolve(root, council);
    try { if ((await stat(sub)).isDirectory()) return sub; } catch { /* no subfolder */ }
    return resolve(root);
  }

  private async settingsRow(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT s.enabled, s.source_system, s.location_id, s.stock_item_id, s.auto_post, s.updated_at,
              l.code AS location_code, l.name AS location_name, i.code AS item_code, i.name AS item_name
         FROM property.fuel_feed_settings s
         LEFT JOIN property.stock_location l ON l.id = s.location_id
         LEFT JOIN property.stock_item i ON i.id = s.stock_item_id
        WHERE s.id = 1`))[0] || null;
  }

  async status(council: string) {
    const s = await this.settingsRow(council);
    const dir = await this.folder(council);
    const waiting = dir ? (await readdir(dir).catch(() => [] as string[])).filter((f) => /\.(csv|txt)$/i.test(f)).length : 0;
    const recent = await this.tenant.query<any>(council,
      `SELECT id, import_number AS "importNumber", file_name AS "fileName", state, row_count AS "rows",
              matched_count AS "matched", unmatched_count AS "unmatched", total_litres AS "totalLitres", created_at AS "createdAt"
         FROM property.fuel_import WHERE picked_up ORDER BY created_at DESC LIMIT 10`);
    return {
      folderConfigured: !!dir, waiting,
      enabled: !!s?.enabled, autoPost: !!s?.auto_post, sourceSystem: s?.source_system || null,
      locationId: s?.location_id || null, locationName: s?.location_name ? `${s.location_code} ${s.location_name}` : null,
      stockItemId: s?.stock_item_id || null, stockItemName: s?.item_name ? [s.item_code, s.item_name].filter(Boolean).join(' ') : null,
      recent: recent.map((r) => ({ ...r, totalLitres: Number(r.totalLitres) })),
    };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const enabled = !!dto?.enabled;
    const locationId = trim(dto?.locationId); const stockItemId = trim(dto?.stockItemId);
    if (enabled && (!locationId || !stockItemId)) {
      throw new BadRequestException('Before the feed is switched on, say which tank the bowser draws from and which stock item it dispenses.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      if (locationId && !(await c.query(`SELECT 1 FROM property.stock_location WHERE id=$1`, [locationId])).rowCount) throw new BadRequestException('That location is not on the stores register.');
      if (stockItemId && !(await c.query(`SELECT 1 FROM property.stock_item WHERE id=$1`, [stockItemId])).rowCount) throw new BadRequestException('That stock item is not on the stores register.');
      await c.query(
        `INSERT INTO property.fuel_feed_settings (id, enabled, source_system, location_id, stock_item_id, auto_post, updated_by, updated_at)
         VALUES (1,$1,$2,$3::uuid,$4::uuid,$5,$6,now())
         ON CONFLICT (id) DO UPDATE SET enabled=EXCLUDED.enabled, source_system=EXCLUDED.source_system, location_id=EXCLUDED.location_id,
                stock_item_id=EXCLUDED.stock_item_id, auto_post=EXCLUDED.auto_post, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [enabled, trim(dto?.sourceSystem), locationId, stockItemId, !!dto?.autoPost, user]);
      return { ok: true };
    });
  }

  /** Read every file waiting in the folder, once each, and move it to
   *  processed/. A file refused outright (no plant, date or litres column)
   *  stays where it is so the problem is visible, and is reported. */
  async pickUp(council: string, user: string | null) {
    const s = await this.settingsRow(council);
    if (!s?.location_id || !s?.stock_item_id) throw new BadRequestException('The feed does not yet know which tank the bowser draws from and which stock item it dispenses. Set both first.');
    const dir = await this.folder(council);
    if (!dir) throw new BadRequestException('No pick-up folder is set on this server. The administrator sets FUEL_PICKUP_DIR in the environment file to the folder the bowser system writes its transaction file to, and restarts the API. The folder is not typed on a screen on purpose.');
    const files = (await readdir(dir).catch(() => { throw new BadRequestException('The pick-up folder cannot be read. Check that it exists and that the iConciergeCRM service can read it.'); }))
      .filter((f) => /\.(csv|txt)$/i.test(f)).sort();
    const done = join(dir, 'processed');
    const out: any[] = [];
    for (const f of files) {
      const full = join(dir, f);
      const bytes = await readFile(full);
      const sha = createHash('sha256').update(bytes).digest('hex');
      const seen = (await this.tenant.query<any>(council, `SELECT import_number FROM property.fuel_import WHERE file_sha=$1 AND state <> 'cancelled'`, [sha]))[0];
      let result: any = { file: f, status: 'already_read', importNumber: seen?.import_number || null };
      if (!seen) {
        try {
          const r: any = await this.inventory.validateFuelImport(council, user, {
            text: bytes.toString('utf8').replace(/^﻿/, ''), fileName: f, sourceSystem: s.source_system || 'Bowser feed',
            locationId: s.location_id, stockItemId: s.stock_item_id, note: 'Picked up from the bowser feed folder.',
          });
          await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.fuel_import SET file_sha=$2, picked_up=true WHERE id=$1`, [r.id, sha]));
          result = { file: f, status: 'read', id: r.id, importNumber: r.importNumber, rows: r.rows, matched: r.matched, unmatched: r.unmatched, posted: false };
          if (s.auto_post && Number(r.unmatched) === 0) {
            try {
              const p: any = await this.inventory.postFuelImport(council, user, r.id, {});
              result.posted = true; result.journalNumber = p?.journalNumber || null;
            } catch (e: any) {
              result.postRefused = e?.message || String(e);
            }
          }
        } catch (e: any) {
          result = { file: f, status: 'refused', reason: e?.message || String(e) };
        }
      }
      if (result.status !== 'refused') {
        await mkdir(done, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        await rename(full, join(done, `${stamp}-${f}`));
      }
      out.push(result);
    }
    return { folder: dir, files: out };
  }
}

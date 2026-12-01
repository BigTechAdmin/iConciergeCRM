import { BadRequestException, Body, Controller, Delete, Get, Module, Put } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Perms } from '../common/perms.decorator';
import { hasPermission, RequirePermission } from '../auth/auth.decorators';
import { TenantService } from '../database/tenant.service';
import { ModulesService } from '../config/modules.service';

/* =============================================================================
 * THE STAFF MOBILE VIEW (build 53, Changes v16)
 *
 * The staff app, laid out for a phone in the field: a home screen of the things
 * an officer does away from a desk, each opening the same screen the staff app
 * has, full width, with no menu in the way. Three things decide what an officer
 * is offered, in this order:
 *
 *   1. the council's Staff mobile view switches (Administration, Modules);
 *   2. the staff app's own module switch for that module, so a module switched
 *      off for the council is off on the phone too;
 *   3. the officer's role: the permission the screen needs.
 *
 * Nothing new is reachable from a phone: every screen keeps its own permission
 * checks on the server, so this decides only what is on the home screen.
 * ========================================================================== */
export type MobileFeature = { key: string; label: string; detail: string; icon: string; module: string | null; perm: string | null; nav: string; tab?: string; defaultOn: boolean };
export const STAFF_MOBILE_FEATURES: MobileFeature[] = [
  { key: 'my_requests', label: 'My service requests', detail: 'The requests allocated to you, to update, add notes and photos, and close.', icon: '📋', module: 'requests', perm: 'requests.view', nav: 'servicerequests', tab: 'my-open', defaultOn: true },
  { key: 'new_request', label: 'Log a service request', detail: 'Report something you have found while out, with a photo and where it is.', icon: '➕', module: 'requests', perm: 'requests.edit', nav: 'servicerequests', tab: 'create', defaultOn: true },
  { key: 'my_jobs', label: 'My jobs', detail: 'Your jobs and work orders for today and the week, with the time and plant used.', icon: '🛠', module: 'jobs', perm: 'jobs.view', nav: 'jobs', tab: 'myjobs', defaultOn: true },
  { key: 'waste_run', label: 'Waste collections', detail: 'Today\'s bookings to collect, in route order, to mark collected, photograph and note, with directions.', icon: '🚛', module: 'waste', perm: 'waste.view', nav: 'mobilewaste', defaultOn: true },
  { key: 'waste_bookings', label: 'Waste bookings', detail: 'Find, check and change waste bookings.', icon: '♻️', module: 'waste', perm: 'waste.view', nav: 'waste', tab: 'bookings', defaultOn: true },
  { key: 'field_inspections', label: 'Inspections', detail: 'Field inspections, filled in on site.', icon: '🔎', module: 'field', perm: 'field.view', nav: 'field', defaultOn: true },
  { key: 'field_captures', label: 'Field captures', detail: 'Photos and notes captured in the field.', icon: '📷', module: 'field', perm: 'field.view', nav: 'fieldcaptures', defaultOn: true },
  { key: 'work_orders', label: 'Asset work orders', detail: 'Work orders on council assets.', icon: '🧱', module: 'assets', perm: 'assets.view', nav: 'assets', tab: 'workorders', defaultOn: true },
  { key: 'asset_register', label: 'Asset lookup', detail: 'Find an asset and see its condition and history.', icon: '🏗', module: 'assets', perm: 'assets.view', nav: 'assets', tab: 'register', defaultOn: false },
  { key: 'approvals', label: 'My approvals', detail: 'Requests waiting for your decision.', icon: '✅', module: 'people', perm: 'approvals.view', nav: 'approvals', defaultOn: true },
  { key: 'my_workspace', label: 'My timesheets and leave', detail: 'Your timesheet, leave and payslips.', icon: '🕒', module: null, perm: null, nav: 'myworkspace', defaultOn: true },
  { key: 'property_lookup', label: 'Property lookup', detail: 'Find a property and its details.', icon: '🏠', module: 'property', perm: 'property.view', nav: 'properties', defaultOn: true },
  { key: 'customer_lookup', label: 'Customer lookup', detail: 'Find a customer and their contact details.', icon: '👤', module: 'customers', perm: 'customers.view', nav: 'customers', defaultOn: false },
  { key: 'knowledge', label: 'Knowledge base', detail: 'Council procedures and answers, to read on site.', icon: '📖', module: 'kb', perm: 'kb.view', nav: 'kb', tab: 'articles', defaultOn: false },
];

@Controller('api/staff-mobile')
export class StaffMobileController {
  constructor(private readonly tenant: TenantService, private readonly modules: ModulesService) {}

  private async switches(council: string): Promise<Map<string, { enabled: boolean | null; order: number | null }>> {
    const rows = await this.tenant.query<any>(council, `SELECT module_key, is_enabled, sort_order FROM property.staff_mobile_module`).catch(() => [] as any[]);
    return new Map(rows.map((r: any) => [r.module_key, { enabled: r.is_enabled == null ? null : !!r.is_enabled, order: r.sort_order == null ? null : Number(r.sort_order) }]));
  }
  private on(sw: Map<string, { enabled: boolean | null; order: number | null }>, f: MobileFeature) {
    const v = sw.get(f.key)?.enabled; return v == null ? f.defaultOn : v;
  }
  /** The council's order (Administration, Modules): the order set there, then the catalogue's. */
  private councilOrder(sw: Map<string, { enabled: boolean | null; order: number | null }>): MobileFeature[] {
    return STAFF_MOBILE_FEATURES.map((f, i) => ({ f, k: sw.get(f.key)?.order ?? 1000 + i })).sort((a, b) => a.k - b.k).map((x) => x.f);
  }

  /** What this officer's phone offers, in their own order if they arranged one, else the council's. */
  @Get('me')
  async me(@Council() council: string, @ActingUser() user: string | null, @Perms() perms: string[]) {
    const sw = await this.switches(council);
    const offered: MobileFeature[] = [];
    for (const f of this.councilOrder(sw)) {
      if (!this.on(sw, f)) continue;
      if (f.module && !(await this.modules.staffOn(council, f.module))) continue;
      if (f.perm && !hasPermission(perms, f.perm)) continue;
      offered.push(f);
    }
    const mine: string[] = user ? ((await this.tenant.query<any>(council, `SELECT tile_keys FROM property.staff_mobile_user_order WHERE user_id::text=$1`, [user]).catch(() => [] as any[]))[0]?.tile_keys || []) : [];
    /* The officer's arrangement first; a tile switched on since they arranged
       theirs takes its council place after them, so nothing new is hidden. */
    const ordered = mine.length ? [...mine.map((k) => offered.find((f) => f.key === k)).filter(Boolean) as MobileFeature[], ...offered.filter((f) => !mine.includes(f.key))] : offered;
    return { features: ordered.map((f) => ({ key: f.key, label: f.label, detail: f.detail, icon: f.icon, nav: f.nav, tab: f.tab || null })), arranged: mine.length > 0 };
  }

  /** The officer's own order, from dragging the tiles on their phone. */
  @Put('my-order')
  async saveMine(@Council() council: string, @ActingUser() user: string | null, @Body() b: any) {
    if (!user) throw new BadRequestException('Sign in first.');
    const keys = Array.isArray(b?.keys) ? b.keys.map(String).filter((k: string) => STAFF_MOBILE_FEATURES.some((f) => f.key === k)) : null;
    if (!keys) throw new BadRequestException('Send the tiles in order as { keys: [...] }.');
    await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.staff_mobile_user_order (user_id, tile_keys, updated_at) VALUES ($1,$2,now())
      ON CONFLICT (user_id) DO UPDATE SET tile_keys=EXCLUDED.tile_keys, updated_at=now()`, [user, [...new Set(keys)]]));
    return { saved: true };
  }
  /** Back to the council's order. */
  @Delete('my-order')
  async resetMine(@Council() council: string, @ActingUser() user: string | null) {
    if (user) await this.tenant.withUser(council, user, (c) => c.query(`DELETE FROM property.staff_mobile_user_order WHERE user_id::text=$1`, [user]));
    return { reset: true };
  }

  /** The council's switches and order, for Administration, Modules. */
  @Get('modules') @RequirePermission('admin.config')
  async list(@Council() council: string) {
    const sw = await this.switches(council);
    const res: any[] = [];
    let i = 0;
    for (const f of this.councilOrder(sw)) {
      res.push({ key: f.key, label: f.label, detail: f.detail, icon: f.icon, position: ++i, enabled: this.on(sw, f), staffModuleOn: f.module ? await this.modules.staffOn(council, f.module) : true, staffModule: f.module ? this.modules.staffLabel(f.module) : null, permission: f.perm });
    }
    return res;
  }

  @Put('modules') @RequirePermission('admin.config')
  async save(@Council() council: string, @ActingUser() user: string | null, @Body() b: any) {
    const map = b?.enabled && typeof b.enabled === 'object' ? b.enabled : null;
    const order: string[] | null = Array.isArray(b?.order) ? b.order.map(String) : null;
    if (!map && !order) throw new BadRequestException('Send the switches as { enabled: { key: true or false } } or the order as { order: [keys] }.');
    const sw = await this.switches(council);
    await this.tenant.withUser(council, user, async (c) => {
      for (const f of STAFF_MOBILE_FEATURES) {
        const pos = order ? order.indexOf(f.key) : -1;
        const en = map && typeof map[f.key] === 'boolean' ? map[f.key] : null;
        if (en == null && pos < 0) continue;
        await c.query(`INSERT INTO property.staff_mobile_module (module_key, is_enabled, sort_order, updated_by, updated_at) VALUES ($1,$2,$3,$4,now())
                       ON CONFLICT (module_key) DO UPDATE SET is_enabled=COALESCE($5, property.staff_mobile_module.is_enabled), sort_order=COALESCE($3, property.staff_mobile_module.sort_order), updated_by=EXCLUDED.updated_by, updated_at=now()`,
          [f.key, en ?? this.on(sw, f), pos >= 0 ? pos + 1 : null, user, en]);
      }
    });
    return this.list(council);
  }
}

@Module({ controllers: [StaffMobileController] })
export class StaffMobileModule {}

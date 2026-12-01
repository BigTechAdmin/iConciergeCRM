import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { EmailService } from '../email/email.service';
import { PlantService } from '../plant/plant.service';
import { assertConfiguredUrl, fetchWithTimeout } from '../common/http-client';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';
import { secrets } from '../identity/secret-store';
import { FLEET_KEY_SECRET } from './fleet-secret';

/* =============================================================================
 * FLEET: DRIVERS, MAINTENANCE BLOCKS, KEY CABINETS AND OUTLOOK (build 43, BKG-08)
 *
 * Built on the pool vehicle bookings of migration 0433, which any member of
 * staff makes from My Workspace. This adds what a fleet officer needs before a
 * vehicle leaves the depot:
 *
 *   DRIVERS     a register of who may drive: the licence (verified by the fleet
 *               officer, or read from the council's own Driver Licences register
 *               where it issues licences), its classes and expiry, and the
 *               induction. When the council switches eligibility on, a booking
 *               by somebody who is not a current, inducted driver with the right
 *               class is refused with the reason.
 *   MAINTENANCE a vehicle in the workshop, or with a service overdue or falling
 *               due before the booking ends, cannot be booked (the service
 *               regimes of Plant and Fleet decide it).
 *   KEYS        a generic connector to an electronic key cabinet service. On a
 *               booking the driver's PIN or card is authorised for that
 *               vehicle's key for the booking window; key out and key in events
 *               are read back onto the booking; a late return is flagged. Off
 *               until configured, and then the fleet officer records "key
 *               issued" and "key returned" by hand.
 *   OUTLOOK     the booking written to the booker's Exchange calendar, and to the
 *               vehicle's resource mailbox where it has one.
 * ===========================================================================*/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const txt = (v: any, n = 200): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, n) : null; };
const ymd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? v.toISOString().slice(0, 10) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
/* A heavier class covers the lighter ones (NSW licence classes): an HR licence
   holder may drive an MR, LR or C vehicle; R (motorcycle) stands alone. */
const COVERS: Record<string, string[]> = { C: ['C'], LR: ['LR', 'C'], MR: ['MR', 'LR', 'C'], HR: ['HR', 'MR', 'LR', 'C'], HC: ['HC', 'HR', 'MR', 'LR', 'C'], MC: ['MC', 'HC', 'HR', 'MR', 'LR', 'C'], R: ['R'] };
export const LICENCE_CLASSES = Object.keys(COVERS);
const covers = (held: string[], need: string) => held.some((h) => (COVERS[String(h).toUpperCase()] || [String(h).toUpperCase()]).includes(String(need || 'C').toUpperCase()));

@Injectable()
export class FleetService implements OnModuleInit {
  private readonly log = new Logger('Fleet');
  constructor(private readonly tenant: TenantService, private readonly plant: PlantService, private readonly email: EmailService,
              @Optional() private readonly maintenance?: MaintenanceService) {}

  onModuleInit() {
    this.maintenance?.onCouncilTick('fleet.keys', async (council) => { await this.tick(council); });
  }

  // ---------------------------------------------------------------- settings
  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.fleet_settings WHERE id=1`);
    return s || {};
  }
  async publicSettings(council: string) {
    const s = await this.settings(council);
    return {
      eligibilityRequired: !!s.eligibility_required, inductionRequired: !!s.induction_required, maintenanceBlocks: s.maintenance_blocks === true,
      keyCabinetEnabled: !!s.key_cabinet_enabled, keyProvider: s.key_provider || 'generic', keyBaseUrl: s.key_base_url || '', keySite: s.key_site || '',
      keySecretSet: !!s.key_secret, lateGraceMinutes: Number(s.late_grace_minutes ?? 15), outlookEnabled: !!s.outlook_enabled,
      keyMode: s.key_cabinet_enabled ? 'Key cabinet connected: keys are authorised and key events read back automatically.' : 'Key cabinet off: the fleet officer records key issued and key returned by hand.',
      licenceClasses: LICENCE_CLASSES,
    };
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    const sets: string[] = []; const vals: any[] = [];
    const set = (col: string, v: any) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
    for (const [k, col] of [['eligibilityRequired', 'eligibility_required'], ['inductionRequired', 'induction_required'], ['maintenanceBlocks', 'maintenance_blocks'], ['keyCabinetEnabled', 'key_cabinet_enabled'], ['outlookEnabled', 'outlook_enabled']] as const) {
      if (typeof dto?.[k] === 'boolean') set(col, dto[k]);
    }
    if (dto?.keyProvider !== undefined) { if (!['generic', 'keywatcher', 'traka'].includes(dto.keyProvider)) throw new BadRequestException('Choose the key cabinet: generic, KeyWatcher or Traka.'); set('key_provider', dto.keyProvider); }
    if (dto?.keyBaseUrl !== undefined) {
      const u = txt(dto.keyBaseUrl, 300);
      if (u) await assertConfiguredUrl(u, 'key cabinet service', { requireHttps: true, when: 'saving' });
      set('key_base_url', u);
    }
    if (dto?.keySite !== undefined) set('key_site', txt(dto.keySite, 80));
    if (dto?.lateGraceMinutes !== undefined) { const n = Math.round(Number(dto.lateGraceMinutes)); if (!(n >= 0 && n <= 1440)) throw new BadRequestException('Give the grace period in minutes, up to a day.'); set('late_grace_minutes', n); }
    if (dto?.keySecret) set('key_secret', await secrets.seal(this.tenant, council, FLEET_KEY_SECRET(council), String(dto.keySecret).slice(0, 2000)));
    const cur = await this.settings(council);
    const enabling = dto?.keyCabinetEnabled === true;
    if (enabling && !(txt(dto?.keyBaseUrl) || cur.key_base_url)) throw new BadRequestException('Give the key cabinet service address before switching it on.');
    if (enabling && !(dto?.keySecret || cur.key_secret)) throw new BadRequestException('Give the key cabinet service key before switching it on.');
    if (sets.length) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.fleet_settings SET ${sets.join(', ')}, updated_at=now() WHERE id=1`, vals));
    return this.publicSettings(council);
  }

  // ---------------------------------------------------------------- drivers
  async drivers(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT d.*, e.employee_number, trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS name, e.app_user_id,
              l.licence_number AS dl_number, l.status AS dl_status, l.expires_on AS dl_expires,
              (SELECT array_agg(c.class_code ORDER BY c.class_code) FROM property.dl_licence_class c WHERE c.licence_id=l.id AND c.removed_on IS NULL) AS dl_classes,
              v.display_name AS verified_by_name
         FROM property.fleet_driver d JOIN property.employee e ON e.id=d.employee_id
         LEFT JOIN property.dl_licence l ON l.id=d.dl_licence_id LEFT JOIN platform.app_user v ON v.id=d.verified_by
        ORDER BY e.last_name, e.first_name`);
    return rows.map((r) => this.driverShape(r));
  }
  private driverShape(r: any) {
    const fromRegister = !!r.dl_licence_id;
    const classes: string[] = fromRegister ? (r.dl_classes || []) : (r.licence_classes || []);
    const expires = fromRegister ? ymd(r.dl_expires) : ymd(r.licence_expires);
    const today = new Date().toISOString().slice(0, 10);
    const problems: string[] = [];
    if (fromRegister) { if (r.dl_status !== 'current') problems.push(`The licence is ${r.dl_status} in Driver Licences.`); }
    else if (!r.licence_number || !r.verified_at) problems.push('The licence has not been sighted and verified.');
    if (!expires || expires < today) problems.push(expires ? `The licence expired on ${expires}.` : 'No licence expiry is recorded.');
    return {
      id: r.id, employeeId: r.employee_id, employeeNumber: r.employee_number, name: r.name, appUserId: r.app_user_id,
      licenceNumber: fromRegister ? r.dl_number : r.licence_number, licenceClasses: classes, licenceExpires: expires,
      source: fromRegister ? 'Driver Licences register' : 'Verified by the fleet officer', dlLicenceId: r.dl_licence_id,
      verifiedAt: r.verified_at, verifiedBy: r.verified_by_name || null, inductionCompletedOn: ymd(r.induction_completed_on),
      keyCredentialSet: !!r.key_credential, notes: r.notes, current: problems.length === 0, problems,
    };
  }
  async saveDriver(council: string, user: string | null, dto: any) {
    if (!UUID.test(String(dto?.employeeId || ''))) throw new BadRequestException('Choose the member of staff.');
    const classes = (Array.isArray(dto?.licenceClasses) ? dto.licenceClasses : String(dto?.licenceClasses || '').split(/[\s,]+/)).map((x: any) => String(x).trim().toUpperCase()).filter(Boolean);
    const bad = classes.filter((c: string) => !COVERS[c]);
    if (bad.length) throw new BadRequestException(`${bad.join(', ')} is not a licence class. The classes are ${LICENCE_CLASSES.join(', ')}.`);
    const dl = dto?.dlLicenceId ? String(dto.dlLicenceId) : null;
    if (dl && !UUID.test(dl)) throw new BadRequestException('That Driver Licences record was not found.');
    if (dl && !(await this.tenant.query(council, `SELECT 1 FROM property.dl_licence WHERE id=$1`, [dl])).length) throw new BadRequestException('That Driver Licences record was not found.');
    const verify = dto?.verify === true;
    const id = await this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.fleet_driver (employee_id, licence_number, licence_classes, licence_expires, dl_licence_id, verified_by, verified_at, induction_completed_on, key_credential, notes)
         VALUES ($1,$2,$3,$4,$5,CASE WHEN $6 THEN $7::uuid END,CASE WHEN $6 THEN now() END,$8,$9,$10)
         ON CONFLICT (employee_id) DO UPDATE SET licence_number=EXCLUDED.licence_number, licence_classes=EXCLUDED.licence_classes, licence_expires=EXCLUDED.licence_expires,
           dl_licence_id=EXCLUDED.dl_licence_id, verified_by=CASE WHEN $6 THEN $7::uuid ELSE property.fleet_driver.verified_by END,
           verified_at=CASE WHEN $6 THEN now() WHEN property.fleet_driver.licence_number IS DISTINCT FROM EXCLUDED.licence_number THEN NULL ELSE property.fleet_driver.verified_at END,
           induction_completed_on=EXCLUDED.induction_completed_on, key_credential=COALESCE(EXCLUDED.key_credential, property.fleet_driver.key_credential), notes=EXCLUDED.notes
         RETURNING id`,
        [dto.employeeId, txt(dto?.licenceNumber, 40), classes, ymd(dto?.licenceExpires), dl, verify, user, ymd(dto?.inductionCompletedOn), txt(dto?.keyCredential, 60), txt(dto?.notes, 1000)]);
      return r.rows[0].id;
    });
    return (await this.drivers(council)).find((d) => d.id === id);
  }
  async employees(council: string) {
    return this.tenant.query(council, `SELECT e.id, e.employee_number AS "employeeNumber", trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS name
      FROM property.employee e WHERE e.status <> 'terminated' ORDER BY e.last_name, e.first_name LIMIT 2000`);
  }

  // ---------------------------------------------------------------- the checks at booking
  /** Why this vehicle cannot be booked for this time, in words; empty when it can. */
  async vehicleBlock(council: string, plantId: string, toIso: string): Promise<string | null> {
    const s = await this.settings(council);
    const [p] = await this.tenant.query<any>(council, `SELECT plant_number, status FROM property.plant WHERE id=$1`, [plantId]);
    if (!p) return null;
    /* Off until the fleet officer switches it on, so a council that does nothing books exactly as before. */
    if (s.maintenance_blocks !== true) return null;
    if (p.status === 'workshop') return `${p.plant_number} is in the workshop.`;
    const due: any = await this.plant.serviceDue(council, { plantId }).catch(() => null);
    const items: any[] = due?.regimes || [];
    const until = String(toIso).slice(0, 10);
    for (const r of items) {
      if (r.overdue) return `${p.plant_number} is overdue for its ${r.name} service.`;
      if (r.dueDate && r.dueDate <= until) return `${p.plant_number} is due for its ${r.name} service on ${r.dueDate}, before the booking ends.`;
    }
    return null;
  }

  /** Whether the person booking may drive this vehicle, with every reason they may not. */
  async driverCheck(council: string, user: string | null, plantId: string, toIso: string): Promise<{ eligible: boolean; reasons: string[]; checked: boolean }> {
    const s = await this.settings(council);
    if (!s.eligibility_required) return { eligible: true, reasons: [], checked: false };
    const [p] = await this.tenant.query<any>(council, `SELECT plant_number, licence_class_required FROM property.plant WHERE id=$1`, [plantId]);
    const [row] = await this.tenant.query<any>(council,
      `SELECT d.*, e.employee_number, e.first_name AS name, e.app_user_id, l.licence_number AS dl_number, l.status AS dl_status, l.expires_on AS dl_expires,
              (SELECT array_agg(c.class_code) FROM property.dl_licence_class c WHERE c.licence_id=l.id AND c.removed_on IS NULL) AS dl_classes
         FROM property.employee e JOIN property.fleet_driver d ON d.employee_id=e.id LEFT JOIN property.dl_licence l ON l.id=d.dl_licence_id
        WHERE e.app_user_id=$1 AND e.status <> 'terminated' LIMIT 1`, [user]);
    if (!row) return { eligible: false, checked: true, reasons: ['You are not on the council\'s register of drivers. Ask the fleet officer to record and verify your licence.'] };
    const d = this.driverShape(row);
    const reasons = [...d.problems];
    if (d.licenceExpires && d.licenceExpires < String(toIso).slice(0, 10) && !reasons.some((x) => /expired/.test(x))) reasons.push(`Your licence expires on ${d.licenceExpires}, before the booking ends.`);
    const need = p?.licence_class_required || 'C';
    if (!covers(d.licenceClasses, need)) reasons.push(`${p?.plant_number || 'This vehicle'} needs a ${need} licence; yours covers ${d.licenceClasses.join(', ') || 'no class'}.`);
    if (s.induction_required && !d.inductionCompletedOn) reasons.push('You have not completed the fleet induction.');
    return { eligible: reasons.length === 0, reasons, checked: true };
  }

  // ---------------------------------------------------------------- after a booking is made or ended
  async afterBooked(council: string, bookingId: string) {
    await this.authoriseKey(council, bookingId).catch((e) => this.log.warn(`key ${bookingId}: ${e?.message || e}`));
    await this.syncCalendar(council, bookingId).catch((e) => this.log.warn(`calendar ${bookingId}: ${e?.message || e}`));
  }
  async afterCancelled(council: string, bookingId: string) {
    await this.revokeKey(council, bookingId).catch((e) => this.log.warn(`key ${bookingId}: ${e?.message || e}`));
    await this.syncCalendar(council, bookingId).catch((e) => this.log.warn(`calendar ${bookingId}: ${e?.message || e}`));
  }

  private async booking(council: string, id: string) {
    const [b] = await this.tenant.query<any>(council,
      `SELECT b.*, p.plant_number, p.name AS vehicle, p.registration, p.depot, p.key_id, p.exchange_mailbox, u.email AS booker_email, u.display_name AS booker,
              d.key_credential
         FROM property.pool_vehicle_booking b JOIN property.plant p ON p.id=b.plant_id LEFT JOIN platform.app_user u ON u.id=b.booked_by
         LEFT JOIN property.employee e ON e.app_user_id=b.booked_by AND e.status <> 'terminated' LEFT JOIN property.fleet_driver d ON d.employee_id=e.id
        WHERE b.id=$1`, [id]);
    if (!b) throw new NotFoundException('That booking was not found.');
    return b;
  }
  private async keyEvent(council: string, bookingId: string, event: string, source: string, detail: string | null, user: string | null = null, at?: string | null) {
    await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.fleet_key_event (booking_id, event, source, at, detail, created_by) VALUES ($1,$2,$3,COALESCE($4::timestamptz, now()),$5,$6)`,
      [bookingId, event, source, at || null, detail ? detail.slice(0, 500) : null, user]));
  }

  private async keyFetch(council: string, method: string, path: string, body?: any) {
    const s = await this.settings(council);
    const base = String(s.key_base_url || '').replace(/\/+$/, '');
    if (!base) throw new Error('The key cabinet service address is not set.');
    await assertConfiguredUrl(base, 'key cabinet service', { requireHttps: true, when: 'sending' });
    await secrets.ensureMigrated(this.tenant, council).catch(() => 'legacy' as const);
    const secret = await secrets.readOrNull(this.tenant, council, FLEET_KEY_SECRET(council), s.key_secret);
    if (!secret) throw new Error('The key cabinet service key is not set.');
    const res = await fetchWithTimeout(`${base}${path}`, { method, headers: { Authorization: `Bearer ${secret}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, timeoutMs: 15000 } as any);
    const t = await res.text().catch(() => '');
    let json: any = null; try { json = t ? JSON.parse(t) : null; } catch { json = null; }
    if (res.status >= 300) throw new Error(`The key cabinet service answered ${res.status}${json?.message ? `: ${String(json.message).slice(0, 160)}` : ''}`);
    return json;
  }

  async authoriseKey(council: string, bookingId: string) {
    const s = await this.settings(council);
    if (!s.key_cabinet_enabled) return;
    const b = await this.booking(council, bookingId);
    if (b.status !== 'booked' || b.key_status === 'authorised') return;
    const gate = await outboundGateFor(council, 'key-cabinet', s.key_base_url);
    if (!gate.allowed) { await recordWithheld(council, gate, { target: s.key_base_url, summary: `authorise key for ${b.booking_number}` }); await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.pool_vehicle_booking SET key_error=$2 WHERE id=$1`, [bookingId, `Not sent: ${gate.reason}`])); return; }
    try {
      if (!b.key_id) throw new Error(`${b.plant_number} has no key number for the cabinet.`);
      if (!b.key_credential) throw new Error('The driver has no PIN or card number recorded on the register of drivers.');
      const r = await this.keyFetch(council, 'POST', '/authorisations', { reference: b.booking_number, site: s.key_site || null, keyId: b.key_id, credential: b.key_credential,
        holder: b.booker || null, from: new Date(b.starts_at).toISOString(), to: new Date(b.ends_at).toISOString() });
      await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.pool_vehicle_booking SET key_status='authorised', key_authorisation_ref=$2, key_authorised_at=now(), key_error=NULL WHERE id=$1`, [bookingId, String(r?.id || r?.authorisationId || b.booking_number).slice(0, 120)]));
      await this.keyEvent(council, bookingId, 'authorised', 'system', `Key ${b.key_id} authorised for the booking window`);
    } catch (e: any) {
      await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.pool_vehicle_booking SET key_status='failed', key_error=$2 WHERE id=$1`, [bookingId, String(e?.message || e).slice(0, 300)]));
      await this.keyEvent(council, bookingId, 'failed', 'system', String(e?.message || e));
    }
  }
  async revokeKey(council: string, bookingId: string) {
    const s = await this.settings(council);
    const b = await this.booking(council, bookingId);
    if (!s.key_cabinet_enabled || b.key_status !== 'authorised' || !b.key_authorisation_ref) return;
    const gate = await outboundGateFor(council, 'key-cabinet', s.key_base_url);
    if (!gate.allowed) { await recordWithheld(council, gate, { target: s.key_base_url, summary: `revoke key for ${b.booking_number}` }); return; }
    try {
      await this.keyFetch(council, 'DELETE', `/authorisations/${encodeURIComponent(b.key_authorisation_ref)}`);
      await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.pool_vehicle_booking SET key_status='revoked' WHERE id=$1`, [bookingId]));
      await this.keyEvent(council, bookingId, 'revoked', 'system', 'Booking cancelled; key authorisation withdrawn');
    } catch (e: any) { await this.keyEvent(council, bookingId, 'failed', 'system', `Could not withdraw the authorisation: ${e?.message || e}`); }
  }

  /** Read key out and key in events from the cabinet service onto their bookings. */
  async pollKeys(council: string): Promise<{ read: number; applied: number }> {
    const s = await this.settings(council);
    if (!s.key_cabinet_enabled) return { read: 0, applied: 0 };
    const gate = await outboundGateFor(council, 'key-cabinet', s.key_base_url);
    if (!gate.allowed) return { read: 0, applied: 0 };
    const [{ since }] = await this.tenant.query<any>(council, `SELECT COALESCE(max(at) FILTER (WHERE source='cabinet'), now() - interval '2 days') AS since FROM property.fleet_key_event`);
    const r = await this.keyFetch(council, 'GET', `/events?since=${encodeURIComponent(new Date(since).toISOString())}`);
    const events: any[] = Array.isArray(r) ? r : (r?.events || r?.value || []);
    let applied = 0;
    for (const ev of events) {
      const kind = String(ev?.event || ev?.type || '').toLowerCase();
      if (!['out', 'in'].includes(kind)) continue;
      const [b] = await this.tenant.query<any>(council, `SELECT id, key_status FROM property.pool_vehicle_booking WHERE booking_number=$1 OR key_authorisation_ref=$2 LIMIT 1`, [String(ev?.reference || ''), String(ev?.authorisationId || ev?.id || '')]);
      if (!b) continue;
      const at = ev?.at && !Number.isNaN(Date.parse(ev.at)) ? new Date(ev.at).toISOString() : new Date().toISOString();
      if ((await this.tenant.query(council, `SELECT 1 FROM property.fleet_key_event WHERE booking_id=$1 AND event=$2 AND source='cabinet' AND at=$3::timestamptz`, [b.id, kind, at])).length) continue;
      await this.applyKey(council, b.id, kind as 'out' | 'in', 'cabinet', at, null, ev?.keyId ? `Key ${ev.keyId}` : null);
      applied++;
    }
    return { read: events.length, applied };
  }

  private async applyKey(council: string, bookingId: string, kind: 'out' | 'in', source: 'cabinet' | 'manual', at: string, user: string | null, detail: string | null) {
    if (kind === 'out') await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.pool_vehicle_booking SET key_status='out', key_out_at=$2 WHERE id=$1`, [bookingId, at]));
    else await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.pool_vehicle_booking SET key_status='returned', key_in_at=$2,
                     key_late = key_late OR ($2::timestamptz > ends_at + make_interval(mins => (SELECT late_grace_minutes FROM property.fleet_settings WHERE id=1))) WHERE id=$1`, [bookingId, at]));
    await this.keyEvent(council, bookingId, kind, source, detail || (kind === 'out' ? 'Key taken from the cabinet' : 'Key returned to the cabinet'), user, at);
  }

  /** The manual step when there is no cabinet: the fleet officer issues and takes back the key. */
  async manualKey(council: string, user: string | null, bookingId: string, action: string) {
    const b = await this.booking(council, bookingId);
    if (!['issued', 'returned'].includes(action)) throw new BadRequestException('Record the key as issued or returned.');
    if (['cancelled'].includes(b.status)) throw new BadRequestException('That booking was cancelled.');
    if (action === 'issued' && ['out'].includes(b.key_status)) throw new BadRequestException('The key is already out.');
    if (action === 'returned' && b.key_status !== 'out') throw new BadRequestException('The key was not recorded as issued.');
    await this.applyKey(council, bookingId, action === 'issued' ? 'out' : 'in', 'manual', new Date().toISOString(), user, action === 'issued' ? 'Key handed to the driver by the fleet officer' : 'Key handed back to the fleet officer');
    return this.keyLog(council, bookingId);
  }

  async keyLog(council: string, bookingId: string) {
    const b = await this.booking(council, bookingId);
    const events = await this.tenant.query(council, `SELECT k.event, k.source, k.at, k.detail, u.display_name AS "by" FROM property.fleet_key_event k LEFT JOIN platform.app_user u ON u.id=k.created_by WHERE k.booking_id=$1 ORDER BY k.at`, [bookingId]);
    return { bookingId, bookingNumber: b.booking_number, keyStatus: b.key_status, keyLate: b.key_late, keyError: b.key_error, keyOutAt: b.key_out_at, keyInAt: b.key_in_at,
      calendarEventId: b.calendar_event_id, resourceEventId: b.resource_event_id, calendarError: b.calendar_error, events };
  }

  /** A key out past the end of its booking (and the grace period) is flagged, once, and the booker and fleet officers told. */
  async flagLate(council: string): Promise<number> {
    const late = await this.tenant.withUser(council, null, async (c) => (await c.query(
      `UPDATE property.pool_vehicle_booking b SET key_late=true
        WHERE NOT b.key_late AND (b.key_status='out' OR b.status='out')
          AND b.ends_at + make_interval(mins => (SELECT late_grace_minutes FROM property.fleet_settings WHERE id=1)) < now()
       RETURNING b.id, b.booking_number, b.booked_by`)).rows as any[]);
    for (const b of late) {
      await this.keyEvent(council, b.id, 'late', 'system', 'Not returned by the end of the booking');
      if (b.booked_by) await this.tenant.query(council, `INSERT INTO property.staff_notification (user_id, kind, title, body, link_kind, link_id) VALUES ($1,'fleet','Pool vehicle overdue',$2,'pool_booking',$3)`,
        [b.booked_by, `${b.booking_number} was due back. Return the vehicle and its key, or tell the fleet officer.`, b.id]).catch(() => undefined);
    }
    return late.length;
  }

  async tick(council: string) {
    await this.pollKeys(council).catch((e) => this.log.warn(`poll ${council}: ${e?.message || e}`));
    await this.flagLate(council).catch(() => undefined);
  }

  // ---------------------------------------------------------------- Outlook
  async syncCalendar(council: string, bookingId: string) {
    const s = await this.settings(council);
    if (!s.outlook_enabled) return;
    const b = await this.booking(council, bookingId);
    const gate = await outboundGateFor(council, 'm365', b.booker_email || null);
    if (!gate.allowed) { await recordWithheld(council, gate, { target: b.booker_email, summary: `calendar ${b.booking_number}` }); await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.pool_vehicle_booking SET calendar_error=$2 WHERE id=$1`, [bookingId, `Not sent: ${gate.reason}`])); return; }
    const live = ['booked', 'out'].includes(b.status);
    const event = { subject: `Pool vehicle ${b.plant_number}${b.registration ? ` (${b.registration})` : ''}: ${b.purpose || 'booking'}`.slice(0, 250),
      body: { contentType: 'text', content: `Booking ${b.booking_number}. Collect from ${b.depot || 'the depot'}.${b.destination ? ` Destination: ${b.destination}.` : ''}` },
      start: { dateTime: new Date(b.starts_at).toISOString().replace('Z', ''), timeZone: 'UTC' }, end: { dateTime: new Date(b.ends_at).toISOString().replace('Z', ''), timeZone: 'UTC' },
      location: { displayName: b.depot || b.plant_number }, showAs: 'busy', isReminderOn: true, reminderMinutesBeforeStart: 30 };
    const errors: string[] = [];
    const one = async (mailbox: string | null, current: string | null): Promise<string | null> => {
      if (!mailbox) return current;
      const base = `/users/${encodeURIComponent(mailbox)}/events`;
      if (!live) { if (current) { const r = await this.email.graphFetch(council, 'DELETE', `${base}/${encodeURIComponent(current)}`); if (r.status >= 300 && r.status !== 404) errors.push(`${mailbox}: ${r.status}`); } return null; }
      const r = current ? await this.email.graphFetch(council, 'PATCH', `${base}/${encodeURIComponent(current)}`, event) : await this.email.graphFetch(council, 'POST', base, event);
      if (r.status < 300) return r.json?.id || current;
      errors.push(`${mailbox}: Microsoft Graph answered ${r.status}`);
      return current;
    };
    const ev = await one(b.booker_email || null, b.calendar_event_id).catch((e) => { errors.push(String(e?.message || e)); return b.calendar_event_id; });
    const rv = await one(b.exchange_mailbox || null, b.resource_event_id).catch((e) => { errors.push(String(e?.message || e)); return b.resource_event_id; });
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.pool_vehicle_booking SET calendar_event_id=$2, resource_event_id=$3, calendar_error=$4, calendar_synced_at=now() WHERE id=$1`,
      [bookingId, ev, rv, errors.length ? errors.join('; ').slice(0, 300) : null]));
  }

  async setVehicle(council: string, user: string | null, plantId: string, dto: any) {
    const cls = dto?.licenceClassRequired !== undefined ? String(dto.licenceClassRequired || 'C').toUpperCase() : undefined;
    if (cls && !COVERS[cls]) throw new BadRequestException(`The licence class is one of ${LICENCE_CLASSES.join(', ')}.`);
    const mb = dto?.exchangeMailbox !== undefined ? txt(dto.exchangeMailbox, 200) : undefined;
    if (mb && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mb)) throw new BadRequestException('Give the resource mailbox as an email address.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.plant SET licence_class_required=COALESCE($2, licence_class_required), key_id=CASE WHEN $3::boolean THEN $4 ELSE key_id END,
              exchange_mailbox=CASE WHEN $5::boolean THEN $6 ELSE exchange_mailbox END WHERE id=$1 RETURNING id`,
      [plantId, cls ?? null, dto?.keyId !== undefined, txt(dto?.keyId, 60), mb !== undefined, mb ?? null]));
    if (!r.rowCount) throw new NotFoundException('That plant item is not there.');
    return this.vehicles(council).then((v) => v.find((x: any) => x.id === plantId));
  }
  async vehicles(council: string) {
    return this.tenant.query(council, `SELECT id, plant_number AS "plantNumber", name, registration, status, licence_class_required AS "licenceClassRequired", key_id AS "keyId", exchange_mailbox AS "exchangeMailbox"
      FROM property.plant WHERE is_pool_vehicle AND status NOT IN ('decommissioned','disposed') ORDER BY plant_number`);
  }

  async testCabinet(council: string) {
    const s = await this.settings(council);
    if (!s.key_cabinet_enabled) return { ok: false, mode: 'manual', message: 'The key cabinet connection is off. The fleet officer records key issued and key returned by hand.' };
    const gate = await outboundGateFor(council, 'key-cabinet', s.key_base_url);
    if (!gate.allowed) return { ok: false, mode: 'cabinet', message: gate.reason };
    try { await this.keyFetch(council, 'GET', `/events?since=${encodeURIComponent(new Date().toISOString())}`); return { ok: true, mode: 'cabinet', message: 'The key cabinet service answered.' }; }
    catch (e: any) { return { ok: false, mode: 'cabinet', message: String(e?.message || e) }; }
  }
}

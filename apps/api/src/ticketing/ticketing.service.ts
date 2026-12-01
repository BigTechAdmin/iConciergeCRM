import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import * as QRCode from 'qrcode';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';
import { PaymentsService } from '../payments/payments.service';
import { GatewayService } from '../payments/gateway.service';
import { hostedFrom } from '../payments/hosted';
import { VenueService } from '../venue/venue.service';
import { assertConfiguredUrl, fetchWithTimeout } from '../common/http-client';
import { secrets, SECRET_SLOTS } from '../identity/secret-store';
import type { SecretRef } from '../identity/secret-vault';
import { escpos, googleSaveLink, pkcs7Detached, solidPng, zipStore } from './ticket-wallet';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * TICKETING (BR-T0 to BR-T9; migration 0439). Part of Venues and Events.
 *
 * A sale is a held order first: the seats or places are held for a few
 * minutes while it is paid, so two buyers cannot be sold the last seat, and a
 * hold not paid in time lapses by itself. Paying it raises a receivables
 * invoice (revenue and GST recognised like any council sale) and takes the
 * payment against it through the payments register, card, cash, EFTPOS or
 * cheque, so ticket money reaches the ledger by the same road as everything
 * else and a refund goes back the same way (to the card at the bank where the
 * gateway can). Each ticket then carries its own QR code.
 *
 * Residents buy in the app, scoped to their own customer record: they see only
 * their own orders, tickets and credits.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const GST = 0.1;
const iso = (v: any) => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));
const SEC = {
  apple: (c: string): SecretRef => ({ council: c, table: 'property.ticketing_settings', column: 'apple_certificate', rowKey: '1' }),
  google: (c: string): SecretRef => ({ council: c, table: 'property.ticketing_settings', column: 'google_service_account', rowKey: '1' }),
  external: (c: string): SecretRef => ({ council: c, table: 'property.ticketing_settings', column: 'external_secret', rowKey: '1' }),
};
for (const [key, label, column] of [['ticketing.apple', 'Apple Wallet pass certificate', 'apple_certificate'], ['ticketing.google', 'Google Wallet service account', 'google_service_account'], ['ticketing.external', 'Ticketing platform key', 'external_secret']] as const) {
  if (!SECRET_SLOTS.some((s) => s.key === key)) SECRET_SLOTS.push({
    key, label, table: 'property.ticketing_settings', column,
    async select(c) { const r = await c.query(`SELECT '1' AS "rowKey", ${column} AS value FROM property.ticketing_settings WHERE id=1`); return r.rows.filter((x: any) => x.value); },
    async update(c, _k, v) { await c.query(`UPDATE property.ticketing_settings SET ${column}=$1 WHERE id=1`, [v]); },
  });
}
/** The net amount whose invoice total (net plus GST rounded) is exactly `gross`. */
function netFor(gross: number) {
  const n0 = r2(gross / (1 + GST));
  for (const d of [0, 0.01, -0.01, 0.02, -0.02]) { const n = r2(n0 + d); if (r2(n + r2(n * GST)) === r2(gross)) return n; }
  return n0;
}
const pick = (o: any, path: string) => String(path || '').split('.').reduce((x: any, k) => (x == null ? undefined : x[k]), o);
export const qrText = (t: { ticket_number: string; qr_token: string }) => `LGTK1:${t.ticket_number}:${t.qr_token}`;

type Channel = 'online' | 'app' | 'phone' | 'counter' | 'door';

@Injectable()
export class TicketingService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService, private readonly payments: PaymentsService,
              private readonly gateway: GatewayService, private readonly venue: VenueService) {}

  /* ---- Settings ---------------------------------------------------------------- */
  private async cfg(council: string) { return (await this.tenant.query<any>(council, `SELECT * FROM property.ticketing_settings WHERE id=1`))[0] || {}; }

  async settings(council: string) {
    const s = await this.cfg(council);
    return {
      enabled: !!s.enabled, revenueAccountCode: s.revenue_account_code || '', holdMinutes: s.hold_minutes, maxPerOrder: s.max_per_order,
      applePassTypeId: s.apple_pass_type_id || '', appleTeamId: s.apple_team_id || '', appleReady: !!(s.apple_certificate && s.apple_pass_type_id && s.apple_team_id),
      googleIssuerId: s.google_issuer_id || '', googleReady: !!(s.google_service_account && s.google_issuer_id),
      external: { platform: s.external_platform || '', baseUrl: s.external_base_url || '', authType: s.external_auth_type, authHeader: s.external_auth_header, hasSecret: !!s.external_secret, eventsPath: s.external_events_path || '', salesPath: s.external_sales_path || '', fieldMap: s.external_field_map, lastSync: s.external_last_sync },
    };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const sets: string[] = []; const vals: any[] = [];
    const put = (col: string, v: any) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
    const has = (k: string) => Object.prototype.hasOwnProperty.call(dto || {}, k);
    if (has('enabled')) put('enabled', !!dto.enabled);
    if (has('revenueAccountCode')) put('revenue_account_code', String(dto.revenueAccountCode || '').trim() || null);
    if (has('holdMinutes')) put('hold_minutes', Math.max(2, Math.min(120, Number(dto.holdMinutes) || 15)));
    if (has('maxPerOrder')) put('max_per_order', Math.max(1, Math.min(500, Number(dto.maxPerOrder) || 20)));
    if (has('applePassTypeId')) put('apple_pass_type_id', String(dto.applePassTypeId || '').trim() || null);
    if (has('appleTeamId')) put('apple_team_id', String(dto.appleTeamId || '').trim() || null);
    if (has('appleWwdr')) put('apple_wwdr', String(dto.appleWwdr || '').trim() || null);
    if (has('appleCertificate')) {
      const pem = String(dto.appleCertificate || '');
      if (pem) { try { const c = new crypto.X509Certificate((pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/) || [''])[0]); const k = crypto.createPrivateKey((pem.match(/-----BEGIN (?:RSA |EC )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |EC )?PRIVATE KEY-----/) || [''])[0]); if (!c.checkPrivateKey(k)) throw new Error('mismatch'); } catch { throw new BadRequestException('Give the Apple pass type certificate and its private key (unencrypted) as PEM text, together.'); } }
      put('apple_certificate', pem ? await secrets.seal(this.tenant, council, SEC.apple(council), pem) : null);
    }
    if (has('googleIssuerId')) put('google_issuer_id', String(dto.googleIssuerId || '').trim() || null);
    if (has('googleServiceAccount')) {
      const j = String(dto.googleServiceAccount || '');
      if (j) { try { const o = JSON.parse(j); crypto.createPrivateKey(o.private_key); if (!o.client_email) throw new Error('x'); } catch { throw new BadRequestException('Give the Google service account key file as it was downloaded (JSON with client_email and private_key).'); } }
      put('google_service_account', j ? await secrets.seal(this.tenant, council, SEC.google(council), j) : null);
    }
    const ex = dto.external || {};
    if (ex.platform !== undefined) put('external_platform', String(ex.platform || '').trim() || null);
    if (ex.baseUrl !== undefined) { const v = String(ex.baseUrl || '').trim(); if (v) await assertConfiguredUrl(v, 'ticketing platform', { requireHttps: true, when: 'saving' }); put('external_base_url', v || null); }
    if (ex.authType !== undefined) { if (!['bearer', 'api_key', 'basic'].includes(ex.authType)) throw new BadRequestException('Authentication is a bearer token, an API key header or basic.'); put('external_auth_type', ex.authType); }
    if (ex.authHeader !== undefined) put('external_auth_header', String(ex.authHeader || 'Authorization'));
    if (ex.eventsPath !== undefined) put('external_events_path', String(ex.eventsPath || '').trim() || null);
    if (ex.salesPath !== undefined) put('external_sales_path', String(ex.salesPath || '').trim() || null);
    if (ex.fieldMap !== undefined) put('external_field_map', JSON.stringify(ex.fieldMap || {}));
    if (ex.secret !== undefined) put('external_secret', ex.secret ? await secrets.seal(this.tenant, council, SEC.external(council), String(ex.secret)) : null);
    if (sets.length) { put('updated_by', user); await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ticketing_settings SET ${sets.join(', ')}, updated_at=now() WHERE id=1`, vals)); }
    return this.settings(council);
  }

  private async assertOn(council: string) { if (!(await this.cfg(council)).enabled) throw new BadRequestException('Ticketing is not switched on for this council.'); }

  /* ---- Refund policies (BR-T4) ------------------------------------------------ */
  policies(council: string) {
    return this.tenant.query(council, `SELECT id, name, rules, admin_fee AS "adminFee", allow_credit AS "allowCredit", credit_months AS "creditMonths", is_default AS "isDefault" FROM property.ticket_refund_policy ORDER BY is_default DESC, name`);
  }
  async savePolicy(council: string, user: string | null, dto: any) {
    const name = String(dto.name || '').trim(); if (!name) throw new BadRequestException('Give the policy a name.');
    const rules = (Array.isArray(dto.rules) ? dto.rules : []).map((x: any) => ({ daysBefore: Math.max(0, Math.floor(Number(x.daysBefore))), refundPct: Number(x.refundPct) }));
    if (!rules.length || rules.some((x: any) => !Number.isFinite(x.daysBefore) || !(x.refundPct >= 0 && x.refundPct <= 100))) throw new BadRequestException('Each rule is a number of days before the event and the percentage refunded from then, 0 to 100.');
    rules.sort((a: any, b: any) => b.daysBefore - a.daysBefore);
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.isDefault) await c.query(`UPDATE property.ticket_refund_policy SET is_default=false`);
      const r = dto.id
        ? await c.query(`UPDATE property.ticket_refund_policy SET name=$2, rules=$3, admin_fee=$4, allow_credit=$5, credit_months=$6, is_default=$7 WHERE id=$1 RETURNING id`, [dto.id, name, JSON.stringify(rules), r2(dto.adminFee || 0), dto.allowCredit !== false, Number(dto.creditMonths) || 12, !!dto.isDefault])
        : await c.query(`INSERT INTO property.ticket_refund_policy (name, rules, admin_fee, allow_credit, credit_months, is_default) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [name, JSON.stringify(rules), r2(dto.adminFee || 0), dto.allowCredit !== false, Number(dto.creditMonths) || 12, !!dto.isDefault]);
      return { id: r.rows[0].id };
    });
  }

  /* ---- Seat maps (BR-T6) ------------------------------------------------------- */
  seatMaps(council: string) { return this.tenant.query(council, `SELECT m.id, m.name, m.venue_id AS "venueId", (SELECT count(*)::int FROM property.ticket_seat s WHERE s.map_id=m.id) AS seats FROM property.ticket_seat_map m ORDER BY m.name`); }
  async getSeatMap(council: string, id: string) {
    const [m] = await this.tenant.query<any>(council, `SELECT id, name, venue_id AS "venueId" FROM property.ticket_seat_map WHERE id=$1`, [id]);
    if (!m) throw new NotFoundException('That seat map is not there.');
    m.seats = await this.tenant.query(council, `SELECT id, section, row_label AS row, seat_number AS number, x, y, kind FROM property.ticket_seat WHERE map_id=$1 ORDER BY y, x`, [id]);
    return m;
  }
  /** A seat map from its rows: each row is a section, a row label and a number
   *  of seats, with the accessible and companion seats named. Laid out as a
   *  grid, one line per row, sections one after another. */
  async saveSeatMap(council: string, user: string | null, dto: any) {
    const name = String(dto.name || '').trim(); if (!name) throw new BadRequestException('Name the seat map, for example "Town hall, theatre layout".');
    const rows: any[] = Array.isArray(dto.rows) ? dto.rows : [];
    if (!rows.length) throw new BadRequestException('Give at least one row of seats.');
    return this.tenant.withUser(council, user, async (c) => {
      const id = (await c.query(`INSERT INTO property.ticket_seat_map (name, venue_id, created_by) VALUES ($1,$2,$3) RETURNING id`, [name, dto.venueId || null, user])).rows[0].id;
      let y = 0; let lastSection = '';
      for (const r of rows) {
        const section = String(r.section || 'Stalls').trim(); const row = String(r.row || '').trim(); const n = Math.floor(Number(r.seats));
        if (!row || !(n > 0 && n <= 200)) throw new BadRequestException('Each row needs a label and between 1 and 200 seats.');
        if (lastSection && section !== lastSection) y++;
        lastSection = section;
        const acc = new Set((r.accessible || []).map(Number)); const comp = new Set((r.companion || []).map(Number)); const res = new Set((r.restricted || []).map(Number));
        for (let i = 1; i <= n; i++) await c.query(`INSERT INTO property.ticket_seat (map_id, section, row_label, seat_number, x, y, kind) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [id, section, row, i, i, y, acc.has(i) ? 'accessible' : comp.has(i) ? 'companion' : res.has(i) ? 'restricted' : 'standard']);
        y++;
      }
      return { id, seats: (await c.query(`SELECT count(*)::int AS n FROM property.ticket_seat WHERE map_id=$1`, [id])).rows[0].n };
    });
  }

  /* ---- Events, types and early-bird prices (BR-T1, BR-T8) ---------------------- */
  private async releaseExpired(council: string) {
    await this.tenant.withUser(council, null, async (c) => {
      const exp = (await c.query(`UPDATE property.ticket_order SET status='expired' WHERE status='held' AND hold_expires_at < now() RETURNING id`)).rows.map((r: any) => r.id);
      if (!exp.length) return;
      await c.query(`UPDATE property.ticket SET status='cancelled' WHERE order_id = ANY($1::uuid[]) AND status='held'`, [exp]);
      await c.query(`UPDATE property.ticket_event_seat SET status='available', order_id=NULL, hold_expires_at=NULL, ticket_id=NULL WHERE order_id = ANY($1::uuid[]) AND status='held'`, [exp]);
      await c.query(`UPDATE property.ticket_season_pass SET status='cancelled' WHERE order_id = ANY($1::uuid[]) AND status='held'`, [exp]);
    });
  }

  async events(council: string, q: any = {}) {
    await this.releaseExpired(council);
    const p: any[] = []; const w: string[] = [];
    if (q.status) { p.push(q.status); w.push(`e.status=$${p.length}`); }
    return (await this.tenant.query<any>(council,
      `SELECT e.id, e.event_number AS "eventNumber", e.title, e.venue_name AS venue, e.starts_at AS "startsAt", e.status, e.capacity, e.online, (e.seat_map_id IS NOT NULL) AS seated,
              (SELECT COALESCE(sum(t.admits),0)::int FROM property.ticket t WHERE t.event_id=e.id AND t.status IN ('valid','checked_in')) AS sold,
              (SELECT COALESCE(sum(t.admits),0)::int FROM property.ticket t WHERE t.event_id=e.id AND t.status='checked_in') AS "checkedIn",
              (SELECT COALESCE(sum(t.price_paid - t.refunded_amount),0) FROM property.ticket t WHERE t.event_id=e.id AND t.status IN ('valid','checked_in','refunded','credited')) AS revenue
         FROM property.ticket_event e ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY e.starts_at DESC LIMIT 500`, p)).map((e) => ({ ...e, startsAt: iso(e.startsAt), revenue: r2(e.revenue) }));
  }

  /** The price of one ticket of a type now: the cheapest early-bird window open
   *  now with places left in it, otherwise the type's price. */
  private async priceNow(c: any, type: any) {
    const ws = (await c.query(
      `SELECT w.id, w.label, w.price, w.quantity_limit, (SELECT count(*)::int FROM property.ticket t WHERE t.window_id=w.id AND t.status IN ('held','valid','checked_in')) AS used
         FROM property.ticket_price_window w WHERE w.ticket_type_id=$1 AND now() >= w.starts_at AND now() < w.ends_at ORDER BY w.price`, [type.id])).rows;
    for (const w of ws) if (w.quantity_limit == null || w.used < w.quantity_limit) return { price: r2(w.price), windowId: w.id as string, label: w.label as string };
    return { price: r2(type.price), windowId: null as string | null, label: null as string | null };
  }

  async getEvent(council: string, id: string, opts: { resident?: boolean } = {}) {
    await this.releaseExpired(council);
    const [e] = await this.tenant.query<any>(council,
      `SELECT e.*, p.name AS policy_name, p.rules AS policy_rules, p.admin_fee, p.allow_credit FROM property.ticket_event e LEFT JOIN property.ticket_refund_policy p ON p.id = COALESCE(e.refund_policy_id, (SELECT id FROM property.ticket_refund_policy WHERE is_default LIMIT 1)) WHERE e.id=$1`, [id]);
    if (!e) throw new NotFoundException('That event is not there.');
    if (opts.resident && !(e.status === 'on_sale' && e.online)) throw new NotFoundException('That event is not on sale.');
    const types = await this.tenant.withUser(council, null, async (c) => {
      const ts = (await c.query(`SELECT t.*, (SELECT COALESCE(count(*),0)::int FROM property.ticket k WHERE k.ticket_type_id=t.id AND k.status IN ('held','valid','checked_in')) AS taken FROM property.ticket_type t WHERE t.event_id=$1 ${opts.resident ? 'AND t.is_active' : ''} ORDER BY t.sort_order, t.price DESC`, [id])).rows;
      const out: any[] = [];
      for (const t of ts) {
        const now = await this.priceNow(c, t);
        const windows = (await c.query(`SELECT id, label, price, starts_at AS "startsAt", ends_at AS "endsAt", quantity_limit AS "quantityLimit" FROM property.ticket_price_window WHERE ticket_type_id=$1 ORDER BY starts_at`, [t.id])).rows;
        out.push({ id: t.id, name: t.name, price: r2(t.price), priceNow: now.price, priceLabel: now.label, capacity: t.capacity, admits: t.admits, needsConcession: t.needs_concession, isActive: t.is_active,
          remaining: t.capacity == null ? null : Math.max(0, t.capacity - t.taken), windows: opts.resident ? undefined : windows.map((w: any) => ({ ...w, price: r2(w.price), startsAt: iso(w.startsAt), endsAt: iso(w.endsAt) })) });
      }
      return out;
    });
    const taken = Number((await this.tenant.query<any>(council, `SELECT COALESCE(sum(admits),0)::int AS n FROM property.ticket WHERE event_id=$1 AND status IN ('held','valid','checked_in')`, [id]))[0].n);
    const seats = e.seat_map_id ? (await this.tenant.query<any>(council,
      `SELECT s.id, s.section, s.row_label AS row, s.seat_number AS number, s.x, s.y, s.kind, COALESCE(es.status, 'available') AS status
         FROM property.ticket_seat s LEFT JOIN property.ticket_event_seat es ON es.seat_id=s.id AND es.event_id=$2 WHERE s.map_id=$1 ORDER BY s.y, s.x`, [e.seat_map_id, id])) : null;
    return {
      id: e.id, eventNumber: e.event_number, title: e.title, description: e.description, venueId: e.venue_id, venue: e.venue_name, seatMapId: e.seat_map_id,
      startsAt: iso(e.starts_at), endsAt: iso(e.ends_at), doorsAt: iso(e.doors_at), salesOpenAt: iso(e.sales_open_at), salesCloseAt: iso(e.sales_close_at),
      capacity: e.capacity, remaining: e.capacity == null ? null : Math.max(0, e.capacity - taken), online: e.online, status: e.status, refundPolicyId: e.refund_policy_id,
      refundPolicy: e.policy_name ? { name: e.policy_name, rules: e.policy_rules, adminFee: r2(e.admin_fee), allowCredit: e.allow_credit } : null,
      types, seats: seats ? seats.map((s: any) => opts.resident ? { id: s.id, section: s.section, row: s.row, number: s.number, x: s.x, y: s.y, kind: s.kind, available: s.status === 'available' } : s) : null,
    };
  }

  async saveEvent(council: string, user: string | null, dto: any) {
    const title = String(dto.title || '').trim(); if (!title) throw new BadRequestException('Give the event a title.');
    const starts = Date.parse(String(dto.startsAt || '')); if (Number.isNaN(starts)) throw new BadRequestException('Give when the event starts.');
    const types: any[] = Array.isArray(dto.types) ? dto.types : [];
    for (const t of types) { if (!String(t.name || '').trim() || !(Number(t.price) >= 0)) throw new BadRequestException('Each ticket type needs a name and a price (0 for free).'); }
    return this.tenant.withUser(council, user, async (c) => {
      let id = dto.id as string | undefined;
      const vals = [title, dto.description || null, dto.venueId || null, dto.venueName || null, dto.seatMapId || null, new Date(starts).toISOString(), dto.endsAt || null, dto.doorsAt || null, dto.salesOpenAt || null, dto.salesCloseAt || null,
        dto.capacity ? Number(dto.capacity) : null, dto.online !== false, dto.refundPolicyId || null];
      if (id) {
        const cur = (await c.query(`SELECT status, seat_map_id FROM property.ticket_event WHERE id=$1 FOR UPDATE`, [id])).rows[0];
        if (!cur) throw new NotFoundException('That event is not there.');
        if (cur.seat_map_id && dto.seatMapId !== undefined && dto.seatMapId !== cur.seat_map_id && (await c.query(`SELECT 1 FROM property.ticket WHERE event_id=$1 AND status IN ('held','valid','checked_in') LIMIT 1`, [id])).rowCount) throw new BadRequestException('The seat map cannot change once seats are sold.');
        await c.query(`UPDATE property.ticket_event SET title=$2, description=$3, venue_id=$4, venue_name=$5, seat_map_id=$6, starts_at=$7, ends_at=$8, doors_at=$9, sales_open_at=$10, sales_close_at=$11, capacity=$12, online=$13, refund_policy_id=$14, updated_at=now() WHERE id=$1`, [id, ...vals]);
      } else {
        const num = (await c.query(`SELECT meta.next_sequence_value('TICKET_EVENT_NUMBER') AS v`)).rows[0].v;
        id = (await c.query(`INSERT INTO property.ticket_event (event_number, title, description, venue_id, venue_name, seat_map_id, starts_at, ends_at, doors_at, sales_open_at, sales_close_at, capacity, online, refund_policy_id, created_by)
                             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`, [num, ...vals, user])).rows[0].id as string;
      }
      for (const [i, t] of types.entries()) {
        const row = t.id
          ? (await c.query(`UPDATE property.ticket_type SET name=$3, price=$4, capacity=$5, admits=$6, needs_concession=$7, sort_order=$8, is_active=$9 WHERE id=$1 AND event_id=$2 RETURNING id`, [t.id, id, String(t.name).trim(), r2(t.price), t.capacity ? Number(t.capacity) : null, Math.max(1, Number(t.admits) || 1), !!t.needsConcession, i, t.isActive !== false])).rows[0]
          : (await c.query(`INSERT INTO property.ticket_type (event_id, name, price, capacity, admits, needs_concession, sort_order, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
                            ON CONFLICT (event_id, name) DO UPDATE SET price=EXCLUDED.price, capacity=EXCLUDED.capacity, admits=EXCLUDED.admits, needs_concession=EXCLUDED.needs_concession, sort_order=EXCLUDED.sort_order, is_active=EXCLUDED.is_active RETURNING id`,
              [id, String(t.name).trim(), r2(t.price), t.capacity ? Number(t.capacity) : null, Math.max(1, Number(t.admits) || 1), !!t.needsConcession, i, t.isActive !== false])).rows[0];
        if (Array.isArray(t.windows)) {
          await c.query(`DELETE FROM property.ticket_price_window w WHERE w.ticket_type_id=$1 AND NOT EXISTS (SELECT 1 FROM property.ticket k WHERE k.window_id=w.id)`, [row.id]);
          for (const w of t.windows) {
            const s = Date.parse(String(w.startsAt || '')), e = Date.parse(String(w.endsAt || ''));
            if (Number.isNaN(s) || Number.isNaN(e) || e <= s) throw new BadRequestException(`The ${w.label || 'early-bird'} price for ${t.name} needs a start and an end.`);
            if (!(Number(w.price) >= 0) || Number(w.price) > Number(t.price)) throw new BadRequestException(`An early-bird price for ${t.name} is a discount: at most the full price.`);
            await c.query(`INSERT INTO property.ticket_price_window (ticket_type_id, label, price, starts_at, ends_at, quantity_limit) VALUES ($1,$2,$3,$4,$5,$6)`, [row.id, String(w.label || 'Early bird'), r2(w.price), new Date(s).toISOString(), new Date(e).toISOString(), w.quantityLimit ? Number(w.quantityLimit) : null]);
          }
        }
      }
      return { id };
    }).then(async (r) => this.getEvent(council, r.id as string));
  }

  async setStatus(council: string, user: string | null, id: string, dto: any) {
    const to = String(dto.status || '');
    if (!['draft', 'on_sale', 'sales_closed', 'cancelled', 'completed'].includes(to)) throw new BadRequestException('The status is draft, on sale, sales closed, cancelled or completed.');
    const ev = await this.getEvent(council, id);
    if (to === 'on_sale') { await this.assertOn(council); if (!ev.types.some((t: any) => t.isActive)) throw new BadRequestException('Add at least one ticket type before putting the event on sale.'); }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ticket_event SET status=$2, updated_at=now() WHERE id=$1`, [id, to]));
    let refunded = 0;
    if (to === 'cancelled') {
      // The council cancelled it: every ticket sold is refunded in full, whatever the policy says.
      const tickets = await this.tenant.query<any>(council, `SELECT id FROM property.ticket WHERE event_id=$1 AND status='valid'`, [id]);
      if (tickets.length) { const r = await this.refund(council, user, { ticketIds: tickets.map((t) => t.id), mode: 'refund', overridePct: 100, waiveFee: true, reason: `Event ${ev.eventNumber} cancelled by the council` }); refunded = r.tickets; }
    }
    return { id, status: to, refunded };
  }

  /* ---- Orders: hold, then pay (BR-T2) ------------------------------------------- */
  async createOrder(council: string, user: string | null, dto: any, ctx: { channel: Channel; customerId?: string | null }) {
    await this.assertOn(council);
    await this.releaseExpired(council);
    const s = await this.cfg(council);
    const items: any[] = (Array.isArray(dto.items) ? dto.items : []).filter((x: any) => Number(x.quantity) > 0 || (Array.isArray(x.seatIds) && x.seatIds.length));
    if (!dto.seasonId && !items.length) throw new BadRequestException('Choose at least one ticket.');
    const staffChannel = ['phone', 'counter', 'door'].includes(ctx.channel);
    return this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('TICKET_ORDER_NUMBER') AS v`)).rows[0].v;
      let customerId = ctx.customerId || dto.customerId || null;
      let buyerName = dto.buyerName || null, buyerEmail = dto.buyerEmail || null;
      if (customerId) { const cu = (await c.query(`SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId])).rows[0]; if (!cu) throw new BadRequestException('That customer is not on the register.'); buyerName = buyerName || cu.full_name; buyerEmail = buyerEmail || cu.email; }
      const hold = new Date(Date.now() + Number(s.hold_minutes || 15) * 60_000).toISOString();
      if (dto.seasonId) return this.holdSeason(c, num, dto, ctx, customerId, buyerName, buyerEmail, hold, user);
      const ev = (await c.query(`SELECT * FROM property.ticket_event WHERE id=$1 FOR UPDATE`, [dto.eventId])).rows[0];
      if (!ev) throw new NotFoundException('That event is not there.');
      if (ev.status !== 'on_sale' && !(staffChannel && ev.status === 'sales_closed' && ctx.channel === 'door')) throw new BadRequestException('Tickets for this event are not on sale.');
      if (!staffChannel) {
        if (!ev.online) throw new BadRequestException('This event is sold at the box office only.');
        if (ev.sales_open_at && new Date(ev.sales_open_at) > new Date()) throw new BadRequestException(`Sales open ${new Date(ev.sales_open_at).toLocaleString('en-AU', { timeZone: 'Australia/Sydney' })}.`);
        if (ev.sales_close_at && new Date(ev.sales_close_at) < new Date()) throw new BadRequestException('Online sales for this event have closed.');
      }
      if (ev.ends_at ? new Date(ev.ends_at) < new Date() : new Date(ev.starts_at).getTime() + 6 * 3600_000 < Date.now()) throw new BadRequestException('This event has finished.');
      const totalQty = items.reduce((t, x) => t + (Array.isArray(x.seatIds) && x.seatIds.length ? x.seatIds.length : Math.floor(Number(x.quantity))), 0);
      if (totalQty > Number(s.max_per_order || 20) && !staffChannel) throw new BadRequestException(`At most ${s.max_per_order} tickets in one order.`);
      const order = (await c.query(`INSERT INTO property.ticket_order (order_number, event_id, customer_id, buyer_name, buyer_email, buyer_phone, channel, hold_expires_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [num, ev.id, customerId, buyerName, buyerEmail, dto.buyerPhone || null, ctx.channel, hold, user])).rows[0];
      let subtotal = 0; let admitsAdded = 0;
      for (const it of items) {
        const t = (await c.query(`SELECT * FROM property.ticket_type WHERE id=$1 AND event_id=$2 AND is_active FOR UPDATE`, [it.ticketTypeId, ev.id])).rows[0];
        if (!t) throw new BadRequestException('One of the ticket types is not on sale for this event.');
        const seatIds: string[] = Array.isArray(it.seatIds) ? it.seatIds : [];
        if (ev.seat_map_id && !seatIds.length) throw new BadRequestException('Seats are allocated for this event: choose the seats.');
        if (!ev.seat_map_id && seatIds.length) throw new BadRequestException('This event has no allocated seating.');
        const qty = seatIds.length || Math.floor(Number(it.quantity));
        const takenType = (await c.query(`SELECT count(*)::int AS n FROM property.ticket WHERE ticket_type_id=$1 AND status IN ('held','valid','checked_in')`, [t.id])).rows[0].n;
        if (t.capacity != null && takenType + qty > t.capacity) throw new BadRequestException(`Only ${Math.max(0, t.capacity - takenType)} ${t.name} ticket(s) are left.`);
        for (let i = 0; i < qty; i++) {
          // Tickets already written in this order are visible to this transaction, so the window's count includes them.
          const pr = await this.priceNow(c, t);
          let seatId: string | null = null; let seatLabel: string | null = null;
          if (seatIds[i]) {
            const seat = (await c.query(`SELECT s.id, s.section, s.row_label, s.seat_number, s.kind FROM property.ticket_seat s WHERE s.id=$1 AND s.map_id=$2`, [seatIds[i], ev.seat_map_id])).rows[0];
            if (!seat) throw new BadRequestException('One of the seats is not in this venue\'s seating.');
            const st = (await c.query(`INSERT INTO property.ticket_event_seat (event_id, seat_id, status, order_id, hold_expires_at) VALUES ($1,$2,'held',$3,$4)
                                         ON CONFLICT (event_id, seat_id) DO UPDATE SET status='held', order_id=EXCLUDED.order_id, hold_expires_at=EXCLUDED.hold_expires_at WHERE property.ticket_event_seat.status='available' RETURNING status`, [ev.id, seat.id, order.id, hold])).rows[0];
            if (!st) throw new BadRequestException(`Seat ${seat.section} ${seat.row_label}${seat.seat_number} has just been taken. Choose another.`);
            seatId = seat.id; seatLabel = `${seat.section}, row ${seat.row_label}, seat ${seat.seat_number}`;
          }
          const tnum = (await c.query(`SELECT meta.next_sequence_value('TICKET_NUMBER') AS v`)).rows[0].v;
          const tk = (await c.query(`INSERT INTO property.ticket (ticket_number, order_id, event_id, ticket_type_id, type_name, seat_id, seat_label, window_id, price_paid, admits, holder_name, qr_token)
                                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
            [tnum, order.id, ev.id, t.id, t.name, seatId, seatLabel, pr.windowId, pr.price, t.admits, it.holderName || buyerName, crypto.randomBytes(18).toString('base64url')])).rows[0];
          if (seatId) await c.query(`UPDATE property.ticket_event_seat SET ticket_id=$3 WHERE event_id=$1 AND seat_id=$2`, [ev.id, seatId, tk.id]);
          subtotal = r2(subtotal + pr.price); admitsAdded += t.admits;
        }
      }
      if (ev.capacity != null) {
        const taken = Number((await c.query(`SELECT COALESCE(sum(admits),0)::int AS n FROM property.ticket WHERE event_id=$1 AND status IN ('held','valid','checked_in')`, [ev.id])).rows[0].n);
        if (taken > ev.capacity) throw new BadRequestException(`Only ${Math.max(0, ev.capacity - (taken - admitsAdded))} place(s) are left for this event.`);
      }
      await c.query(`UPDATE property.ticket_order SET subtotal=$2, total=$2 WHERE id=$1`, [order.id, subtotal]);
      return { id: order.id as string, orderNumber: num, total: subtotal, holdExpiresAt: hold };
    }).then((r) => this.order(council, r.id));
  }

  private async holdSeason(c: any, num: string, dto: any, ctx: { channel: Channel }, customerId: string | null, buyerName: string | null, buyerEmail: string | null, hold: string, user: string | null) {
    const se = (await c.query(`SELECT * FROM property.ticket_season WHERE id=$1 AND is_active FOR UPDATE`, [dto.seasonId])).rows[0];
    if (!se) throw new BadRequestException('That season or bundle is not on sale.');
    const sold = (await c.query(`SELECT count(*)::int AS n FROM property.ticket_season_pass WHERE season_id=$1 AND status IN ('held','active')`, [se.id])).rows[0].n;
    if (se.capacity != null && sold >= se.capacity) throw new BadRequestException('That season is sold out.');
    if (se.kind === 'season' && !customerId) throw new BadRequestException('A season pass is held on a customer record, so the holder can use it for each event.');
    const order = (await c.query(`INSERT INTO property.ticket_order (order_number, season_id, customer_id, buyer_name, buyer_email, buyer_phone, channel, hold_expires_at, created_by, subtotal, total) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) RETURNING id`,
      [num, se.id, customerId, buyerName, buyerEmail, dto.buyerPhone || null, ctx.channel, hold, user, r2(se.price)])).rows[0];
    const pnum = (await c.query(`SELECT meta.next_sequence_value('TICKET_PASS_NUMBER') AS v`)).rows[0].v;
    const pass = (await c.query(`INSERT INTO property.ticket_season_pass (pass_number, season_id, order_id, customer_id, holder_name) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [pnum, se.id, order.id, customerId, dto.holderName || buyerName])).rows[0];
    if (se.kind === 'bundle') {
      // A bundle is its events, decided now: one ticket for each, the bundle price shared across them.
      const events = (await c.query(`SELECT id, title, seat_map_id, status, capacity FROM property.ticket_event WHERE id = ANY($1::uuid[]) ORDER BY starts_at`, [se.event_ids])).rows;
      if (!events.length) throw new BadRequestException('That bundle has no events in it.');
      const share = r2(Number(se.price) / events.length); let left = r2(se.price);
      for (const [i, ev] of events.entries()) {
        if (ev.seat_map_id) throw new BadRequestException(`${ev.title} has allocated seating: a bundle covers general admission events.`);
        if (!['on_sale', 'sales_closed'].includes(ev.status)) throw new BadRequestException(`${ev.title} is not on sale.`);
        const price = i === events.length - 1 ? left : share; left = r2(left - price);
        const tnum = (await c.query(`SELECT meta.next_sequence_value('TICKET_NUMBER') AS v`)).rows[0].v;
        await c.query(`INSERT INTO property.ticket (ticket_number, order_id, event_id, type_name, price_paid, admits, season_pass_id, holder_name, qr_token) VALUES ($1,$2,$3,$4,$5,1,$6,$7,$8)`,
          [tnum, order.id, ev.id, `Bundle: ${se.name}`, price, pass.id, dto.holderName || buyerName, crypto.randomBytes(18).toString('base64url')]);
        if (ev.capacity != null) { const n = Number((await c.query(`SELECT COALESCE(sum(admits),0)::int AS n FROM property.ticket WHERE event_id=$1 AND status IN ('held','valid','checked_in')`, [ev.id])).rows[0].n); if (n > ev.capacity) throw new BadRequestException(`${ev.title} is sold out.`); }
      }
    }
    return { id: order.id as string, orderNumber: num, total: r2(se.price), holdExpiresAt: hold };
  }

  async order(council: string, id: string, opts: { customerId?: string } = {}) {
    const [o] = await this.tenant.query<any>(council,
      `SELECT o.*, e.title AS event_title, e.event_number, e.starts_at, e.venue_name, s.name AS season_name, s.kind AS season_kind FROM property.ticket_order o LEFT JOIN property.ticket_event e ON e.id=o.event_id LEFT JOIN property.ticket_season s ON s.id=o.season_id WHERE o.id=$1`, [id]);
    if (!o || (opts.customerId && o.customer_id !== opts.customerId)) throw new NotFoundException('That order is not on your account.');
    const tickets = await this.tenant.query<any>(council,
      `SELECT t.id, t.ticket_number AS "ticketNumber", t.type_name AS type, t.seat_label AS seat, t.price_paid AS price, t.status, t.holder_name AS holder, t.checked_in_at AS "checkedInAt", t.refunded_amount AS refunded, t.qr_token, t.event_id AS "eventId", e.title AS event, e.starts_at AS "startsAt"
         FROM property.ticket t JOIN property.ticket_event e ON e.id=t.event_id WHERE t.order_id=$1 ORDER BY e.starts_at, t.ticket_number`, [id]);
    const passes = await this.tenant.query<any>(council, `SELECT p.id, p.pass_number AS "passNumber", p.status, p.events_used AS "eventsUsed", s.max_events AS "maxEvents", s.kind, s.name FROM property.ticket_season_pass p JOIN property.ticket_season s ON s.id=p.season_id WHERE p.order_id=$1`, [id]);
    const paid = ['paid', 'part_refunded', 'refunded'].includes(o.status);
    return {
      id: o.id, orderNumber: o.order_number, status: o.status, channel: o.channel, eventId: o.event_id, event: o.event_title || o.season_name, eventNumber: o.event_number, startsAt: iso(o.starts_at), venue: o.venue_name,
      seasonId: o.season_id, seasonKind: o.season_kind, customerId: o.customer_id, buyerName: o.buyer_name, buyerEmail: o.buyer_email,
      subtotal: r2(o.subtotal), creditUsed: r2(o.credit_used), total: r2(o.total), holdExpiresAt: iso(o.hold_expires_at), paidAt: iso(o.paid_at), paymentMethod: o.payment_method, invoiceId: o.invoice_id,
      tickets: await Promise.all(tickets.map(async (t) => ({ ...t, price: r2(t.price), refunded: r2(t.refunded), startsAt: iso(t.startsAt), checkedInAt: iso(t.checkedInAt), qr_token: undefined,
        qr: paid && ['valid', 'checked_in'].includes(t.status) ? await QRCode.toDataURL(qrText({ ticket_number: t.ticketNumber, qr_token: t.qr_token }), { margin: 1, width: 240 }) : null }))),
      passes,
    };
  }

  async orders(council: string, q: any = {}) {
    await this.releaseExpired(council);
    const p: any[] = []; const w: string[] = [];
    if (q.eventId) { p.push(q.eventId); w.push(`o.event_id=$${p.length}`); }
    if (q.customerId) { p.push(q.customerId); w.push(`o.customer_id=$${p.length}`); }
    if (q.q) { p.push(`%${String(q.q).toLowerCase()}%`); w.push(`(lower(o.order_number) LIKE $${p.length} OR lower(COALESCE(o.buyer_name,'')) LIKE $${p.length} OR lower(COALESCE(o.buyer_email,'')) LIKE $${p.length})`); }
    return (await this.tenant.query<any>(council,
      `SELECT o.id, o.order_number AS "orderNumber", o.status, o.channel, o.buyer_name AS "buyerName", o.total, o.created_at AS "createdAt", o.paid_at AS "paidAt", COALESCE(e.title, s.name) AS event,
              (SELECT count(*)::int FROM property.ticket t WHERE t.order_id=o.id) AS tickets
         FROM property.ticket_order o LEFT JOIN property.ticket_event e ON e.id=o.event_id LEFT JOIN property.ticket_season s ON s.id=o.season_id
         ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY o.created_at DESC LIMIT 300`, p)).map((o) => ({ ...o, total: r2(o.total) }));
  }

  async cancelHeld(council: string, user: string | null, id: string, opts: { customerId?: string } = {}) {
    const o = await this.order(council, id, opts);
    if (o.status !== 'held') throw new BadRequestException(`This order is ${o.status}; only an unpaid order is cancelled this way.`);
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.ticket_order SET status='cancelled' WHERE id=$1 AND status='held'`, [id]);
      await c.query(`UPDATE property.ticket SET status='cancelled' WHERE order_id=$1 AND status='held'`, [id]);
      await c.query(`UPDATE property.ticket_event_seat SET status='available', order_id=NULL, hold_expires_at=NULL, ticket_id=NULL WHERE order_id=$1 AND status='held'`, [id]);
      await c.query(`UPDATE property.ticket_season_pass SET status='cancelled' WHERE order_id=$1 AND status='held'`, [id]);
    });
    return { id, status: 'cancelled' };
  }

  /* ---- Paying: invoice, credits, payment ---------------------------------------- */
  private async debtorFor(council: string, user: string | null, customerId: string | null) {
    if (customerId) return this.venue.debtorForCustomer(council, user, customerId);
    const s = await this.cfg(council);
    if (s.box_office_debtor_id && (await this.tenant.query(council, `SELECT 1 FROM property.ar_debtor WHERE id=$1`, [s.box_office_debtor_id])).length) return s.box_office_debtor_id as string;
    const d = await this.ar.saveDebtor(council, user, { name: 'Ticket sales (box office)' });
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ticketing_settings SET box_office_debtor_id=$1 WHERE id=1`, [d.id]));
    return d.id as string;
  }

  /** Lock the order, apply credits, raise the invoice. Returns what is left to pay. */
  private async prepareToPay(council: string, user: string | null, id: string, dto: any, customerScope?: string) {
    const o = await this.order(council, id, customerScope ? { customerId: customerScope } : {});
    if (o.status !== 'held') throw new BadRequestException(o.status === 'expired' ? 'The hold on these tickets ran out before it was paid. Choose them again.' : `This order is already ${o.status}.`);
    if (o.holdExpiresAt && new Date(o.holdExpiresAt) < new Date()) { await this.releaseExpired(council); throw new BadRequestException('The hold on these tickets ran out before it was paid. Choose them again.'); }
    let creditUsed = 0; const uses: Array<{ id: string; amount: number }> = [];
    if (Array.isArray(dto.creditIds) && dto.creditIds.length) {
      if (!o.customerId) throw new BadRequestException('Credits belong to a customer: choose the customer on the order.');
      const credits = await this.tenant.query<any>(council, `SELECT id, remaining FROM property.ticket_credit WHERE id = ANY($1::uuid[]) AND customer_id=$2 AND remaining > 0 AND expires_on >= current_date ORDER BY expires_on`, [dto.creditIds, o.customerId]);
      let need = o.total;
      for (const cr of credits) { if (need <= 0) break; const take = r2(Math.min(need, Number(cr.remaining))); uses.push({ id: cr.id, amount: take }); creditUsed = r2(creditUsed + take); need = r2(need - take); }
    }
    let invoiceId = o.invoiceId;
    if (o.total > 0 && !invoiceId) {
      const s = await this.cfg(council);
      const debtorId = await this.debtorFor(council, user, o.customerId);
      const inv = await this.ar.createInvoice(council, user, { debtorId, description: `Tickets ${o.orderNumber}: ${o.event}`, thresholdOverrideReason: 'Ticket sale',
        lines: [{ description: `${o.tickets.length ? `${o.tickets.length} ticket(s)` : 'Season pass'}, ${o.event}`, quantity: 1, unitPrice: netFor(o.total), taxable: true, revenueAccountCode: s.revenue_account_code || undefined }] });
      invoiceId = inv.id;
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ticket_order SET invoice_id=$2, total=$3 WHERE id=$1`, [id, inv.id, inv.total]));
      if (creditUsed > 0) await this.ar.createCreditNote(council, user, { debtorId, amount: creditUsed, invoiceId: inv.id, taxable: true, revenueAccountCode: s.revenue_account_code || undefined, reason: `Ticket credit used on ${o.orderNumber}` });
    }
    return { o, invoiceId, creditUsed, uses, due: r2(o.total - creditUsed) };
  }

  private async markPaid(council: string, user: string | null, id: string, info: { method: string; paymentId: string | null; creditUsed: number; uses: Array<{ id: string; amount: number }> }) {
    await this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.ticket_order SET status='paid', paid_at=now(), payment_method=$2, payment_transaction_id=$3, credit_used=$4, hold_expires_at=NULL WHERE id=$1 AND status='held' RETURNING id`, [id, info.method, info.paymentId, info.creditUsed]);
      if (!r.rowCount) throw new BadRequestException('This order was paid or cancelled a moment ago.');
      await c.query(`UPDATE property.ticket SET status='valid' WHERE order_id=$1 AND status='held'`, [id]);
      await c.query(`UPDATE property.ticket_event_seat SET status='sold', hold_expires_at=NULL WHERE order_id=$1 AND status='held'`, [id]);
      await c.query(`UPDATE property.ticket_season_pass SET status='active' WHERE order_id=$1 AND status='held'`, [id]);
      for (const u of info.uses) {
        const ok = await c.query(`UPDATE property.ticket_credit SET remaining = remaining - $2 WHERE id=$1 AND remaining >= $2`, [u.id, u.amount]);
        if (!ok.rowCount) throw new BadRequestException('A credit was used elsewhere a moment ago. Try again.');
        await c.query(`INSERT INTO property.ticket_credit_use (credit_id, order_id, amount) VALUES ($1,$2,$3)`, [u.id, id, u.amount]);
      }
    });
    return this.order(council, id);
  }

  /** Staff take payment at the box office: cash, EFTPOS, card (keyed or hosted),
   *  cheque; a free order needs none. */
  async pay(council: string, user: string | null, id: string, dto: any) {
    const method = String(dto.method || 'cash');
    if (!['cash', 'eftpos', 'card', 'cheque', 'free'].includes(method)) throw new BadRequestException('Paid by cash, EFTPOS, card or cheque.');
    const p = await this.prepareToPay(council, user, id, dto);
    if (p.due <= 0) return this.markPaid(council, user, id, { method: p.creditUsed > 0 ? 'credit' : 'free', paymentId: null, creditUsed: p.creditUsed, uses: p.uses });
    if (method === 'free') throw new BadRequestException(`This order has $${p.due.toFixed(2)} to pay.`);
    let gw: any = null;
    if (method === 'card' && (dto.cardNumber || dto.hosted || dto.hostedReference)) {
      gw = await this.gateway.authoriseCard(council, { amount: p.due, cardNumber: dto.cardNumber, ...hostedFrom(dto), cvn: dto.cvn, expiryMonth: dto.expiryMonth, expiryYear: dto.expiryYear, cardHolder: dto.cardHolder || p.o.buyerName || null, crn: p.o.orderNumber, reference: p.o.orderNumber } as any);
      if (!gw.approved) throw new BadRequestException(gw.responseText || 'The card was declined.');
    }
    const pay = await this.payments.takePayment(council, user, {
      arInvoiceId: p.invoiceId, amount: p.due, customerId: p.o.customerId, method, cardHolder: dto.cardHolder || p.o.buyerName || null,
      gateway: gw?.gatewayCode || null, cardType: gw?.cardType || null, cardLast4: gw?.cardLast4 || null, authCode: gw?.authCode || dto.authCode || null, bankReceipt: gw?.bankReceipt || null, bankTransNo: gw?.bankTransNo || null,
      responseCode: gw?.responseCode || null, responseText: gw?.responseText || null, moduleCode: 'ticketing', sourceRecordId: id, paymentFor: `Tickets ${p.o.orderNumber}: ${p.o.event}`, notes: dto.reference || null,
    });
    return this.markPaid(council, user, id, { method, paymentId: pay.id, creditUsed: p.creditUsed, uses: p.uses });
  }

  /** A resident pays their own order in the app, by card. */
  async payAsResident(council: string, customerId: string, id: string, dto: any) {
    const p = await this.prepareToPay(council, null, id, dto, customerId);
    if (p.due <= 0) return this.markPaid(council, null, id, { method: p.creditUsed > 0 ? 'credit' : 'free', paymentId: null, creditUsed: p.creditUsed, uses: p.uses });
    const pan = String(dto?.cardNumber || '').replace(/\D/g, ''); const hosted = hostedFrom(dto);
    if (pan.length < 12 && !hosted.hosted && !hosted.hostedReference) throw new BadRequestException('Enter your card number to pay.');
    const gw = await this.gateway.authoriseCard(council, { amount: p.due, cardNumber: pan, ...hosted, cvn: dto.cvn || dto.cvv, expiryMonth: dto.expiryMonth || dto.mm, expiryYear: dto.expiryYear || dto.yy, cardHolder: dto.cardHolder || p.o.buyerName, crn: p.o.orderNumber, reference: p.o.orderNumber } as any);
    if (!gw.approved) throw new BadRequestException(gw.responseText || 'The card was declined.');
    const pay = await this.payments.takePayment(council, null, {
      arInvoiceId: p.invoiceId, amount: p.due, customerId, method: 'card', cardHolder: dto.cardHolder || p.o.buyerName, gateway: gw.gatewayCode, cardType: gw.cardType, cardLast4: gw.cardLast4, authCode: gw.authCode,
      bankReceipt: gw.bankReceipt, bankTransNo: gw.bankTransNo, responseCode: gw.responseCode, responseText: gw.responseText, moduleCode: 'ticketing', sourceRecordId: id, paymentFor: `Tickets ${p.o.orderNumber}: ${p.o.event}`, notes: 'Paid by the resident in the app',
    });
    return this.markPaid(council, null, id, { method: 'card', paymentId: pay.id, creditUsed: p.creditUsed, uses: p.uses });
  }

  /* ---- Refunds and credits (BR-T4) ---------------------------------------------- */
  private policyPct(rules: any[], startsAt: Date) {
    const days = Math.floor((startsAt.getTime() - Date.now()) / 86400000);
    const sorted = [...(rules || [])].sort((a, b) => b.daysBefore - a.daysBefore);
    for (const r of sorted) if (days >= r.daysBefore) return { pct: Number(r.refundPct), days };
    return { pct: 0, days };
  }

  async refundQuote(council: string, ticketIds: string[], opts: { customerId?: string } = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT t.id, t.ticket_number, t.price_paid, t.refunded_amount, t.status, t.order_id, o.customer_id, o.status AS order_status, e.starts_at, e.status AS event_status,
              p.rules, p.admin_fee, p.allow_credit, p.credit_months
         FROM property.ticket t JOIN property.ticket_order o ON o.id=t.order_id JOIN property.ticket_event e ON e.id=t.event_id
         LEFT JOIN property.ticket_refund_policy p ON p.id = COALESCE(e.refund_policy_id, (SELECT id FROM property.ticket_refund_policy WHERE is_default LIMIT 1))
        WHERE t.id = ANY($1::uuid[])`, [ticketIds]);
    if (rows.length !== ticketIds.length) throw new NotFoundException('One of the tickets is not there.');
    if (opts.customerId && rows.some((r) => r.customer_id !== opts.customerId)) throw new NotFoundException('One of the tickets is not on your account.');
    if (rows.some((r) => r.status !== 'valid')) throw new BadRequestException('Only an unused, valid ticket can be refunded or turned into a credit.');
    const first = rows[0];
    const { pct, days } = this.policyPct(first.rules, new Date(first.starts_at));
    const gross = r2(rows.reduce((t, r) => t + Number(r.price_paid) - Number(r.refunded_amount), 0));
    const fee = r2(first.admin_fee || 0);
    return { tickets: rows, daysBefore: days, pct, gross, adminFee: fee, refund: Math.max(0, r2(gross * pct / 100 - fee)), credit: first.allow_credit ? r2(gross * pct / 100) : 0, allowCredit: !!first.allow_credit, creditMonths: first.credit_months || 12 };
  }

  async refund(council: string, user: string | null, dto: any, opts: { customerId?: string } = {}) {
    const ids: string[] = Array.isArray(dto.ticketIds) ? dto.ticketIds : [];
    if (!ids.length) throw new BadRequestException('Choose the tickets.');
    const mode = dto.mode === 'credit' ? 'credit' : 'refund';
    const q = await this.refundQuote(council, ids, opts);
    const pct = opts.customerId ? q.pct : (dto.overridePct != null && dto.overridePct !== '' ? Math.max(0, Math.min(100, Number(dto.overridePct))) : q.pct);
    const fee = (!opts.customerId && dto.waiveFee) ? 0 : q.adminFee;
    const orders = new Map<string, any[]>();
    for (const t of q.tickets) orders.set(t.order_id, [...(orders.get(t.order_id) || []), t]);
    let total = 0; let creditBack = 0;
    if (mode === 'credit') {
      if (!q.allowCredit && !(!opts.customerId && dto.overridePct != null)) throw new BadRequestException('This event\'s policy does not offer a credit.');
      const customerId = q.tickets[0].customer_id;
      if (!customerId || q.tickets.some((t: any) => t.customer_id !== customerId)) throw new BadRequestException('A credit is held on a customer record: the tickets must be on one customer\'s order.');
      const amount = r2(q.gross * pct / 100);
      if (amount <= 0) throw new BadRequestException('Nothing is refundable on these tickets now, so there is no credit to give.');
      await this.tenant.withUser(council, user, async (c) => {
        const exp = new Date(); exp.setMonth(exp.getMonth() + (q.creditMonths || 12));
        for (const t of q.tickets) {
          const part = r2((Number(t.price_paid) - Number(t.refunded_amount)) * pct / 100);
          const r = await c.query(`UPDATE property.ticket SET status='credited', refunded_amount=refunded_amount+$2 WHERE id=$1 AND status='valid'`, [t.id, part]);
          if (!r.rowCount) throw new BadRequestException('One of the tickets changed a moment ago.');
          if (part > 0) await c.query(`INSERT INTO property.ticket_credit (customer_id, amount, remaining, source_ticket_id, reason, expires_on, created_by) VALUES ($1,$2,$2,$3,$4,$5,$6)`, [customerId, part, t.id, dto.reason || 'Ticket returned for a credit', exp.toISOString().slice(0, 10), user]);
          await c.query(`UPDATE property.ticket_event_seat SET status='available', order_id=NULL, ticket_id=NULL WHERE ticket_id=$1`, [t.id]);
        }
      });
      total = amount;
    } else {
      let feeLeft = fee;
      for (const [orderId, ts] of orders) {
        const [o] = await this.tenant.query<any>(council, `SELECT payment_transaction_id, customer_id FROM property.ticket_order WHERE id=$1`, [orderId]);
        const gross = r2(ts.reduce((t: number, x: any) => t + (Number(x.price_paid) - Number(x.refunded_amount)) * pct / 100, 0));
        const take = Math.min(feeLeft, gross); feeLeft = r2(feeLeft - take);
        const money = r2(gross - take);
        // Only the money actually paid can go back as money. Where part of the order was paid with a
        // credit, the rest of what the policy gives back returns to the customer as a credit again.
        let cash = 0;
        if (money > 0 && o.payment_transaction_id) {
          const [p] = await this.tenant.query<any>(council, `SELECT amount, COALESCE(refunded_amount,0) AS refunded FROM property.payment_transaction WHERE id=$1`, [o.payment_transaction_id]);
          cash = r2(Math.min(money, Math.max(0, Number(p?.amount || 0) - Number(p?.refunded || 0))));
        }
        const back = r2(money - cash);
        if (back > 0 && !o.customer_id) throw new BadRequestException('This order was paid with a credit or was free, so there is no payment to refund: give a credit instead.');
        if (cash > 0) await this.payments.refund(council, user, o.payment_transaction_id, { amount: cash, reason: dto.reason || 'Ticket refund' });
        if (back > 0) {
          const exp = new Date(); exp.setMonth(exp.getMonth() + (q.creditMonths || 12));
          await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.ticket_credit (customer_id, amount, remaining, source_ticket_id, reason, expires_on, created_by) VALUES ($1,$2,$2,$3,$4,$5,$6)`,
            [o.customer_id, back, ts[0].id, 'The part of a refund that was paid with a credit', exp.toISOString().slice(0, 10), user]));
          creditBack = r2(creditBack + back);
        }
        await this.tenant.withUser(council, user, async (c) => {
          for (const t of ts) {
            const part = gross > 0 ? r2(money * ((Number(t.price_paid) - Number(t.refunded_amount)) * pct / 100) / gross) : 0;
            const r = await c.query(`UPDATE property.ticket SET status='refunded', refunded_amount=refunded_amount+$2 WHERE id=$1 AND status='valid'`, [t.id, part]);
            if (!r.rowCount) throw new BadRequestException('One of the tickets changed a moment ago.');
            await c.query(`UPDATE property.ticket_event_seat SET status='available', order_id=NULL, ticket_id=NULL WHERE ticket_id=$1`, [t.id]);
          }
          const left = (await c.query(`SELECT count(*)::int AS n FROM property.ticket WHERE order_id=$1 AND status IN ('valid','checked_in')`, [orderId])).rows[0].n;
          await c.query(`UPDATE property.ticket_order SET status=$2 WHERE id=$1`, [orderId, left ? 'part_refunded' : 'refunded']);
        });
        total = r2(total + cash);
      }
    }
    return { mode, tickets: q.tickets.length, pct, adminFee: mode === 'refund' ? fee : 0, amount: total, creditReturned: creditBack };
  }

  async credits(council: string, customerId: string) {
    return (await this.tenant.query<any>(council, `SELECT id, amount, remaining, reason, expires_on AS "expiresOn", created_at AS "createdAt" FROM property.ticket_credit WHERE customer_id=$1 ORDER BY expires_on`, [customerId]))
      .map((x) => ({ ...x, amount: r2(x.amount), remaining: r2(x.remaining), expiresOn: String(x.expiresOn instanceof Date ? x.expiresOn.toISOString() : x.expiresOn).slice(0, 10) }));
  }

  /* ---- Check-in (BR-T3) --------------------------------------------------------- */
  async checkIn(council: string, user: string | null, dto: any) {
    const method = ['scan', 'list', 'paper'].includes(dto.method) ? dto.method : 'scan';
    let t: any;
    if (dto.ticketId) [t] = await this.tenant.query<any>(council, `SELECT t.*, e.title FROM property.ticket t JOIN property.ticket_event e ON e.id=t.event_id WHERE t.id=$1`, [dto.ticketId]);
    else {
      const m = String(dto.code || '').trim().match(/^LGTK1:([A-Z0-9-]+):([A-Za-z0-9_-]{20,})$/);
      if (!m) return { ok: false, reason: 'That is not one of the council\'s tickets.' };
      [t] = await this.tenant.query<any>(council, `SELECT t.*, e.title FROM property.ticket t JOIN property.ticket_event e ON e.id=t.event_id WHERE t.ticket_number=$1 AND t.qr_token=$2`, [m[1], m[2]]);
    }
    if (!t) return { ok: false, reason: 'No ticket matches that code. It may be forged, or from another council.' };
    if (dto.eventId && t.event_id !== dto.eventId) return { ok: false, reason: `This ticket is for ${t.title}, not this event.`, ticketNumber: t.ticket_number };
    if (t.status === 'checked_in') return { ok: false, reason: `Already checked in at ${new Date(t.checked_in_at).toLocaleTimeString('en-AU', { timeZone: 'Australia/Sydney' })}.`, ticketNumber: t.ticket_number, duplicate: true };
    if (t.status !== 'valid') return { ok: false, reason: t.status === 'held' ? 'This ticket has not been paid for.' : `This ticket has been ${t.status}.`, ticketNumber: t.ticket_number };
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ticket SET status='checked_in', checked_in_at=now(), checked_in_by=$2, check_in_method=$3 WHERE id=$1 AND status='valid' RETURNING checked_in_at`, [t.id, user, method]));
    if (!r.rowCount) return { ok: false, reason: 'Checked in on another device a moment ago.', ticketNumber: t.ticket_number, duplicate: true };
    return { ok: true, ticketNumber: t.ticket_number, type: t.type_name, seat: t.seat_label, holder: t.holder_name, admits: t.admits, event: t.title };
  }

  async attendees(council: string, eventId: string) {
    return this.tenant.query<any>(council,
      `SELECT t.id, t.ticket_number AS "ticketNumber", t.type_name AS type, t.seat_label AS seat, t.holder_name AS holder, t.admits, t.status, t.checked_in_at AS "checkedInAt", t.check_in_method AS method, o.order_number AS "orderNumber", o.buyer_name AS buyer
         FROM property.ticket t JOIN property.ticket_order o ON o.id=t.order_id WHERE t.event_id=$1 AND t.status IN ('valid','checked_in') ORDER BY t.holder_name NULLS LAST, t.ticket_number`, [eventId]);
  }

  /* ---- Printing (BR-T5) and wallets (BR-T7) ------------------------------------- */
  private async ticketsForOutput(council: string, ids: string[], customerId?: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT t.*, e.title, e.event_number, e.starts_at, e.doors_at, e.venue_name, o.order_number, o.customer_id, o.status AS order_status FROM property.ticket t JOIN property.ticket_event e ON e.id=t.event_id JOIN property.ticket_order o ON o.id=t.order_id WHERE t.id = ANY($1::uuid[]) ORDER BY t.ticket_number`, [ids]);
    if (!rows.length || rows.length !== ids.length) throw new NotFoundException('Those tickets are not there.');
    if (customerId && rows.some((r) => r.customer_id !== customerId)) throw new NotFoundException('Those tickets are not on your account.');
    if (rows.some((r) => !['valid', 'checked_in'].includes(r.status))) throw new BadRequestException('Only a paid, valid ticket can be printed or added to a wallet.');
    return rows;
  }
  private when = (d: any) => new Date(d).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

  /** Tickets as a page sized for a thermal printer, 58 or 80 mm wide, printed
   *  through the operating system's driver, so any thermal printer works. */
  async printHtml(council: string, dto: any) {
    const rows = await this.ticketsForOutput(council, dto.ticketIds || []);
    const width = Number(dto.width) === 58 ? 58 : 80;
    const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council ORDER BY created_at LIMIT 1`).catch(() => [{ name: 'Council' }]);
    const esc = (s: any) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[ch]);
    const blocks = await Promise.all(rows.map(async (t) => `<section class="t"><div class="c">${esc(cn?.name || '')}</div><h1>${esc(t.title)}</h1><div>${esc(this.when(t.starts_at))}</div>${t.venue_name ? `<div>${esc(t.venue_name)}</div>` : ''}
      <div class="b">${esc(t.type_name)}${t.seat_label ? `<br>${esc(t.seat_label)}` : ''}</div>${t.holder_name ? `<div>${esc(t.holder_name)}</div>` : ''}
      <img alt="Ticket code ${esc(t.ticket_number)}" src="${await QRCode.toDataURL(qrText(t), { margin: 1, width: width === 58 ? 300 : 380 })}"><div class="n">${esc(t.ticket_number)} · ${esc(t.order_number)}</div></section>`));
    return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><title>Tickets</title><style>@page{size:${width}mm auto;margin:0}body{margin:0;font-family:Arial,Helvetica,sans-serif;width:${width - 6}mm;padding:0 3mm;color:#000}.t{page-break-after:always;padding:3mm 0;text-align:center}.c{font-size:9pt}h1{font-size:${width === 58 ? 12 : 14}pt;margin:2mm 0}.b{font-weight:bold;font-size:12pt;margin:2mm 0}img{width:${width === 58 ? 40 : 52}mm;height:auto}.n{font-size:8pt}</style></head><body>${blocks.join('')}<script>window.print&&setTimeout(function(){window.print()},300)</script></body></html>`;
  }

  /** One ticket as ESC/POS bytes, for a printer driven directly. */
  async escposTicket(council: string, ticketId: string, width: number) {
    const [t] = await this.ticketsForOutput(council, [ticketId]);
    const bytes = escpos([{ text: t.title, bold: true, big: true, center: true }, { text: this.when(t.starts_at), center: true }, ...(t.venue_name ? [{ text: t.venue_name, center: true }] : []),
      { text: t.type_name + (t.seat_label ? ` - ${t.seat_label}` : ''), bold: true, center: true }, ...(t.holder_name ? [{ text: t.holder_name, center: true }] : []), { text: `${t.ticket_number}  ${t.order_number}`, center: true }], qrText(t), width === 58 ? 58 : 80);
    return { fileName: `${t.ticket_number}.bin`, contentBase64: bytes.toString('base64') };
  }

  async applePass(council: string, ticketId: string, customerId?: string) {
    const s = await this.cfg(council);
    if (!s.apple_certificate || !s.apple_pass_type_id || !s.apple_team_id) throw new BadRequestException('Apple Wallet passes are not set up: the council needs its pass type certificate from its Apple developer account.');
    const pem = await secrets.readOrNull(this.tenant, council, SEC.apple(council), s.apple_certificate);
    if (!pem) throw new BadRequestException('The Apple pass certificate could not be read on this server. Load it again.');
    const [t] = await this.ticketsForOutput(council, [ticketId], customerId);
    const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council ORDER BY created_at LIMIT 1`).catch(() => [{ name: 'Council' }]);
    const pass = { formatVersion: 1, passTypeIdentifier: s.apple_pass_type_id, teamIdentifier: s.apple_team_id, serialNumber: t.ticket_number, organizationName: cn?.name || 'Council', description: `Ticket for ${t.title}`,
      relevantDate: new Date(t.starts_at).toISOString(), backgroundColor: 'rgb(255,255,255)', foregroundColor: 'rgb(20,20,20)',
      barcodes: [{ format: 'PKBarcodeFormatQR', message: qrText(t), messageEncoding: 'iso-8859-1', altText: t.ticket_number }],
      eventTicket: { primaryFields: [{ key: 'event', label: 'EVENT', value: t.title }], secondaryFields: [{ key: 'when', label: 'WHEN', value: this.when(t.starts_at) }],
        auxiliaryFields: [{ key: 'type', label: 'TICKET', value: t.type_name }, ...(t.seat_label ? [{ key: 'seat', label: 'SEAT', value: t.seat_label }] : [])], backFields: [{ key: 'order', label: 'Order', value: t.order_number }, ...(t.venue_name ? [{ key: 'venue', label: 'Venue', value: t.venue_name }] : [])] } };
    const files = [{ name: 'pass.json', data: Buffer.from(JSON.stringify(pass)) }, { name: 'icon.png', data: solidPng(29, 29, [40, 40, 120]) }, { name: 'icon@2x.png', data: solidPng(58, 58, [40, 40, 120]) }];
    const manifest = Buffer.from(JSON.stringify(Object.fromEntries(files.map((f) => [f.name, crypto.createHash('sha1').update(f.data).digest('hex')]))));
    const cert = (pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/) || [''])[0];
    const key = (pem.match(/-----BEGIN (?:RSA |EC )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |EC )?PRIVATE KEY-----/) || [''])[0];
    const signature = pkcs7Detached(manifest, cert, key, s.apple_wwdr ? [s.apple_wwdr] : []);
    const zip = zipStore([...files, { name: 'manifest.json', data: manifest }, { name: 'signature', data: signature }]);
    return { fileName: `${t.ticket_number}.pkpass`, contentType: 'application/vnd.apple.pkpass', contentBase64: zip.toString('base64') };
  }

  async googleLink(council: string, ticketId: string, customerId?: string) {
    const s = await this.cfg(council);
    if (!s.google_service_account || !s.google_issuer_id) throw new BadRequestException('Google Wallet tickets are not set up: the council needs its Google Wallet issuer id and service account.');
    const json = await secrets.readOrNull(this.tenant, council, SEC.google(council), s.google_service_account);
    if (!json) throw new BadRequestException('The Google service account could not be read on this server. Load it again.');
    const [t] = await this.ticketsForOutput(council, [ticketId], customerId);
    const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council ORDER BY created_at LIMIT 1`).catch(() => [{ name: 'Council' }]);
    const classId = `${s.google_issuer_id}.${t.event_number}`;
    const url = googleSaveLink(JSON.parse(json), {
      eventTicketClasses: [{ id: classId, issuerName: cn?.name || 'Council', eventName: { defaultValue: { language: 'en-AU', value: t.title } }, reviewStatus: 'UNDER_REVIEW', dateTime: { start: new Date(t.starts_at).toISOString() }, ...(t.venue_name ? { venue: { name: { defaultValue: { language: 'en-AU', value: t.venue_name } } } } : {}) }],
      eventTicketObjects: [{ id: `${s.google_issuer_id}.${t.ticket_number}`, classId, state: 'ACTIVE', ticketHolderName: t.holder_name || undefined, ticketType: { defaultValue: { language: 'en-AU', value: t.type_name } },
        barcode: { type: 'QR_CODE', value: qrText(t), alternateText: t.ticket_number }, ...(t.seat_label ? { seatInfo: { seat: { defaultValue: { language: 'en-AU', value: t.seat_label } } } } : {}) }],
    });
    return { url };
  }

  /* ---- Seasons and bundles (BR-T9) ---------------------------------------------- */
  seasons(council: string) { return this.tenant.query(council, `SELECT s.id, s.name, s.description, s.kind, s.price, s.starts_on AS "startsOn", s.ends_on AS "endsOn", s.event_ids AS "eventIds", s.max_events AS "maxEvents", s.capacity, s.is_active AS "isActive", (SELECT count(*)::int FROM property.ticket_season_pass p WHERE p.season_id=s.id AND p.status='active') AS sold FROM property.ticket_season s ORDER BY s.name`); }
  async saveSeason(council: string, user: string | null, dto: any) {
    const name = String(dto.name || '').trim(); if (!name) throw new BadRequestException('Name the season or bundle.');
    const kind = dto.kind === 'bundle' ? 'bundle' : 'season';
    const ids: string[] = Array.isArray(dto.eventIds) ? dto.eventIds : [];
    if (kind === 'bundle' && ids.length < 2) throw new BadRequestException('A bundle is two or more events.');
    if (kind === 'season' && !(Number(dto.maxEvents) > 0)) throw new BadRequestException('A season pass covers a number of events: say how many.');
    if (kind === 'season' && !ids.length && !(D.test(dto.startsOn || '') && D.test(dto.endsOn || ''))) throw new BadRequestException('A season covers the events in a period, or a list of events.');
    const vals = [name, dto.description || null, kind, r2(dto.price), dto.startsOn || null, dto.endsOn || null, ids, kind === 'season' ? Number(dto.maxEvents) : null, dto.capacity ? Number(dto.capacity) : null, dto.isActive !== false];
    return this.tenant.withUser(council, user, async (c) => ({ id: (dto.id
      ? await c.query(`UPDATE property.ticket_season SET name=$2, description=$3, kind=$4, price=$5, starts_on=$6, ends_on=$7, event_ids=$8, max_events=$9, capacity=$10, is_active=$11 WHERE id=$1 RETURNING id`, [dto.id, ...vals])
      : await c.query(`INSERT INTO property.ticket_season (name, description, kind, price, starts_on, ends_on, event_ids, max_events, capacity, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, vals)).rows[0].id }));
  }

  /** A season pass holder takes a ticket for one of the season's events. */
  async redeemPass(council: string, user: string | null, passId: string, dto: any, opts: { customerId?: string } = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const p = (await c.query(`SELECT p.*, s.kind, s.max_events, s.starts_on, s.ends_on, s.event_ids, s.name FROM property.ticket_season_pass p JOIN property.ticket_season s ON s.id=p.season_id WHERE p.id=$1 FOR UPDATE OF p`, [passId])).rows[0];
      if (!p || (opts.customerId && p.customer_id !== opts.customerId)) throw new NotFoundException('That pass is not on your account.');
      if (p.status !== 'active' || p.kind !== 'season') throw new BadRequestException('Only an active season pass is used for events one at a time.');
      if (p.events_used >= p.max_events) throw new BadRequestException(`This pass has been used for all ${p.max_events} events.`);
      const ev = (await c.query(`SELECT * FROM property.ticket_event WHERE id=$1 FOR UPDATE`, [dto.eventId])).rows[0];
      if (!ev || !['on_sale', 'sales_closed'].includes(ev.status)) throw new BadRequestException('That event is not on sale.');
      const inSeason = (p.event_ids || []).length ? p.event_ids.includes(ev.id) : (new Date(ev.starts_at) >= new Date(p.starts_on) && new Date(ev.starts_at) <= new Date(new Date(p.ends_on).getTime() + 86400000));
      if (!inSeason) throw new BadRequestException(`${ev.title} is not part of ${p.name}.`);
      if ((await c.query(`SELECT 1 FROM property.ticket WHERE season_pass_id=$1 AND event_id=$2 AND status IN ('valid','checked_in')`, [passId, ev.id])).rowCount) throw new BadRequestException('This pass already has a ticket for that event.');
      if (ev.seat_map_id && !dto.seatId) throw new BadRequestException('Seats are allocated for this event: choose a seat.');
      let seatLabel: string | null = null;
      const tnum = (await c.query(`SELECT meta.next_sequence_value('TICKET_NUMBER') AS v`)).rows[0].v;
      const tk = (await c.query(`INSERT INTO property.ticket (ticket_number, order_id, event_id, type_name, price_paid, admits, season_pass_id, holder_name, qr_token, status) VALUES ($1,$2,$3,$4,0,1,$5,$6,$7,'valid') RETURNING id`,
        [tnum, p.order_id, ev.id, `Season: ${p.name}`, passId, p.holder_name, crypto.randomBytes(18).toString('base64url')])).rows[0];
      if (dto.seatId) {
        const seat = (await c.query(`SELECT * FROM property.ticket_seat WHERE id=$1 AND map_id=$2`, [dto.seatId, ev.seat_map_id])).rows[0];
        if (!seat) throw new BadRequestException('That seat is not in this venue\'s seating.');
        const st = (await c.query(`INSERT INTO property.ticket_event_seat (event_id, seat_id, status, ticket_id) VALUES ($1,$2,'sold',$3) ON CONFLICT (event_id, seat_id) DO UPDATE SET status='sold', ticket_id=EXCLUDED.ticket_id WHERE property.ticket_event_seat.status='available' RETURNING status`, [ev.id, seat.id, tk.id])).rows[0];
        if (!st) throw new BadRequestException('That seat has just been taken.');
        seatLabel = `${seat.section}, row ${seat.row_label}, seat ${seat.seat_number}`;
        await c.query(`UPDATE property.ticket SET seat_id=$2, seat_label=$3 WHERE id=$1`, [tk.id, seat.id, seatLabel]);
      }
      if (ev.capacity != null) { const n = Number((await c.query(`SELECT COALESCE(sum(admits),0)::int AS n FROM property.ticket WHERE event_id=$1 AND status IN ('held','valid','checked_in')`, [ev.id])).rows[0].n); if (n > ev.capacity) throw new BadRequestException(`${ev.title} is sold out.`); }
      await c.query(`UPDATE property.ticket_season_pass SET events_used=events_used+1 WHERE id=$1`, [passId]);
      return { ticketId: tk.id, ticketNumber: tnum, event: ev.title, seat: seatLabel, eventsLeft: p.max_events - p.events_used - 1 };
    });
  }

  /* ---- Reports ------------------------------------------------------------------ */
  async report(council: string, eventId: string) {
    const ev = await this.getEvent(council, eventId);
    const byType = (await this.tenant.query<any>(council,
      `SELECT t.type_name AS type, count(*) FILTER (WHERE t.status IN ('valid','checked_in'))::int AS sold, count(*) FILTER (WHERE t.status='checked_in')::int AS "checkedIn",
              count(*) FILTER (WHERE t.status IN ('refunded','credited'))::int AS returned, COALESCE(sum(t.price_paid) FILTER (WHERE t.status IN ('valid','checked_in','refunded','credited')),0) AS gross, COALESCE(sum(t.refunded_amount),0) AS refunded,
              count(*) FILTER (WHERE t.window_id IS NOT NULL AND t.status IN ('valid','checked_in'))::int AS "earlyBird"
         FROM property.ticket t WHERE t.event_id=$1 GROUP BY t.type_name ORDER BY t.type_name`, [eventId])).map((x) => ({ ...x, gross: r2(x.gross), refunded: r2(x.refunded), net: r2(x.gross - x.refunded) }));
    const byChannel = (await this.tenant.query<any>(council,
      `SELECT o.channel, count(DISTINCT o.id)::int AS orders, count(t.id) FILTER (WHERE t.status IN ('valid','checked_in'))::int AS tickets, COALESCE(sum(t.price_paid - t.refunded_amount) FILTER (WHERE t.status IN ('valid','checked_in','refunded','credited')),0) AS net
         FROM property.ticket_order o JOIN property.ticket t ON t.order_id=o.id WHERE t.event_id=$1 AND o.status IN ('paid','part_refunded','refunded') GROUP BY o.channel ORDER BY o.channel`, [eventId])).map((x) => ({ ...x, net: r2(x.net) }));
    return { event: { id: ev.id, eventNumber: ev.eventNumber, title: ev.title, startsAt: ev.startsAt, capacity: ev.capacity }, byType, byChannel,
      totals: { sold: byType.reduce((t, x) => t + x.sold, 0), checkedIn: byType.reduce((t, x) => t + x.checkedIn, 0), net: r2(byType.reduce((t, x) => t + x.net, 0)) } };
  }
  async creditsOutstanding(council: string) {
    const [r] = await this.tenant.query<any>(council, `SELECT COALESCE(sum(remaining),0) AS held, count(*) FILTER (WHERE remaining > 0)::int AS n, COALESCE(sum(remaining) FILTER (WHERE expires_on < current_date),0) AS expired FROM property.ticket_credit`);
    return { held: r2(r.held), credits: r.n, expired: r2(r.expired) };
  }

  /** Everything a customer has bought, here and on the external platform. */
  async customerTickets(council: string, customerId: string) {
    const orders = await this.orders(council, { customerId });
    const external = await this.tenant.query<any>(council, `SELECT s.platform, s.external_id AS "externalId", e.title AS event, e.starts_at AS "startsAt", s.quantity, s.amount, s.purchased_at AS "purchasedAt" FROM property.ticket_external_sale s LEFT JOIN property.ticket_external_event e ON e.platform=s.platform AND e.external_id=s.external_event_id WHERE s.customer_id=$1 ORDER BY s.purchased_at DESC`, [customerId]);
    return { orders, external: external.map((x) => ({ ...x, amount: r2(x.amount) })), credits: await this.credits(council, customerId) };
  }

  /* ---- Another ticketing platform (BR-T0) ----------------------------------------- */
  async externalSync(council: string, user: string | null) {
    const s = await this.cfg(council);
    if (!s.external_base_url || !s.external_platform) throw new BadRequestException('Name the ticketing platform and give its API address first.');
    const key = s.external_secret ? await secrets.readOrNull(this.tenant, council, SEC.external(council), s.external_secret) : null;
    if (!key) throw new BadRequestException('The ticketing platform\'s key is not set.');
    const fm = s.external_field_map || {};
    const get = async (path: string) => {
      const url = await assertConfiguredUrl(`${String(s.external_base_url).replace(/\/$/, '')}${path}`, 'ticketing platform', { requireHttps: true, when: 'sending' });
      const h: Record<string, string> = { accept: 'application/json' };
      h[s.external_auth_header || 'Authorization'] = s.external_auth_type === 'bearer' ? `Bearer ${key}` : s.external_auth_type === 'basic' ? `Basic ${Buffer.from(key).toString('base64')}` : key;
      const r = await fetchWithTimeout(url.toString(), { headers: h, timeoutMs: 60_000 });
      if (!r.ok) throw new BadRequestException(`${s.external_platform} answered HTTP ${r.status} for ${path}.`);
      const data: any = await r.json();
      const list = Array.isArray(data) ? data : pick(data, fm.items || 'items') ?? data?.data ?? data?.results;
      return Array.isArray(list) ? list : [];
    };
    let events = 0, sales = 0, matched = 0;
    await this.tenant.withUser(council, user, async (c) => {
      if (s.external_events_path) for (const e of await get(s.external_events_path)) {
        const id = String(pick(e, fm.eventId) ?? '').trim(); if (!id) continue;
        await c.query(`INSERT INTO property.ticket_external_event (platform, external_id, title, starts_at, venue) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (platform, external_id) DO UPDATE SET title=EXCLUDED.title, starts_at=EXCLUDED.starts_at, venue=EXCLUDED.venue, synced_at=now()`,
          [s.external_platform, id, pick(e, fm.eventTitle) ?? null, pick(e, fm.eventStart) || null, pick(e, fm.eventVenue) ?? null]); events++;
      }
      if (s.external_sales_path) for (const x of await get(s.external_sales_path)) {
        const id = String(pick(x, fm.saleId) ?? '').trim(); if (!id) continue;
        const email = String(pick(x, fm.buyerEmail) ?? '').trim().toLowerCase();
        const cust = email ? (await c.query(`SELECT id FROM property.customer WHERE lower(email)=$1 ORDER BY created_at LIMIT 1`, [email])).rows[0] : null;
        if (cust) matched++;
        await c.query(`INSERT INTO property.ticket_external_sale (platform, external_id, external_event_id, buyer_name, buyer_email, customer_id, quantity, amount, purchased_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
                       ON CONFLICT (platform, external_id) DO UPDATE SET external_event_id=EXCLUDED.external_event_id, buyer_name=EXCLUDED.buyer_name, buyer_email=EXCLUDED.buyer_email, customer_id=COALESCE(EXCLUDED.customer_id, property.ticket_external_sale.customer_id), quantity=EXCLUDED.quantity, amount=EXCLUDED.amount, purchased_at=EXCLUDED.purchased_at, synced_at=now()`,
          [s.external_platform, id, String(pick(x, fm.saleEventId) ?? '') || null, pick(x, fm.buyerName) ?? null, email || null, cust?.id || null, Math.max(1, Number(pick(x, fm.quantity)) || 1), r2(pick(x, fm.amount)), pick(x, fm.purchasedAt) || null]); sales++;
      }
      await c.query(`UPDATE property.ticketing_settings SET external_last_sync=now() WHERE id=1`);
    });
    return { platform: s.external_platform, events, sales, matchedToCustomers: matched };
  }
  externalReport(council: string) {
    return this.tenant.query(council, `SELECT e.platform, e.external_id AS "externalId", e.title, e.starts_at AS "startsAt", e.venue, COALESCE(sum(s.quantity),0)::int AS tickets, COALESCE(sum(s.amount),0)::float AS gross, count(DISTINCT s.customer_id)::int AS customers
                                         FROM property.ticket_external_event e LEFT JOIN property.ticket_external_sale s ON s.platform=e.platform AND s.external_event_id=e.external_id GROUP BY e.platform, e.external_id, e.title, e.starts_at, e.venue ORDER BY e.starts_at DESC NULLS LAST`);
  }

  /* ---- Residents ------------------------------------------------------------------ */
  async residentEvents(council: string) {
    await this.assertOn(council);
    const rows = await this.events(council, { status: 'on_sale' });
    const now = Date.now();
    const evs = await this.tenant.query<any>(council, `SELECT id, online, sales_open_at, sales_close_at, starts_at, description FROM property.ticket_event WHERE status='on_sale' AND online`);
    const ok = new Map(evs.filter((e) => (!e.sales_close_at || new Date(e.sales_close_at).getTime() > now) && new Date(e.starts_at).getTime() > now - 3 * 3600_000).map((e) => [e.id, e]));
    return rows.filter((r) => ok.has(r.id)).map((r) => ({ id: r.id, title: r.title, venue: r.venue, startsAt: r.startsAt, seated: r.seated, description: ok.get(r.id).description || null, salesOpenAt: iso(ok.get(r.id).sales_open_at) }));
  }
  async residentOrders(council: string, customerId: string) {
    const list = await this.orders(council, { customerId });
    return list.filter((o) => o.status !== 'cancelled');
  }
  assertCustomer(p: { customerId?: string | null }) { if (!p?.customerId) throw new ForbiddenException('Sign in to buy tickets.'); return p.customerId; }
}

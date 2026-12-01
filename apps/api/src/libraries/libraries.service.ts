import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import * as net from 'net';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { NotificationsService } from '../notifications/notifications.service';
import { assertConfiguredUrl, fetchWithTimeout } from '../common/http-client';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';
import { secrets } from '../identity/secret-store';
import { LIBRARY_SECRET } from './library-secret';

/* =============================================================================
 * LIBRARIES (build 43, BKG-11)
 *
 *   MEMBERSHIP  a connector to the library management system: SIP2 (the
 *               protocol every major system speaks, Spydus and Sierra included)
 *               or a REST lookup where the vendor offers one. A member number
 *               given at booking is checked; a current member gets the member
 *               rate (the fee category the council sets), and anyone else is
 *               offered the guest rate. Off until configured.
 *   LOANS       laptops, kits and other equipment lent from a branch, each with
 *               how many there are and how long a loan runs. A request takes one
 *               if one is free and holds it for collection; otherwise the
 *               borrower joins the waitlist, and a return offers the item to the
 *               next person in line.
 *   EVENTS      a library event can carry the reference of its entry in the
 *               library's own catalogue (Venue Hire, Programs).
 *
 * Only the last four characters of a member number are ever kept.
 * ===========================================================================*/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const txt = (v: any, n = 200): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, n) : null; };
export const mask = (n: string) => { const s = String(n || '').replace(/\s/g, ''); return s.length <= 4 ? `****${s}` : `****${s.slice(-4)}`; };
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (ymd: string, n: number) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const LOAN_LABEL: Record<string, string> = { waitlisted: 'On the waitlist', reserved: 'Ready to collect', out: 'On loan', returned: 'Returned', cancelled: 'Cancelled' };

/* ---- SIP2 ------------------------------------------------------------------ */
export function sipChecksum(msg: string): string {
  let sum = 0; for (let i = 0; i < msg.length; i++) sum += msg.charCodeAt(i);
  return ((-sum) & 0xffff).toString(16).toUpperCase().padStart(4, '0');
}
const sipDate = (d = new Date()) => { const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}    ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
export function sipFrame(body: string, seq: number) { const m = `${body}AY${seq % 10}AZ`; return `${m}${sipChecksum(m)}\r`; }
export function sipFields(resp: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of resp.split('|')) { const k = part.slice(0, 2); if (/^[A-Z]{2}$/.test(k) && !(k in out)) out[k] = part.slice(2); }
  return out;
}

@Injectable()
export class LibrariesService implements OnModuleInit {
  private readonly log = new Logger('Libraries');
  constructor(private readonly tenant: TenantService, @Optional() private readonly maintenance?: MaintenanceService, @Optional() private readonly notifications?: NotificationsService) {}

  onModuleInit() {
    this.maintenance?.onCouncilTick('library.holds', async (council) => { await this.expireHolds(council).catch(() => undefined); });
  }

  // ================================================================ settings
  private async raw(council: string) { const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.library_settings WHERE id=1`); return s || {}; }
  async settings(council: string) {
    const s = await this.raw(council);
    const cats = await this.tenant.query<any>(council, `SELECT id, name FROM property.venue_fee_category WHERE id = ANY($1::uuid[])`, [[s.member_fee_category_id, s.guest_fee_category_id].filter(Boolean)]);
    const name = (id: string) => cats.find((c) => c.id === id)?.name || null;
    return { enabled: !!s.enabled, protocol: s.protocol || 'sip2', vendor: s.vendor || '', sipHost: s.sip_host || '', sipPort: s.sip_port || null, sipInstitution: s.sip_institution || '', sipLoginUser: s.sip_login_user || '',
      restBaseUrl: s.rest_base_url || '', secretSet: !!s.secret, timeoutMs: s.timeout_ms, memberFeeCategoryId: s.member_fee_category_id, memberFeeCategory: name(s.member_fee_category_id),
      guestFeeCategoryId: s.guest_fee_category_id, guestFeeCategory: name(s.guest_fee_category_id),
      mode: s.enabled ? `Checking members with the library system by ${s.protocol === 'rest' ? 'its REST lookup' : 'SIP2'}.` : 'Off: member numbers are not checked, and library venues are booked at the rate the hirer chooses.' };
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    const sets: string[] = []; const vals: any[] = [];
    const set = (col: string, v: any) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
    if (typeof dto?.enabled === 'boolean') set('enabled', dto.enabled);
    if (dto?.protocol !== undefined) { if (!['sip2', 'rest'].includes(dto.protocol)) throw new BadRequestException('The library system is reached by SIP2 or REST.'); set('protocol', dto.protocol); }
    if (dto?.vendor !== undefined) set('vendor', txt(dto.vendor, 60));
    if (dto?.sipHost !== undefined) { const h = txt(dto.sipHost, 200); if (h && !/^[A-Za-z0-9.-]+$/.test(h)) throw new BadRequestException('Give the SIP2 host as a name or address, without http://.'); set('sip_host', h); }
    if (dto?.sipPort !== undefined) { const p = dto.sipPort === '' || dto.sipPort == null ? null : Math.round(Number(dto.sipPort)); if (p != null && !(p > 0 && p < 65536)) throw new BadRequestException('The SIP2 port is a number up to 65535.'); set('sip_port', p); }
    if (dto?.sipInstitution !== undefined) set('sip_institution', txt(dto.sipInstitution, 60));
    if (dto?.sipLoginUser !== undefined) set('sip_login_user', txt(dto.sipLoginUser, 60));
    if (dto?.restBaseUrl !== undefined) { const u = txt(dto.restBaseUrl, 300); if (u) await assertConfiguredUrl(u, 'library system', { requireHttps: true, when: 'saving' }); set('rest_base_url', u); }
    if (dto?.timeoutMs !== undefined) set('timeout_ms', Math.max(500, Math.min(30000, Math.round(Number(dto.timeoutMs) || 5000))));
    for (const [k, col] of [['memberFeeCategoryId', 'member_fee_category_id'], ['guestFeeCategoryId', 'guest_fee_category_id']] as const) {
      if (dto?.[k] !== undefined) set(col, dto[k] && UUID.test(String(dto[k])) ? dto[k] : null);
    }
    if (dto?.secret) set('secret', await secrets.seal(this.tenant, council, LIBRARY_SECRET(council), String(dto.secret).slice(0, 2000)));
    const cur = await this.raw(council);
    const merged = { ...cur, protocol: dto?.protocol ?? cur.protocol, sip_host: dto?.sipHost ?? cur.sip_host, sip_port: dto?.sipPort ?? cur.sip_port, rest_base_url: dto?.restBaseUrl ?? cur.rest_base_url };
    if (dto?.enabled === true) {
      if (merged.protocol === 'sip2' && (!merged.sip_host || !merged.sip_port)) throw new BadRequestException('Give the SIP2 host and port before switching the connection on.');
      if (merged.protocol === 'rest' && !merged.rest_base_url) throw new BadRequestException('Give the REST address before switching the connection on.');
    }
    if (sets.length) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.library_settings SET ${sets.join(', ')}, updated_at=now() WHERE id=1`, vals));
    return this.settings(council);
  }

  // ================================================================ the member check
  private async sip2(council: string, s: any, member: string, pin?: string | null): Promise<{ valid: boolean; name?: string | null; message: string }> {
    await secrets.ensureMigrated(this.tenant, council).catch(() => 'legacy' as const);
    const secret = s.secret ? await secrets.readOrNull(this.tenant, council, LIBRARY_SECRET(council), s.secret) : null;
    const timeout = Number(s.timeout_ms || 5000);
    const send = (sock: net.Socket, frame: string) => new Promise<string>((resolve, reject) => {
      let buf = '';
      const onData = (d: Buffer) => { buf += d.toString('latin1'); const i = buf.indexOf('\r'); if (i >= 0) { sock.off('data', onData); resolve(buf.slice(0, i)); } };
      sock.on('data', onData); sock.write(frame, 'latin1', (e) => { if (e) reject(e); });
    });
    const sock = await new Promise<net.Socket>((resolve, reject) => {
      const so = net.connect({ host: s.sip_host, port: Number(s.sip_port) }, () => resolve(so));
      so.setTimeout(timeout, () => { so.destroy(new Error(`The library system did not answer within ${timeout / 1000} seconds.`)); });
      so.on('error', reject);
    });
    try {
      let seq = 0;
      if (s.sip_login_user) {
        const login = await send(sock, sipFrame(`9300CN${s.sip_login_user}|CO${secret || ''}|CP${s.sip_institution || ''}|`, seq++));
        if (!/^941/.test(login)) return { valid: false, message: 'The library system refused the SIP2 sign in.' };
      }
      const resp = await send(sock, sipFrame(`23001${sipDate()}AO${s.sip_institution || ''}|AA${member}|AC${secret && !s.sip_login_user ? secret : ''}|AD${pin || ''}|`, seq++));
      if (!/^24/.test(resp)) return { valid: false, message: 'The library system gave an answer that is not a SIP2 patron status.' };
      const f = sipFields(resp.slice(37));
      const blocked = /Y/.test(resp.slice(2, 16).slice(0, 4));
      const valid = f.BL === 'Y' && !blocked && (!pin || f.CQ !== 'N');
      return { valid, name: f.AE || null, message: valid ? 'A current library member.' : f.BL !== 'Y' ? 'The library system does not know that member number.' : blocked ? 'The library system says the membership is blocked.' : 'The PIN does not match.' };
    } finally { sock.destroy(); }
  }
  private async rest(council: string, s: any, member: string): Promise<{ valid: boolean; name?: string | null; message: string }> {
    await assertConfiguredUrl(s.rest_base_url, 'library system', { requireHttps: true, when: 'sending' });
    await secrets.ensureMigrated(this.tenant, council).catch(() => 'legacy' as const);
    const secret = s.secret ? await secrets.readOrNull(this.tenant, council, LIBRARY_SECRET(council), s.secret) : null;
    const res = await fetchWithTimeout(`${String(s.rest_base_url).replace(/\/+$/, '')}/patrons/${encodeURIComponent(member)}`, { headers: { Accept: 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) }, timeoutMs: Number(s.timeout_ms || 5000) } as any);
    if (res.status === 404) return { valid: false, message: 'The library system does not know that member number.' };
    if (res.status >= 300) throw new Error(`The library system answered ${res.status}.`);
    const j: any = await res.json().catch(() => ({}));
    const expired = j?.expires && Date.parse(j.expires) < Date.now();
    const valid = j?.valid !== false && !j?.blocked && !expired;
    return { valid, name: j?.name || null, message: valid ? 'A current library member.' : expired ? 'The membership has expired.' : 'The library system says the membership is not current.' };
  }

  /** Check a member number with the library system. Never throws for a bad number; says why. */
  async check(council: string, memberNumber: string, opts: { customerId?: string | null; userId?: string | null; pin?: string | null } = {}) {
    const s = await this.raw(council);
    const member = String(memberNumber || '').replace(/\s/g, '').slice(0, 40);
    const cats = { member: s.member_fee_category_id || null, guest: s.guest_fee_category_id || null };
    if (!s.enabled) return { checked: false, valid: false, rate: 'guest' as const, feeCategoryId: cats.guest, engine: 'off', message: 'Member numbers are not checked here; the guest rate applies.' };
    if (!/^[A-Za-z0-9-]{3,40}$/.test(member)) return { checked: true, valid: false, rate: 'guest' as const, feeCategoryId: cats.guest, engine: s.protocol, message: 'That does not look like a library member number. You can book at the guest rate.' };
    const gate = await outboundGateFor(council, 'library', s.protocol === 'rest' ? s.rest_base_url : s.sip_host);
    if (!gate.allowed) { await recordWithheld(council, gate, { target: s.sip_host || s.rest_base_url, summary: `library member check ${mask(member)}` }); return { checked: false, valid: false, rate: 'guest' as const, feeCategoryId: cats.guest, engine: 'withheld', message: `The library system could not be asked: ${gate.reason}` }; }
    let r: { valid: boolean; name?: string | null; message: string };
    try { r = s.protocol === 'rest' ? await this.rest(council, s, member) : await this.sip2(council, s, member, opts.pin); }
    catch (e: any) { r = { valid: false, message: `The library system could not be reached (${String(e?.message || e).slice(0, 120)}). You can book at the guest rate.` }; }
    await this.tenant.withUser(council, opts.userId || null, (c) => c.query(`INSERT INTO property.library_check (member_mask, valid, engine, message, customer_id, checked_by) VALUES ($1,$2,$3,$4,$5,$6)`,
      [mask(member), r.valid, s.protocol, r.message.slice(0, 300), opts.customerId || null, opts.userId || null])).catch(() => undefined);
    return { checked: true, valid: r.valid, rate: (r.valid ? 'member' : 'guest') as 'member' | 'guest', feeCategoryId: r.valid ? cats.member : cats.guest, engine: s.protocol,
      memberMask: mask(member), message: r.valid ? `${r.message} The member rate applies.` : `${r.message} You can book at the guest rate.` };
  }
  async test(council: string, memberNumber: string, user: string | null) {
    if (!txt(memberNumber)) throw new BadRequestException('Give a member number to try.');
    return this.check(council, memberNumber, { userId: user });
  }
  async checks(council: string) {
    return this.tenant.query(council, `SELECT k.member_mask AS "memberMask", k.valid, k.engine, k.message, k.checked_at AS "checkedAt", u.display_name AS "by" FROM property.library_check k LEFT JOIN platform.app_user u ON u.id=k.checked_by ORDER BY k.checked_at DESC LIMIT 200`);
  }

  /** For a venue booking at a library venue: the fee category the member check decides. */
  async rateForBooking(council: string, venueId: string, dto: { libraryMemberNumber?: string | null; libraryGuest?: boolean }, who: { customerId?: string | null; userId?: string | null }) {
    const [v] = await this.tenant.query<any>(council, `SELECT library_rates FROM property.venue WHERE id=$1`, [venueId]);
    if (!v?.library_rates) return null;
    const s = await this.raw(council);
    if (!s.enabled) return null;
    if (dto.libraryMemberNumber) {
      const r = await this.check(council, dto.libraryMemberNumber, who);
      if (r.valid) return { feeCategoryId: r.feeCategoryId, rate: 'member', mask: r.memberMask };
      if (!dto.libraryGuest) throw new BadRequestException(`${r.message} Choose to book as a guest to go ahead.`);
      return { feeCategoryId: s.guest_fee_category_id || null, rate: 'guest', mask: r.memberMask || null };
    }
    return { feeCategoryId: s.guest_fee_category_id || null, rate: 'guest', mask: null };
  }

  /** Which venues are library venues, priced at the member or guest rate. */
  async libraryVenues(council: string) {
    return this.tenant.query(council, `SELECT id, name, library_rates AS "libraryRates" FROM property.venue WHERE is_active AND NOT COALESCE(is_internal,false) AND COALESCE(is_bookable,true) ORDER BY name`);
  }
  async setLibraryVenues(council: string, user: string | null, venueIds: string[]) {
    const ids = (Array.isArray(venueIds) ? venueIds : []).filter((v) => UUID.test(String(v)));
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.venue SET library_rates = (id = ANY($1::uuid[])) WHERE library_rates IS DISTINCT FROM (id = ANY($1::uuid[]))`, [ids]));
    return this.libraryVenues(council);
  }

  // ================================================================ items and loans
  async items(council: string, opts: { activeOnly?: boolean } = {}) {
    return this.tenant.query(council,
      `SELECT i.id, i.code, i.name, i.kind, i.branch_venue_id AS "branchId", v.name AS branch, i.quantity, i.loan_days AS "loanDays", i.hold_days AS "holdDays", i.members_only AS "membersOnly", i.description, i.is_active AS "isActive",
              (SELECT count(*)::int FROM property.library_loan l WHERE l.item_id=i.id AND l.status IN ('reserved','out')) AS "inUse",
              (SELECT count(*)::int FROM property.library_loan l WHERE l.item_id=i.id AND l.status='waitlisted') AS waiting
         FROM property.library_item i LEFT JOIN property.venue v ON v.id=i.branch_venue_id ${opts.activeOnly ? 'WHERE i.is_active' : ''} ORDER BY i.name`);
  }
  async saveItem(council: string, user: string | null, dto: any) {
    const name = txt(dto?.name, 120);
    if (!name) throw new BadRequestException('Give the item a name, such as Laptop or STEM kit.');
    const kind = ['laptop', 'kit', 'equipment', 'other'].includes(dto?.kind) ? dto.kind : 'equipment';
    const vals = [name, kind, dto?.branchId && UUID.test(String(dto.branchId)) ? dto.branchId : null, Math.max(0, Math.min(1000, Math.round(Number(dto?.quantity ?? 1)))),
      Math.max(1, Math.min(365, Math.round(Number(dto?.loanDays) || 14))), Math.max(1, Math.min(30, Math.round(Number(dto?.holdDays) || 3))), dto?.membersOnly !== false, txt(dto?.description, 1000), dto?.isActive !== false];
    const id = await this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const r = await c.query(`UPDATE property.library_item SET name=$2, kind=$3, branch_venue_id=$4, quantity=$5, loan_days=$6, hold_days=$7, members_only=$8, description=$9, is_active=$10 WHERE id=$1 RETURNING id`, [dto.id, ...vals]);
        if (!r.rowCount) throw new NotFoundException('That item was not found.');
        return dto.id;
      }
      const code = (txt(dto?.code, 30) || name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
      return (await c.query(`INSERT INTO property.library_item (code, name, kind, branch_venue_id, quantity, loan_days, hold_days, members_only, description, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [code, ...vals])).rows[0].id;
    }).catch((e: any) => { if (e?.code === '23505') throw new BadRequestException('An item with that code already exists.'); throw e; });
    await this.promote(council, id, user);
    return (await this.items(council)).find((i: any) => i.id === id);
  }
  private loanShape(r: any) {
    return { id: r.id, reference: r.reference, itemId: r.item_id, item: r.item, status: r.status, statusLabel: LOAN_LABEL[r.status], memberMask: r.member_mask, borrower: r.borrower || null,
      requestedAt: r.requested_at, reservedUntil: r.reserved_until, outAt: r.out_at, dueOn: r.due_on, returnedAt: r.returned_at, position: r.position ?? null, overdue: r.status === 'out' && r.due_on && String(r.due_on).slice(0, 10) < today() };
  }
  async loans(council: string, q: any = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT l.*, i.name AS item, cu.full_name AS borrower,
              CASE WHEN l.status='waitlisted' THEN (SELECT count(*)::int FROM property.library_loan w WHERE w.item_id=l.item_id AND w.status='waitlisted' AND w.requested_at <= l.requested_at) END AS position
         FROM property.library_loan l JOIN property.library_item i ON i.id=l.item_id LEFT JOIN property.customer cu ON cu.id=l.customer_id
        WHERE ($1::text IS NULL OR l.status=$1) AND ($2::uuid IS NULL OR l.item_id=$2) ORDER BY l.requested_at DESC LIMIT 1000`,
      [q.status || null, q.itemId && UUID.test(q.itemId) ? q.itemId : null]);
    return rows.map((r) => this.loanShape(r));
  }
  /** A request: reserved if one is free, otherwise on the waitlist. */
  async request(council: string, who: { customerId?: string | null; userId?: string | null }, dto: any) {
    const [item] = await this.tenant.query<any>(council, `SELECT * FROM property.library_item WHERE id=$1 AND is_active`, [UUID.test(String(dto?.itemId)) ? dto.itemId : null]);
    if (!item) throw new NotFoundException('That item was not found.');
    const customerId = who.customerId || (dto?.customerId && UUID.test(String(dto.customerId)) ? dto.customerId : null);
    let memberMask: string | null = null;
    if (item.members_only) {
      const s = await this.raw(council);
      if (s.enabled) {
        if (!dto?.memberNumber) throw new BadRequestException('This item is lent to library members. Give your member number.');
        const r = await this.check(council, dto.memberNumber, { customerId, userId: who.userId || null });
        if (!r.valid) throw new BadRequestException(r.message.replace(' You can book at the guest rate.', ' Only members can borrow this item.'));
        memberMask = r.memberMask || null;
      } else if (dto?.memberNumber) memberMask = mask(dto.memberNumber);
    }
    if (customerId && (await this.tenant.query(council, `SELECT 1 FROM property.library_loan WHERE item_id=$1 AND customer_id=$2 AND status IN ('waitlisted','reserved','out')`, [item.id, customerId])).length) {
      throw new BadRequestException('You already have this item on loan, waiting or on hold.');
    }
    const id = await this.tenant.withUser(council, who.userId || null, async (c) => {
      await c.query(`SELECT id FROM property.library_item WHERE id=$1 FOR UPDATE`, [item.id]);
      const used = Number((await c.query(`SELECT count(*)::int AS n FROM property.library_loan WHERE item_id=$1 AND status IN ('reserved','out')`, [item.id])).rows[0].n);
      const waiting = Number((await c.query(`SELECT count(*)::int AS n FROM property.library_loan WHERE item_id=$1 AND status='waitlisted'`, [item.id])).rows[0].n);
      const free = used < Number(item.quantity) && waiting === 0;
      const ref = (await c.query(`SELECT meta.next_ref('seq_library_loan','LL-',5) AS r`)).rows[0].r;
      return (await c.query(`INSERT INTO property.library_loan (reference, item_id, customer_id, member_mask, status, reserved_until, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [ref, item.id, customerId, memberMask, free ? 'reserved' : 'waitlisted', free ? addDays(today(), Number(item.hold_days)) : null, txt(dto?.notes, 500), who.userId || null])).rows[0].id;
    });
    return this.loan(council, id);
  }
  async loan(council: string, id: string) {
    const rows = await this.loans(council, {});
    const l = rows.find((x) => x.id === id);
    if (!l) throw new NotFoundException('That loan was not found.');
    return l;
  }
  async issue(council: string, user: string | null, id: string) {
    const [l] = await this.tenant.query<any>(council, `SELECT l.*, i.loan_days FROM property.library_loan l JOIN property.library_item i ON i.id=l.item_id WHERE l.id=$1`, [id]);
    if (!l) throw new NotFoundException('That loan was not found.');
    if (l.status !== 'reserved') throw new BadRequestException(l.status === 'waitlisted' ? 'This request is on the waitlist; no item is free for it yet.' : `A loan that is ${LOAN_LABEL[l.status].toLowerCase()} cannot be issued.`);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.library_loan SET status='out', out_at=now(), due_on=$2 WHERE id=$1`, [id, addDays(today(), Number(l.loan_days))]));
    return this.loan(council, id);
  }
  async giveBack(council: string, user: string | null, id: string) {
    const [l] = await this.tenant.query<any>(council, `SELECT * FROM property.library_loan WHERE id=$1`, [id]);
    if (!l) throw new NotFoundException('That loan was not found.');
    if (l.status !== 'out') throw new BadRequestException('Only an item on loan can be returned.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.library_loan SET status='returned', returned_at=now() WHERE id=$1`, [id]));
    const promoted = await this.promote(council, l.item_id, user);
    return { ...(await this.loan(council, id)), offeredTo: promoted };
  }
  async cancel(council: string, who: { customerId?: string | null; userId?: string | null }, id: string) {
    const [l] = await this.tenant.query<any>(council, `SELECT * FROM property.library_loan WHERE id=$1`, [UUID.test(String(id)) ? id : null]);
    if (!l || (who.customerId && l.customer_id !== who.customerId)) throw new NotFoundException('That loan was not found.');
    if (!['waitlisted', 'reserved'].includes(l.status)) throw new BadRequestException('Only a request waiting or on hold can be cancelled.');
    await this.tenant.withUser(council, who.userId || null, (c) => c.query(`UPDATE property.library_loan SET status='cancelled', cancelled_at=now() WHERE id=$1`, [l.id]));
    await this.promote(council, l.item_id, who.userId || null);
    return { cancelled: true };
  }
  /** While an item is free and somebody is waiting, the first in line is offered it. */
  private async promote(council: string, itemId: string, user: string | null): Promise<string[]> {
    const offered: string[] = [];
    for (let i = 0; i < 50; i++) {
      const next = await this.tenant.withUser(council, user, async (c) => {
        const [item] = (await c.query(`SELECT quantity, hold_days, name FROM property.library_item WHERE id=$1 FOR UPDATE`, [itemId])).rows;
        if (!item) return null;
        const used = Number((await c.query(`SELECT count(*)::int AS n FROM property.library_loan WHERE item_id=$1 AND status IN ('reserved','out')`, [itemId])).rows[0].n);
        if (used >= Number(item.quantity)) return null;
        const w = (await c.query(`SELECT id, reference, customer_id FROM property.library_loan WHERE item_id=$1 AND status='waitlisted' ORDER BY requested_at LIMIT 1`, [itemId])).rows[0];
        if (!w) return null;
        await c.query(`UPDATE property.library_loan SET status='reserved', reserved_until=$2 WHERE id=$1`, [w.id, addDays(today(), Number(item.hold_days))]);
        return { ...w, item: item.name, holdDays: item.hold_days };
      });
      if (!next) break;
      offered.push(next.reference);
      if (next.customer_id) await this.notifications?.notifyCustomer(council, { customerId: next.customer_id, title: `${next.item} is ready to collect`, body: `Your request ${next.reference} has come up. It is held for ${next.holdDays} days.`, moduleCode: 'venue', sourceRecordId: next.id }).catch(() => undefined);
    }
    return offered;
  }
  async expireHolds(council: string) {
    const gone = await this.tenant.query<any>(council, `UPDATE property.library_loan SET status='cancelled', cancelled_at=now(), notes=COALESCE(notes || ' ', '') || 'Not collected in time.' WHERE status='reserved' AND reserved_until < current_date RETURNING item_id`);
    for (const g of [...new Set(gone.map((x) => x.item_id))]) await this.promote(council, g as string, null);
    return gone.length;
  }

  // ================================================================ the resident app
  async portalHome(council: string, customerId: string) {
    const s = await this.raw(council);
    const items = (await this.items(council, { activeOnly: true })).map((i: any) => ({ id: i.id, name: i.name, kind: i.kind, branch: i.branch, loanDays: i.loanDays, membersOnly: i.membersOnly, description: i.description,
      available: Math.max(0, i.quantity - i.inUse) > 0 && i.waiting === 0, waiting: i.waiting }));
    const loans = (await this.tenant.query<any>(council,
      `SELECT l.*, i.name AS item, CASE WHEN l.status='waitlisted' THEN (SELECT count(*)::int FROM property.library_loan w WHERE w.item_id=l.item_id AND w.status='waitlisted' AND w.requested_at <= l.requested_at) END AS position
         FROM property.library_loan l JOIN property.library_item i ON i.id=l.item_id WHERE l.customer_id=$1 ORDER BY l.requested_at DESC LIMIT 100`, [customerId])).map((r) => this.loanShape(r));
    return { memberChecks: !!s.enabled, items, loans };
  }
}

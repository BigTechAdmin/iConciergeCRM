import { BadRequestException, ConflictException, Injectable, NotFoundException, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';
import { NotificationsService } from '../notifications/notifications.service';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { MaintenanceService } from '../jobs/maintenance.service';
import { VenueService } from './venue.service';
import { VenueExtrasService } from './venue-extras.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * VENUE EVENTS: PIPELINES, PROPOSALS AND CONTRACTS, CATERING, EVENT ORDERS,
 * RUN SHEETS AND REMINDER RULES (M18 BR-08 to BR-12; migration 0398)
 * ========================================================================== */
const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[ch]);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const when = (d: any) => (d ? new Date(d).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const QUEUE = 'venue.reminders';

@Injectable()
export class VenueEventsService implements OnModuleInit, OnApplicationBootstrap {
  private readonly queued = new Map<string, string>();
  constructor(private readonly tenant: TenantService, private readonly venue: VenueService, private readonly extras: VenueExtrasService, private readonly ar: ArService,
              private readonly notifications: NotificationsService, private readonly jobs: JobService, private readonly registry: JobRegistry, private readonly maintenance: MaintenanceService) {}

  onModuleInit(): void { this.registry.register(QUEUE, async ({ council, payload }) => this.runReminders(council, null, { asAt: payload?.asAt })); }
  onApplicationBootstrap(): void {
    this.maintenance.onCouncilTick(QUEUE, async (council) => {
      const today = new Date().toISOString().slice(0, 10);
      if (this.queued.get(council) === today) return;
      const any = await this.tenant.query(council, `SELECT 1 FROM property.venue_reminder_rule WHERE is_active LIMIT 1`).catch(() => [] as any[]);
      if (!any.length) { this.queued.set(council, today); return; }
      const key = `${QUEUE}:${council}:${today}`;
      const already = await this.tenant.query(council, `SELECT 1 FROM platform.job WHERE queue=$1 AND dedupe_key=$2 LIMIT 1`, [QUEUE, key]).catch(() => [] as any[]);
      if (!already.length) await this.jobs.enqueue(council, QUEUE, { asAt: today }, { dedupeKey: key, maxAttempts: 3, priority: 200 });
      this.queued.set(council, today);
    });
  }

  /* ---- BR-08: status pipelines ------------------------------------------------------- */
  /** The pipeline for a kind of event: its own, or the council's default. */
  async statuses(council: string, eventTypeId?: string | null) {
    const own = eventTypeId ? await this.tenant.query<any>(council, `SELECT * FROM property.venue_event_status WHERE event_type_id=$1 AND is_active ORDER BY seq`, [eventTypeId]) : [];
    const rows = own.length ? own : await this.tenant.query<any>(council, `SELECT * FROM property.venue_event_status WHERE event_type_id IS NULL AND is_active ORDER BY seq`);
    return rows.map((s) => ({ id: s.id, code: s.code, name: s.name, seq: s.seq, needsContract: s.needs_contract, isFinal: s.is_final, isCancelled: s.is_cancelled, own: !!own.length }));
  }
  /** Replaces a kind of event's pipeline (or the default) with the list given,
   *  in that order. */
  async savePipeline(council: string, user: string | null, eventTypeId: string | null, list: any[]) {
    const clean = (Array.isArray(list) ? list : []).map((s, i) => ({ code: String(s.code || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_'), name: String(s.name || '').trim(), seq: i + 1, needsContract: !!s.needsContract, isFinal: !!s.isFinal, isCancelled: !!s.isCancelled }));
    if (!clean.length || clean.some((s) => !s.code || !s.name)) throw new BadRequestException('Each status has a code and a name, and a pipeline has at least one.');
    if (new Set(clean.map((s) => s.code)).size !== clean.length) throw new BadRequestException('Two statuses cannot share a code.');
    return this.tenant.withUser(council, user, async (c) => {
      const used = (await c.query(`SELECT DISTINCT status_code FROM property.venue_event WHERE event_type_id IS NOT DISTINCT FROM $1`, [eventTypeId])).rows.map((r: any) => r.status_code);
      const missing = used.filter((u: string) => !clean.some((s) => s.code === u));
      if (missing.length) throw new ConflictException(`Events are at ${missing.join(', ')}; keep those statuses or move the events first.`);
      await c.query(`DELETE FROM property.venue_event_status WHERE event_type_id IS NOT DISTINCT FROM $1`, [eventTypeId]);
      for (const s of clean) await c.query(`INSERT INTO property.venue_event_status (event_type_id, code, name, seq, needs_contract, is_final, is_cancelled) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [eventTypeId, s.code, s.name, s.seq, s.needsContract, s.isFinal, s.isCancelled]);
      return { saved: clean.length };
    });
  }

  /* ---- Events ------------------------------------------------------------------------ */
  async pipeline(council: string, q: any = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT e.id, e.event_number AS "eventNumber", e.name, e.status_code AS status, e.is_major AS "isMajor", e.event_type_id AS "eventTypeId", t.name AS "eventType", e.starts_at AS "startsAt", e.attendees,
              COALESCE(cu.full_name, e.contact_name) AS hirer, (SELECT count(*)::int FROM property.venue_booking b WHERE b.event_id=e.id AND b.status NOT IN ('cancelled','declined','lapsed')) AS bookings
         FROM property.venue_event e LEFT JOIN property.venue_event_type t ON t.id=e.event_type_id LEFT JOIN property.customer cu ON cu.id=e.customer_id
        WHERE ($1::text IS NULL OR e.status_code=$1) ORDER BY e.starts_at NULLS LAST, e.created_at`, [q.status || null]);
    const stages = await this.statuses(council, null);
    return { stages: stages.map((s) => ({ ...s, events: rows.filter((r) => r.status === s.code) })), other: rows.filter((r) => !stages.some((s) => s.code === r.status)), events: rows };
  }
  async saveEvent(council: string, user: string | null, dto: any) {
    if (!String(dto.name || '').trim()) throw new BadRequestException('Name the event.');
    const f = (k: string) => (dto[k] === undefined ? undefined : dto[k] === '' ? null : dto[k]);
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const ex = (await c.query(`SELECT * FROM property.venue_event WHERE id=$1`, [dto.id])).rows[0];
        if (!ex) throw new NotFoundException('There is no such event.');
        if (dto.attendees !== undefined && Number(dto.attendees) !== Number(ex.attendees) && ex.final_numbers_cutoff && new Date().toISOString().slice(0, 10) > String(ex.final_numbers_cutoff instanceof Date ? ex.final_numbers_cutoff.toISOString() : ex.final_numbers_cutoff).slice(0, 10) && !dto.overrideCutoff)
          throw new ConflictException('Final numbers closed on the cut-off date. Tick the override to change them and say why.');
        const cols = ['name', 'event_type_id', 'is_major', 'customer_id', 'contact_name', 'contact_email', 'contact_phone', 'attendees', 'starts_at', 'ends_at', 'dietary_notes', 'setup_notes', 'staffing_notes', 'instructions', 'internal_teams', 'final_numbers_cutoff'];
        const keys = ['name', 'eventTypeId', 'isMajor', 'customerId', 'contactName', 'contactEmail', 'contactPhone', 'attendees', 'startsAt', 'endsAt', 'dietaryNotes', 'setupNotes', 'staffingNotes', 'instructions', 'internalTeams', 'finalNumbersCutoff'];
        const sets: string[] = [], vals: any[] = [dto.id];
        keys.forEach((k, i) => { const v = f(k); if (v !== undefined) { vals.push(k === 'isMajor' ? !!v : v); sets.push(`${cols[i]}=$${vals.length}`); } });
        if (sets.length) await c.query(`UPDATE property.venue_event SET ${sets.join(', ')}, updated_at=now() WHERE id=$1`, vals);
        if (dto.overrideCutoff && dto.attendees !== undefined) await c.query(`INSERT INTO property.venue_event_status_log (event_id, from_code, to_code, note, changed_by) VALUES ($1,$2,$2,$3,$4)`, [dto.id, ex.status_code, `Final numbers changed after the cut-off to ${dto.attendees}: ${dto.overrideReason || 'no reason given'}`, user]);
        return { id: dto.id };
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('VENUE_EVENT_NUMBER') AS n`)).rows[0].n;
      const first = (await this.statuses(council, dto.eventTypeId || null))[0];
      const id = (await c.query(`INSERT INTO property.venue_event (event_number, name, event_type_id, is_major, status_code, customer_id, contact_name, contact_email, contact_phone, attendees, starts_at, ends_at, dietary_notes, setup_notes, staffing_notes, instructions, internal_teams, final_numbers_cutoff, created_by)
                                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`,
        [num, String(dto.name).trim(), dto.eventTypeId || null, !!dto.isMajor, first?.code || 'enquiry', dto.customerId || null, dto.contactName || null, dto.contactEmail || null, dto.contactPhone || null, dto.attendees || null, dto.startsAt || null, dto.endsAt || null,
         dto.dietaryNotes || null, dto.setupNotes || null, dto.staffingNotes || null, dto.instructions || null, dto.internalTeams || null, dto.finalNumbersCutoff || null, user])).rows[0].id;
      await c.query(`INSERT INTO property.venue_event_status_log (event_id, from_code, to_code, note, changed_by) VALUES ($1,NULL,$2,'Event recorded',$3)`, [id, first?.code || 'enquiry', user]);
      return { id, eventNumber: num };
    });
  }
  async getEvent(council: string, id: string) {
    const [e] = await this.tenant.query<any>(council,
      `SELECT e.*, t.name AS event_type, cu.full_name AS customer_name FROM property.venue_event e LEFT JOIN property.venue_event_type t ON t.id=e.event_type_id LEFT JOIN property.customer cu ON cu.id=e.customer_id WHERE e.id=$1`, [id]);
    if (!e) throw new NotFoundException('There is no such event.');
    const bookings = await this.tenant.query<any>(council, `SELECT b.id, b.booking_number AS "bookingNumber", v.name AS venue, b.start_at AS "startAt", b.end_at AS "endAt", b.status, b.hold_expires_at AS "holdExpiresAt", b.venue_id AS "venueId" FROM property.venue_booking b JOIN property.venue v ON v.id=b.venue_id WHERE b.event_id=$1 ORDER BY b.start_at`, [id]);
    const log = await this.tenant.query<any>(council, `SELECT l.from_code AS "from", l.to_code AS "to", l.note, l.changed_at AS "changedAt", u.display_name AS "changedBy" FROM property.venue_event_status_log l LEFT JOIN platform.app_user u ON u.id=l.changed_by WHERE l.event_id=$1 ORDER BY l.changed_at, l.id`, [id]);
    const run = await this.runSheet(council, id);
    const catering = await this.cateringFor(council, id);
    const proposals = await this.tenant.query<any>(council, `SELECT id, proposal_number AS "proposalNumber", status, expires_at AS "expiresAt", total, accepted_at AS "acceptedAt", accepted_name AS "acceptedName", created_at AS "createdAt" FROM property.venue_proposal WHERE event_id=$1 ORDER BY created_at DESC`, [id]);
    const orders = await this.tenant.query<any>(council, `SELECT id, version, issued_at AS "issuedAt", sent_to AS "sentTo", content_hash AS "contentHash" FROM property.venue_event_order WHERE event_id=$1 ORDER BY version DESC`, [id]);
    const currentHash = await this.orderHash(council, id);
    return {
      id: e.id, eventNumber: e.event_number, name: e.name, eventTypeId: e.event_type_id, eventType: e.event_type, isMajor: e.is_major, status: e.status_code, customerId: e.customer_id, customer: e.customer_name,
      contactName: e.contact_name, contactEmail: e.contact_email, contactPhone: e.contact_phone, attendees: e.attendees, startsAt: e.starts_at, endsAt: e.ends_at, dietaryNotes: e.dietary_notes, setupNotes: e.setup_notes,
      staffingNotes: e.staffing_notes, instructions: e.instructions, internalTeams: e.internal_teams, finalNumbersCutoff: e.final_numbers_cutoff ? String(e.final_numbers_cutoff instanceof Date ? e.final_numbers_cutoff.toISOString() : e.final_numbers_cutoff).slice(0, 10) : null,
      contractAcceptedAt: e.contract_accepted_at, contractAcceptedName: e.contract_accepted_name, contractText: e.contract_text,
      statuses: await this.statuses(council, e.event_type_id), bookings, log, runSheet: run, catering, proposals, orders,
      orderNeedsReissue: orders.length > 0 && orders[0].contentHash !== currentHash,
    };
  }
  async linkBooking(council: string, user: string | null, eventId: string, bookingId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!(await c.query(`SELECT 1 FROM property.venue_event WHERE id=$1`, [eventId])).rowCount) throw new NotFoundException('There is no such event.');
      const r = await c.query(`UPDATE property.venue_booking SET event_id=$2 WHERE id=$1 RETURNING id`, [bookingId, eventId]);
      if (!r.rowCount) throw new NotFoundException('There is no such booking.');
      return { linked: true };
    });
  }
  /** Moves an event to a status in its pipeline. A major event cannot reach a
   *  status that needs a contract until its contract has been accepted. */
  async setStatus(council: string, user: string | null, id: string, dto: any) {
    const [e] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_event WHERE id=$1`, [id]);
    if (!e) throw new NotFoundException('There is no such event.');
    const st = (await this.statuses(council, e.event_type_id)).find((s) => s.code === dto.status);
    if (!st) throw new BadRequestException('That status is not in this kind of event\'s pipeline.');
    if (st.needsContract && e.is_major && !e.contract_accepted_at) throw new ConflictException(`A major event cannot be ${st.name.toLowerCase()} until its contract is signed.`);
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.venue_event SET status_code=$2, updated_at=now() WHERE id=$1`, [id, st.code]);
      await c.query(`INSERT INTO property.venue_event_status_log (event_id, from_code, to_code, note, changed_by) VALUES ($1,$2,$3,$4,$5)`, [id, e.status_code, st.code, dto.note || null, user]);
    });
    return { id, status: st.code };
  }

  /* ---- BR-09: proposals and contracts ------------------------------------------------ */
  /** Issues a proposal: each space is held tentatively until the proposal
   *  expires, priced with its resources, plus the catering. Returns the secure
   *  link once; only its hash is kept. */
  async createProposal(council: string, user: string | null, eventId: string, dto: any) {
    const [e] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_event WHERE id=$1`, [eventId]);
    if (!e) throw new NotFoundException('There is no such event.');
    const spaces: any[] = Array.isArray(dto.spaces) ? dto.spaces : [];
    if (!spaces.length) throw new BadRequestException('Add at least one space and time to the proposal.');
    if (!e.customer_id) throw new BadRequestException('Link the event to the hirer\'s customer record first; the proposal is theirs to accept.');
    const days = Number(dto.validDays || 14);
    if (!(days >= 1 && days <= 90)) throw new BadRequestException('A proposal is valid for 1 to 90 days.');
    const expires = new Date(Date.now() + days * 86400000);
    const made: any[] = [];
    try {
      for (const s of spaces) {
        const b: any = await this.venue.saveBooking(council, user, { venueId: s.venueId, customerId: e.customer_id, startAt: s.startAt, endAt: s.endAt, rateBasis: 'hourly', eventName: e.name, attendees: e.attendees, feeCategoryId: dto.feeCategoryId || null, tentative: true, proposalHold: true, overrideHours: true, overrideNotice: true, overrideReason: `Held for proposal on event ${e.event_number}` });
        made.push(b);
        await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.venue_booking SET event_id=$2, hold_expires_at=$3 WHERE id=$1`, [b.id, eventId, expires]));
        if (Array.isArray(s.resources) && s.resources.length) await this.extras.setBookingResources(council, user, b.id, s.resources);
      }
    } catch (err) { for (const b of made) await this.venue.cancel(council, user, b.id, { reason: 'Proposal not issued' }).catch(() => undefined); throw err; }
    const lines: any[] = [];
    for (const b of made) {
      const bd: any = await this.venue.bookingBreakdown(council, b.id);
      const [v] = await this.tenant.query<any>(council, `SELECT name FROM property.venue WHERE id=$1`, [b.venueId || b.venue_id]);
      lines.push({ space: v?.name, startAt: b.startAt || b.start_at, endAt: b.endAt || b.end_at, lines: bd.lines.filter((l: any) => l.label !== 'Bond'), total: r2(bd.total) });
    }
    const cat = await this.cateringFor(council, eventId);
    const total = r2(lines.reduce((t, x) => t + x.total, 0) + cat.total);
    const token = randomBytes(24).toString('hex');
    const num = (await this.tenant.withUser(council, user, (c) => c.query(`SELECT meta.next_sequence_value('VENUE_PROPOSAL_NUMBER') AS n`))).rows[0].n;
    const snapshot = { eventName: e.name, eventNumber: e.event_number, attendees: e.attendees, spaces: lines, catering: cat.items.map((i: any) => ({ name: i.name, quantity: i.quantity, amount: i.amount })), cateringTotal: cat.total, bookingIds: made.map((b) => b.id), message: dto.message || null };
    const id = (await this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`INSERT INTO property.venue_proposal (event_id, proposal_number, token_hash, expires_at, snapshot, total, message, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [eventId, num, sha(token), expires, snapshot, total, dto.message || null, user]);
      if ((await this.statuses(council, e.event_type_id)).some((s) => s.code === 'proposal_sent')) {
        await c.query(`UPDATE property.venue_event SET status_code='proposal_sent', updated_at=now() WHERE id=$1`, [eventId]);
        await c.query(`INSERT INTO property.venue_event_status_log (event_id, from_code, to_code, note, changed_by) VALUES ($1,$2,'proposal_sent',$3,$4)`, [eventId, e.status_code, `Proposal ${num} issued`, user]);
      }
      return r;
    })).rows[0].id;
    const base = (process.env.LGERP_PUBLIC_URL || process.env.LGERP_API_URL || '').replace(/\/+$/, '');
    const link = `${base}/api/public/venue-proposals/${token}/page`;
    const sent: any = await this.notifications.notifyCustomer(council, { customerId: e.customer_id, categoryCode: 'service_updates', title: `Proposal ${num}: ${e.name}`,
      body: `Your proposal for ${e.name} is ready, valid until ${expires.toLocaleDateString('en-AU')}. The spaces are held for you until then. Open it to review and accept: ${link}`, moduleCode: 'venue', sourceRecordId: id } as any).catch(() => null);
    return { id, proposalNumber: num, link, token, expiresAt: expires.toISOString(), total, sent: !!sent?.sent };
  }
  private async byToken(council: string, token: string) {
    const [p] = await this.tenant.query<any>(council, `SELECT p.*, e.name AS event_name, e.event_type_id, e.customer_id, e.status_code FROM property.venue_proposal p JOIN property.venue_event e ON e.id=p.event_id WHERE p.token_hash=$1`, [sha(String(token || ''))]);
    if (!p) throw new NotFoundException('That proposal link is not valid.');
    if (p.status === 'sent' && new Date(p.expires_at).getTime() <= Date.now()) {
      await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.venue_proposal SET status='expired' WHERE id=$1 AND status='sent'`, [p.id]));
      await this.venue.expireHolds(council, null).catch(() => undefined);
      p.status = 'expired';
    }
    return p;
  }
  /** What the hirer sees from the link: the proposal itself and nothing else. */
  async publicProposal(council: string, token: string) {
    const p = await this.byToken(council, token);
    const [e] = await this.tenant.query<any>(council, `SELECT contract_text, contract_accepted_at FROM property.venue_event WHERE id=$1`, [p.event_id]);
    const s = p.snapshot || {};
    return { proposalNumber: p.proposal_number, status: p.status, expiresAt: p.expires_at, eventName: s.eventName, attendees: s.attendees, spaces: s.spaces, catering: s.catering, cateringTotal: s.cateringTotal, total: Number(p.total), message: s.message,
      contract: p.status === 'accepted' ? { text: e?.contract_text || null, acceptedAt: e?.contract_accepted_at || null } : null };
  }
  /** Accepting converts the holds into bookings and produces the hire contract
   *  for the hirer to accept by name. */
  async acceptProposal(council: string, token: string, dto: any, ip?: string | null) {
    const p = await this.byToken(council, token);
    if (p.status !== 'sent') throw new ConflictException(p.status === 'expired' ? 'This proposal has expired and the spaces have been released. Contact the council for a new one.' : `This proposal has already been ${p.status}.`);
    const name = String(dto.name || '').trim();
    if (!name) throw new BadRequestException('Type your name to accept.');
    const ids: string[] = p.snapshot?.bookingIds || [];
    for (const id of ids) await this.venue.confirmHold(council, null, id);
    const [b0] = await this.tenant.query<any>(council, `SELECT venue_id, fee_category_id FROM property.venue_booking WHERE id=$1`, [ids[0]]);
    const terms = b0 ? await this.extras.termsFor(council, b0.venue_id, b0.fee_category_id) : null;
    const s = p.snapshot || {};
    const contract = [`HIRE CONTRACT: ${s.eventName} (proposal ${p.proposal_number})`, '',
      ...(s.spaces || []).map((x: any) => `${x.space}: ${when(x.startAt)} to ${when(x.endAt)}, ${Number(x.total).toFixed(2)}`),
      ...(s.catering?.length ? ['', 'Catering:', ...s.catering.map((c: any) => `${c.name} x ${c.quantity}: ${Number(c.amount).toFixed(2)}`)] : []),
      '', `Total: ${Number(p.total).toFixed(2)} (GST inclusive)`, '', terms ? `${terms.title} (version ${terms.version})\n\n${terms.body}` : 'The council\'s standard conditions of hire apply.'].join('\n');
    await this.tenant.withUser(council, null, async (c) => {
      await c.query(`UPDATE property.venue_proposal SET status='accepted', accepted_at=now(), accepted_name=$2, accepted_ip=$3 WHERE id=$1`, [p.id, name, ip || null]);
      await c.query(`UPDATE property.venue_event SET contract_text=$2, updated_at=now() WHERE id=$1`, [p.event_id, contract]);
      await c.query(`INSERT INTO property.venue_event_status_log (event_id, from_code, to_code, note) VALUES ($1,$2,$2,$3)`, [p.event_id, p.status_code, `Proposal ${p.proposal_number} accepted by ${name}`]);
    });
    if (terms) for (const id of ids) await this.extras.acceptTerms(council, id, terms.id, { customerId: p.customer_id, ip: ip || null }).catch(() => undefined);
    return { accepted: true, bookings: ids.length, contract };
  }
  async acceptContract(council: string, token: string, dto: any) {
    const p = await this.byToken(council, token);
    if (p.status !== 'accepted') throw new ConflictException('Accept the proposal first.');
    const name = String(dto.name || '').trim();
    if (!name || dto.agree !== true) throw new BadRequestException('Type your name and confirm you agree to the contract.');
    const [e] = await this.tenant.query<any>(council, `SELECT contract_accepted_at FROM property.venue_event WHERE id=$1`, [p.event_id]);
    if (e?.contract_accepted_at) return { signed: true, already: true };
    await this.tenant.withUser(council, null, async (c) => {
      await c.query(`UPDATE property.venue_event SET contract_accepted_at=now(), contract_accepted_name=$2, updated_at=now() WHERE id=$1`, [p.event_id, name]);
      const has = (await this.statuses(council, p.event_type_id)).some((s) => s.code === 'contract_signed');
      if (has) await c.query(`UPDATE property.venue_event SET status_code='contract_signed' WHERE id=$1`, [p.event_id]);
      await c.query(`INSERT INTO property.venue_event_status_log (event_id, from_code, to_code, note) VALUES ($1,$2,$3,$4)`, [p.event_id, p.status_code, has ? 'contract_signed' : p.status_code, `Contract signed by ${name}`]);
    });
    return { signed: true };
  }

  /** The page the hirer opens from the email: the proposal, then the contract,
   *  with plain forms (the API serves no script), so it works in any browser
   *  and needs no sign-in. */
  async proposalPage(council: string, token: string, notice?: { error?: string; done?: string }) {
    let p: any;
    try { p = await this.publicProposal(council, token); } catch { return this.page('Proposal', '<p>This link is not valid. Please contact the council.</p>'); }
    const t = encodeURIComponent(token);
    const money = (n: any) => `$${Number(n || 0).toFixed(2)}`;
    const spaces = (p.spaces || []).map((s: any) => `<h3>${esc(s.space)}</h3><div>${esc(when(s.startAt))} to ${esc(when(s.endAt))}</div><table>${(s.lines || []).map((l: any) => `<tr><td>${esc(l.label)}</td><td style="text-align:right">${money(l.amount)}</td></tr>`).join('')}<tr><td><b>Space total</b></td><td style="text-align:right"><b>${money(s.total)}</b></td></tr></table>`).join('');
    const cat = (p.catering || []).length ? `<h3>Catering</h3><table>${p.catering.map((c: any) => `<tr><td>${esc(c.name)} x ${esc(c.quantity)}</td><td style="text-align:right">${money(c.amount)}</td></tr>`).join('')}</table>` : '';
    let action = '';
    if (p.status === 'sent') action = `<form method="post" action="/api/public/venue-proposals/${t}/accept-form"><label>Your name<br><input name="name" required maxlength="120"></label><br><button type="submit">Accept this proposal</button></form><p>Valid until ${esc(new Date(p.expiresAt).toLocaleDateString('en-AU'))}. The spaces are held for you until then.</p>`;
    else if (p.status === 'accepted' && !p.contract?.acceptedAt) action = `<h2>Your hire contract</h2><pre style="white-space:pre-wrap;border:1px solid #ccc;padding:12px">${esc(p.contract?.text || '')}</pre><form method="post" action="/api/public/venue-proposals/${t}/contract-form"><label><input type="checkbox" name="agree" required> I agree to this contract</label><br><label>Your name<br><input name="name" required maxlength="120"></label><br><button type="submit">Sign the contract</button></form>`;
    else if (p.status === 'accepted') action = `<p><b>Thank you. The proposal is accepted and the contract signed.</b> The council will be in touch about the next steps.</p>`;
    else action = `<p><b>This proposal has ${esc(p.status)}.</b> Please contact the council if you would still like to go ahead.</p>`;
    const msg = notice?.error ? `<p style="color:#b91c1c"><b>${esc(notice.error)}</b></p>` : notice?.done ? `<p style="color:#047857"><b>${esc(notice.done)}</b></p>` : '';
    return this.page(`Proposal ${p.proposalNumber}`, `<h1>${esc(p.eventName)}</h1><div>Proposal ${esc(p.proposalNumber)}${p.attendees ? `, for ${esc(p.attendees)} people` : ''}</div>${p.message ? `<p>${esc(p.message)}</p>` : ''}${msg}${spaces}${cat}<h2>Total ${money(p.total)} (GST inclusive)</h2>${action}`);
  }
  private page(title: string, body: string) {
    return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>body{font-family:Arial,sans-serif;max-width:720px;margin:24px auto;padding:0 16px;color:#111}table{width:100%;border-collapse:collapse}td{border-bottom:1px solid #eee;padding:6px}input{padding:8px;font-size:16px;width:100%;max-width:360px;margin:6px 0}input[type=checkbox]{width:auto}button{background:#2A878E;color:#fff;border:0;padding:12px 18px;font-size:16px;border-radius:6px;margin-top:8px}</style></head><body>${body}</body></html>`;
  }

  /* ---- BR-10: catering --------------------------------------------------------------- */
  cateringItems(council: string, q: any = {}) {
    return this.tenant.query(council,
      `SELECT ci.id, ci.venue_id AS "venueId", v.name AS venue, ci.caterer, ci.name, ci.description, ci.pricing, ci.price, ci.min_quantity AS "minQuantity", ci.in_portal AS "inPortal", ci.is_active AS "isActive"
         FROM property.venue_catering_item ci LEFT JOIN property.venue v ON v.id=ci.venue_id
        WHERE ($1::uuid IS NULL OR ci.venue_id=$1 OR ci.venue_id IS NULL) AND ($2::boolean IS NOT TRUE OR ci.is_active) ORDER BY ci.caterer NULLS FIRST, ci.name`, [q.venueId || null, q.activeOnly === 'true' ? true : null]);
  }
  async saveCateringItem(council: string, user: string | null, dto: any) {
    if (!String(dto.name || '').trim()) throw new BadRequestException('Name the menu item or package.');
    const price = Number(dto.price ?? 0), min = Number(dto.minQuantity ?? 0);
    if (!(price >= 0) || !(min >= 0)) throw new BadRequestException('The price and minimum are numbers, neither below nothing.');
    return this.tenant.withUser(council, user, async (c) => {
      const vals = [dto.venueId || null, dto.caterer || null, String(dto.name).trim(), dto.description || null, dto.pricing === 'per_item' ? 'per_item' : 'per_head', r2(price), Math.floor(min), !!dto.inPortal, dto.isActive !== false];
      if (dto.id) { await c.query(`UPDATE property.venue_catering_item SET venue_id=$2, caterer=$3, name=$4, description=$5, pricing=$6, price=$7, min_quantity=$8, in_portal=$9, is_active=$10 WHERE id=$1`, [dto.id, ...vals]); return { id: dto.id }; }
      return { id: (await c.query(`INSERT INTO property.venue_catering_item (venue_id, caterer, name, description, pricing, price, min_quantity, in_portal, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, vals)).rows[0].id };
    });
  }
  /** The event's catering, with per-head items following its numbers. */
  async cateringFor(council: string, eventId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ec.item_id AS "itemId", ci.name, ci.pricing, ci.price, ci.min_quantity AS "minQuantity", ec.quantity AS "itemQuantity", ec.serve_at AS "serveAt", ec.notes, e.attendees
         FROM property.venue_event_catering ec JOIN property.venue_catering_item ci ON ci.id=ec.item_id JOIN property.venue_event e ON e.id=ec.event_id WHERE ec.event_id=$1 ORDER BY ec.serve_at NULLS LAST, ci.name`, [eventId]);
    const items = rows.map((r) => { const quantity = r.pricing === 'per_head' ? Number(r.attendees || 0) : Number(r.itemQuantity || 0); return { itemId: r.itemId, name: r.name, pricing: r.pricing, price: Number(r.price), quantity, amount: r2(quantity * Number(r.price)), serveAt: r.serveAt, notes: r.notes, belowMinimum: quantity < Number(r.minQuantity || 0), minQuantity: Number(r.minQuantity || 0) }; });
    return { items, total: r2(items.reduce((t, i) => t + i.amount, 0)) };
  }
  /** Sets the event's catering. After the final numbers cut-off only staff
   *  who tick the override can change it. Below an item's minimum is refused. */
  async setCatering(council: string, user: string | null, eventId: string, dto: any) {
    const [e] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_event WHERE id=$1`, [eventId]);
    if (!e) throw new NotFoundException('There is no such event.');
    const cutoff = e.final_numbers_cutoff ? String(e.final_numbers_cutoff instanceof Date ? e.final_numbers_cutoff.toISOString() : e.final_numbers_cutoff).slice(0, 10) : null;
    if (cutoff && new Date().toISOString().slice(0, 10) > cutoff && !dto.overrideCutoff) throw new ConflictException('Catering closed on the final numbers cut-off. Tick the override to change it.');
    const items: any[] = Array.isArray(dto.items) ? dto.items : [];
    const defs = await this.tenant.query<any>(council, `SELECT * FROM property.venue_catering_item WHERE id = ANY($1::uuid[])`, [items.map((i) => i.itemId)]);
    for (const i of items) {
      const d = defs.find((x) => x.id === i.itemId); if (!d || !d.is_active) throw new BadRequestException('That catering item is not available.');
      const q = d.pricing === 'per_head' ? Number(e.attendees || 0) : Number(i.quantity || 0);
      if (q < Number(d.min_quantity || 0)) throw new BadRequestException(`${d.name} needs at least ${d.min_quantity}${d.pricing === 'per_head' ? ' people' : ''}; this is ${q}.`);
    }
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.venue_event_catering WHERE event_id=$1`, [eventId]);
      for (const i of items) await c.query(`INSERT INTO property.venue_event_catering (event_id, item_id, quantity, serve_at, notes) VALUES ($1,$2,$3,$4,$5)`, [eventId, i.itemId, i.quantity == null || i.quantity === '' ? null : Math.floor(Number(i.quantity)), i.serveAt || null, i.notes || null]);
      if (dto.overrideCutoff) await c.query(`INSERT INTO property.venue_event_status_log (event_id, from_code, to_code, note, changed_by) VALUES ($1,$2,$2,$3,$4)`, [eventId, e.status_code, `Catering changed after the cut-off: ${dto.overrideReason || 'no reason given'}`, user]);
    });
    return this.cateringFor(council, eventId);
  }
  /** Raises the catering as an invoice to the hirer. */
  async invoiceCatering(council: string, user: string | null, eventId: string) {
    const [e] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_event WHERE id=$1`, [eventId]);
    if (!e?.customer_id) throw new BadRequestException('Link the event to the hirer first.');
    const cat = await this.cateringFor(council, eventId);
    if (!cat.items.length) throw new BadRequestException('There is no catering to invoice.');
    const inv = await this.ar.createInvoice(council, user, { debtorId: await this.venue.debtorForCustomer(council, user, e.customer_id), description: `Catering for ${e.name} (${e.event_number})`,
      lines: cat.items.filter((i) => i.amount > 0).map((i) => ({ description: `${i.name} x ${i.quantity}`, quantity: 1, unitPrice: r2(i.amount / 1.1), taxable: true, revenueAccountCode: '4400' })) });
    return { invoiceId: inv.id, total: cat.total };
  }

  /* ---- BR-11: run sheets and event orders ------------------------------------------- */
  runSheet(council: string, eventId: string) {
    return this.tenant.query<any>(council, `SELECT id, starts_at AS "startsAt", ends_at AS "endsAt", activity, responsible, location FROM property.venue_run_item WHERE event_id=$1 ORDER BY starts_at, activity`, [eventId]);
  }
  async saveRunItem(council: string, user: string | null, eventId: string, dto: any) {
    if (!dto.startsAt || !String(dto.activity || '').trim()) throw new BadRequestException('Give the time and the activity.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) { await c.query(`UPDATE property.venue_run_item SET starts_at=$2, ends_at=$3, activity=$4, responsible=$5, location=$6 WHERE id=$1 AND event_id=$7`, [dto.id, dto.startsAt, dto.endsAt || null, String(dto.activity).trim(), dto.responsible || null, dto.location || null, eventId]); return { id: dto.id }; }
      return { id: (await c.query(`INSERT INTO property.venue_run_item (event_id, starts_at, ends_at, activity, responsible, location) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [eventId, dto.startsAt, dto.endsAt || null, String(dto.activity).trim(), dto.responsible || null, dto.location || null])).rows[0].id };
    });
  }
  async removeRunItem(council: string, user: string | null, id: string) {
    await this.tenant.withUser(council, user, (c) => c.query(`DELETE FROM property.venue_run_item WHERE id=$1`, [id]));
    return { removed: true };
  }
  async runSheetHtml(council: string, eventId: string) {
    const [e] = await this.tenant.query<any>(council, `SELECT name, event_number FROM property.venue_event WHERE id=$1`, [eventId]);
    if (!e) throw new NotFoundException('There is no such event.');
    const run = await this.runSheet(council, eventId);
    return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><title>Run sheet ${esc(e.event_number)}</title><style>body{font-family:Arial,sans-serif;margin:24px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left}</style></head><body>
<h1>Run sheet: ${esc(e.name)} (${esc(e.event_number)})</h1><table><tr><th>From</th><th>To</th><th>Activity</th><th>Who</th><th>Where</th></tr>${run.map((r: any) => `<tr><td>${esc(when(r.startsAt))}</td><td>${esc(when(r.endsAt))}</td><td>${esc(r.activity)}</td><td>${esc(r.responsible)}</td><td>${esc(r.location)}</td></tr>`).join('')}</table></body></html>`;
  }
  /** What the event order is made of, so a change is noticed. */
  private async orderData(council: string, eventId: string) {
    const [e] = await this.tenant.query<any>(council, `SELECT e.*, cu.full_name AS customer_name, t.name AS event_type FROM property.venue_event e LEFT JOIN property.customer cu ON cu.id=e.customer_id LEFT JOIN property.venue_event_type t ON t.id=e.event_type_id WHERE e.id=$1`, [eventId]);
    if (!e) throw new NotFoundException('There is no such event.');
    const bookings = await this.tenant.query<any>(council, `SELECT b.id, b.booking_number, v.name AS venue, b.start_at, b.end_at FROM property.venue_booking b JOIN property.venue v ON v.id=b.venue_id WHERE b.event_id=$1 AND b.status NOT IN ('cancelled','declined','lapsed') ORDER BY b.start_at`, [eventId]);
    const res: any[] = [];
    for (const b of bookings) for (const r of await this.extras.bookingResources(council, b.id)) res.push({ venue: b.venue, ...r });
    const catering = await this.cateringFor(council, eventId);
    const run = await this.runSheet(council, eventId);
    return { e, bookings, res, catering, run };
  }
  private async orderHash(council: string, eventId: string) {
    const d = await this.orderData(council, eventId);
    return sha(JSON.stringify({ b: d.bookings.map((b) => [b.venue, new Date(b.start_at).toISOString(), new Date(b.end_at).toISOString()]), r: d.res.map((r) => [r.name, r.quantity]), c: d.catering.items.map((i) => [i.name, i.quantity, i.serveAt]), run: d.run.map((x: any) => [new Date(x.startsAt).toISOString(), x.activity, x.responsible]),
      n: [d.e.attendees, d.e.dietary_notes, d.e.setup_notes, d.e.staffing_notes, d.e.instructions] }));
  }
  /** Produces the event order (the BEO for a catered function) in one step.
   *  Nothing changed since the last issue returns that issue; a change makes
   *  a new version. */
  async issueOrder(council: string, user: string | null, eventId: string) {
    const d = await this.orderData(council, eventId);
    const hash = await this.orderHash(council, eventId);
    const [last] = await this.tenant.query<any>(council, `SELECT id, version, content_hash FROM property.venue_event_order WHERE event_id=$1 ORDER BY version DESC LIMIT 1`, [eventId]);
    if (last && last.content_hash === hash) return { id: last.id, version: last.version, reissued: false };
    const v = (last?.version || 0) + 1;
    const e = d.e;
    const html = `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><title>Event order ${esc(e.event_number)} v${v}</title><style>body{font-family:Arial,sans-serif;margin:24px;color:#111}h1{font-size:20px}h2{font-size:15px;margin-top:18px;border-bottom:2px solid #2A878E}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:5px;text-align:left;font-size:13px}</style></head><body>
<h1>${d.catering.items.length ? 'Banquet event order' : 'Event order'}: ${esc(e.name)}</h1><div>${esc(e.event_number)}, version ${v}${last ? ' (reissued: replaces version ' + last.version + ')' : ''}. ${esc(e.event_type || '')}</div>
<h2>Contacts</h2><div>${esc(e.customer_name || e.contact_name || '')}${e.contact_phone ? ', ' + esc(e.contact_phone) : ''}${e.contact_email ? ', ' + esc(e.contact_email) : ''}</div><div>Expected numbers: ${esc(e.attendees ?? 'not given')}</div>
<h2>Spaces and timings</h2><table><tr><th>Space</th><th>From</th><th>To</th><th>Booking</th></tr>${d.bookings.map((b) => `<tr><td>${esc(b.venue)}</td><td>${esc(when(b.start_at))}</td><td>${esc(when(b.end_at))}</td><td>${esc(b.booking_number)}</td></tr>`).join('')}</table>
<h2>Room set-up</h2><div>${esc(e.setup_notes || 'None given')}</div>
<h2>Catering</h2>${d.catering.items.length ? `<table><tr><th>Item</th><th>Quantity</th><th>Serve at</th><th>Notes</th></tr>${d.catering.items.map((i) => `<tr><td>${esc(i.name)}</td><td>${i.quantity}</td><td>${esc(when(i.serveAt))}</td><td>${esc(i.notes || '')}</td></tr>`).join('')}</table>` : '<div>No catering</div>'}
<div><b>Dietary requirements:</b> ${esc(e.dietary_notes || 'None given')}</div>
<h2>AV and resources</h2>${d.res.length ? `<table><tr><th>Resource</th><th>Quantity</th><th>Space</th></tr>${d.res.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.quantity}</td><td>${esc(r.venue)}</td></tr>`).join('')}</table>` : '<div>None</div>'}
<h2>Staffing</h2><div>${esc(e.staffing_notes || 'None given')}</div><h2>Special instructions</h2><div>${esc(e.instructions || 'None')}</div>
<h2>Run sheet</h2><table><tr><th>From</th><th>To</th><th>Activity</th><th>Who</th></tr>${d.run.map((r: any) => `<tr><td>${esc(when(r.startsAt))}</td><td>${esc(when(r.endsAt))}</td><td>${esc(r.activity)}</td><td>${esc(r.responsible || '')}</td></tr>`).join('')}</table></body></html>`;
    const id = (await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.venue_event_order (event_id, version, content_hash, html, issued_by, sent_to) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [eventId, v, hash, html, user, e.internal_teams || null]))).rows[0].id;
    return { id, version: v, reissued: !!last };
  }
  async orderHtml(council: string, orderId: string) {
    const [o] = await this.tenant.query<any>(council, `SELECT html FROM property.venue_event_order WHERE id=$1`, [orderId]);
    if (!o) throw new NotFoundException('There is no such event order.');
    return o.html;
  }
  /** The internal teams' view: upcoming events, their latest event order, and
   *  whether it needs reissuing. */
  async ordersBoard(council: string, q: any = {}) {
    const team = String(q.team || '').trim().toLowerCase();
    const rows = await this.tenant.query<any>(council,
      `SELECT e.id, e.event_number AS "eventNumber", e.name, e.starts_at AS "startsAt", e.internal_teams AS "internalTeams",
              (SELECT json_build_object('id', o.id, 'version', o.version, 'issuedAt', o.issued_at, 'hash', o.content_hash) FROM property.venue_event_order o WHERE o.event_id=e.id ORDER BY o.version DESC LIMIT 1) AS latest
         FROM property.venue_event e WHERE (e.starts_at IS NULL OR e.starts_at >= now() - interval '1 day') ORDER BY e.starts_at NULLS LAST`);
    const out: any[] = [];
    for (const r of rows) {
      if (team && !String(r.internalTeams || '').toLowerCase().includes(team)) continue;
      const needs = r.latest ? r.latest.hash !== (await this.orderHash(council, r.id)) : false;
      out.push({ id: r.id, eventNumber: r.eventNumber, name: r.name, startsAt: r.startsAt, internalTeams: r.internalTeams, latest: r.latest ? { id: r.latest.id, version: r.latest.version, issuedAt: r.latest.issuedAt } : null, needsReissue: needs });
    }
    return out;
  }

  /* ---- BR-12: reminder rules ---------------------------------------------------------- */
  reminderRules(council: string) {
    return this.tenant.query(council, `SELECT r.id, r.venue_id AS "venueId", v.name AS venue, r.event_type AS "eventType", r.kind, r.days_before AS "daysBefore", r.subject, r.body, r.is_active AS "isActive"
      FROM property.venue_reminder_rule r LEFT JOIN property.venue v ON v.id=r.venue_id ORDER BY r.days_before DESC`);
  }
  async saveReminderRule(council: string, user: string | null, dto: any) {
    if (!['booking', 'insurance', 'final_numbers', 'payment', 'custom'].includes(dto.kind)) throw new BadRequestException('A reminder is for the booking, insurance, final numbers, payment or something else.');
    const days = Number(dto.daysBefore);
    if (!(days >= 0 && days <= 365)) throw new BadRequestException('Give how many days before the date it is sent.');
    if (!String(dto.subject || '').trim() || !String(dto.body || '').trim()) throw new BadRequestException('Give the reminder its subject and wording.');
    return this.tenant.withUser(council, user, async (c) => {
      const vals = [dto.venueId || null, dto.eventType || null, dto.kind, Math.floor(days), String(dto.subject).trim(), String(dto.body).trim(), dto.isActive !== false];
      if (dto.id) { await c.query(`UPDATE property.venue_reminder_rule SET venue_id=$2, event_type=$3, kind=$4, days_before=$5, subject=$6, body=$7, is_active=$8 WHERE id=$1`, [dto.id, ...vals]); return { id: dto.id }; }
      return { id: (await c.query(`INSERT INTO property.venue_reminder_rule (venue_id, event_type, kind, days_before, subject, body, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, vals)).rows[0].id };
    });
  }
  /** Sends every reminder now due: a live booking whose date is the rule's
   *  number of days away or less (and still ahead), once per booking and rule.
   *  Cancelled, declined and lapsed bookings are never reminded. Each message
   *  is kept on the booking's history and the hirer's file. */
  async runReminders(council: string, user: string | null, dto: any = {}) {
    const asAt = /^\d{4}-\d{2}-\d{2}$/.test(dto.asAt || '') ? dto.asAt : new Date().toISOString().slice(0, 10);
    const due = await this.tenant.query<any>(council,
      `SELECT r.id AS rule_id, r.kind, r.subject, r.body, b.id AS booking_id, b.booking_number, b.customer_id, b.start_at, v.name AS venue
         FROM property.venue_reminder_rule r JOIN property.venue_booking b ON (r.venue_id IS NULL OR r.venue_id=b.venue_id) AND (r.event_type IS NULL OR lower(r.event_type)=lower(COALESCE(b.event_type,'')))
         JOIN property.venue v ON v.id=b.venue_id
        WHERE r.is_active AND b.status IN ('approved','confirmed','requested') AND b.customer_id IS NOT NULL
          AND (b.start_at::date - r.days_before) <= $1::date AND b.start_at::date >= $1::date
          AND (r.kind <> 'insurance' OR COALESCE(b.insurance_meets,false) = false)
          AND NOT EXISTS (SELECT 1 FROM property.venue_reminder_sent s WHERE s.rule_id=r.id AND s.booking_id=b.id)`, [asAt]);
    let sent = 0;
    for (const d of due) {
      const body = String(d.body).replace(/\{venue\}/g, d.venue).replace(/\{date\}/g, when(d.start_at)).replace(/\{booking\}/g, d.booking_number);
      const r: any = await this.notifications.notifyCustomer(council, { customerId: d.customer_id, categoryCode: 'service_updates', title: d.subject, body, moduleCode: 'venue', sourceRecordId: d.booking_id } as any).catch(() => null);
      await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.venue_reminder_sent (rule_id, booking_id, delivered) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [d.rule_id, d.booking_id, !!r?.sent]));
      await this.venue.logBookingEvent(council, user, d.booking_id, 'Reminder sent', `${d.subject}${r?.sent ? '' : ' (recorded; the hirer has these switched off)'}`);
      sent++;
    }
    return { asAt, sent };
  }
}

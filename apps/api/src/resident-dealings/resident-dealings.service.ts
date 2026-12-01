import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';
import { NotificationsService } from '../notifications/notifications.service';

/* =============================================================================
 * HAVING YOUR SAY AND DEALING WITH THE COUNCIL (build 21c).
 *
 * Six things a resident used to do with a paper form, each now handled in the
 * module that already owns its subject:
 *
 *   SPEAKING AT A MEETING (Governance). A resident registers to address a
 *   public meeting (the council, a committee, the local planning panel or the
 *   traffic committee) on an item of a published agenda, or in the public
 *   forum. Only items the public can see are offered. Registrations close the
 *   council's set number of hours before the meeting starts, and the clerk
 *   confirms or declines each one. No resident ever sees who else registered.
 *
 *   A CLAIM AGAINST THE COUNCIL (Organisation, beside the Risk Register).
 *   Damage to property or a vehicle, an injury, or another loss, said to have
 *   been caused by the council. The officer investigates, refers it to the
 *   insurer if need be, and records the outcome with reasons.
 *
 *   VOLUNTEERING (Community Engagement). A resident applies for one of the
 *   programs the council has switched on; an accepted application joins the
 *   same volunteer register the brigades use.
 *
 *   A PLAQUE NOMINATION (Community Engagement). A person, place or event put
 *   forward for a commemorative plaque, assessed and decided with reasons.
 *
 *   IMPOUNDED GOODS (Orders & Notices). An article or vehicle the council has
 *   impounded. Once the council has identified the owner, the owner sees it in
 *   the app, claims it, pays the release fee and collects it. Nobody sees what
 *   the council holds for anyone else.
 *
 *   SURRENDERING A VEHICLE (Orders & Notices). The registered owner signs an
 *   unwanted vehicle over to the council, which arranges collection.
 *
 * The cut-off for speakers, how many may speak on an item and the impounding
 * fees are the council's to set and confirm; this product does not state them.
 * ===========================================================================*/

const trim = (v: any, max = 2000): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asYmd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? ymd(v) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const money = (v: any) => (v == null ? null : Math.round(Number(v) * 100) / 100);
const isUuid = (v: any) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
const SPEAKER_RULES = ['speaker_close_hours', 'speaker_max_per_item'];
const IMPOUND_RULES = ['impound_release_fee', 'impound_vehicle_release_fee', 'impound_storage_daily'];
const CLAIM_KINDS = ['property_damage', 'vehicle_damage', 'personal_injury', 'other'];
const IMPOUND_KINDS = ['article', 'vehicle', 'shopping_trolley', 'sign', 'other'];

@Injectable()
export class ResidentDealingsService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService, private readonly notifications: NotificationsService) {}

  // ---- the council's settings -------------------------------------------------------
  async rules(council: string, codes: string[]) {
    const rows = await this.tenant.query<any>(council, `SELECT code, label, amount, confirmed_at AS "confirmedAt" FROM property.info_rule WHERE code = ANY($1) ORDER BY code`, [codes]);
    return rows.map((r) => ({ ...r, amount: r.amount == null ? null : Number(r.amount), confirmed: !!r.confirmedAt, isCount: /_hours$|_per_item$/.test(r.code) }));
  }
  async saveRule(council: string, user: string | null, codes: string[], code: string, dto: any) {
    if (!codes.includes(code)) throw new NotFoundException('That is not one of these settings.');
    const amount = dto?.amount === '' || dto?.amount == null ? null : Number(dto.amount);
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) throw new BadRequestException('The amount is 0 or more.');
    if (/_hours$|_per_item$/.test(code) && amount != null && !Number.isInteger(amount)) throw new BadRequestException('This is a whole number.');
    if (code === 'speaker_max_per_item' && amount != null && amount < 1) throw new BadRequestException('At least one speaker each way.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.info_rule SET amount=$2,
              confirmed_at = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_at END,
              confirmed_by = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_by END, updated_at=now() WHERE code=$1`, [code, amount]));
    return this.rules(council, codes);
  }
  async confirmRule(council: string, user: string | null, codes: string[], code: string) {
    if (!codes.includes(code)) throw new NotFoundException('That is not one of these settings.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.info_rule SET confirmed_at=now(), confirmed_by=$2, updated_at=now() WHERE code=$1 AND amount IS NOT NULL RETURNING code`, [code, user]));
    if (!r.rowCount) throw new BadRequestException('Set it before confirming it.');
    return this.rules(council, codes);
  }
  private async rule(council: string, code: string, what: string): Promise<number> {
    const r = (await this.tenant.query<any>(council, `SELECT amount, confirmed_at FROM property.info_rule WHERE code=$1`, [code]))[0];
    if (!r || !r.confirmed_at || r.amount == null) throw new BadRequestException(`The council has not confirmed the ${what} yet.`);
    return Number(r.amount);
  }
  private async customer(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT id, full_name, email, phone FROM property.customer WHERE id=$1`, [id]))[0];
    if (!r) return null;
    /* The register holds one name, written either "Family, Given" or "Given Family". */
    const n = String(r.full_name || '').trim();
    const [first, last] = n.includes(',') ? [n.split(',').slice(1).join(',').trim(), n.split(',')[0].trim()] : [n.split(/\s+/).slice(0, -1).join(' ') || n, n.split(/\s+/).slice(-1)[0]];
    return { ...r, first_name: first || n, last_name: last || n };
  }
  private async seq(c: any, code: string) { return (await c.query(`SELECT meta.next_sequence_value($1) AS v`, [code])).rows[0].v as string; }
  private async tell(council: string, customerId: string | null, title: string, body: string, linkScreen: string, sourceRecordId: string) {
    if (!customerId) return;
    try { await this.notifications.notifyCustomer(council, { customerId, categoryCode: 'service_updates', topicCode: 'service_requests', title, body, linkScreen, linkParams: {}, moduleCode: 'resident_dealings', sourceRecordId }); }
    catch { /* A notice that could not be sent never undoes the decision it reports. */ }
  }
  private static strip = (o: any) => { const { customerId, decidedBy, createdBy, ownerCustomerId, claimedByCustomerId, ...rest } = o; return rest; };

  // ---- speaking at a meeting ------------------------------------------------------------
  /** Public meetings with a published agenda that are still to come, and the
   *  items on them the public can see. Confidential items are never offered. */
  async openMeetings(council: string) {
    const close = (await this.tenant.query<any>(council, `SELECT amount, confirmed_at FROM property.info_rule WHERE code='speaker_close_hours'`))[0];
    const hours = close?.confirmed_at ? Number(close.amount) : null;
    const meetings = await this.tenant.query<any>(council,
      `SELECT m.id, m.reference, m.title, m.meeting_date AS "meetingDate", to_char(m.start_time,'HH24:MI') AS "startTime", m.location, t.name AS "meetingType",
              CASE WHEN $1::int IS NULL THEN NULL ELSE ((m.meeting_date + m.start_time) AT TIME ZONE property.council_timezone()) - make_interval(hours => $1::int) END AS "closesAt"
         FROM property.gov_meeting m JOIN property.meeting_type t ON t.id=m.meeting_type_id
        WHERE t.is_public AND t.category <> 'workshop' AND m.agenda_published_at IS NOT NULL AND m.status NOT IN ('cancelled','closed','minutes_published','confirmed')
          AND m.meeting_date >= current_date
        ORDER BY m.meeting_date, m.start_time`, [hours]);
    const items = meetings.length ? await this.tenant.query<any>(council,
      `SELECT id, meeting_id AS "meetingId", item_no AS "itemNo", title FROM property.agenda_item
        WHERE meeting_id = ANY($1) AND NOT is_confidential ORDER BY sort_order, item_no`, [meetings.map((m) => m.id)]) : [];
    const now = Date.now();
    return {
      open: hours != null,
      meetings: meetings.map((m) => ({ ...m, meetingDate: asYmd(m.meetingDate), closesAt: m.closesAt, canRegister: hours != null && new Date(m.closesAt).getTime() > now,
        items: items.filter((i) => i.meetingId === m.id).map(({ meetingId, ...i }) => i) })),
    };
  }
  private static spkCols = `s.id, s.speaker_number AS "speakerNumber", s.meeting_id AS "meetingId", m.title AS "meetingTitle", m.meeting_date AS "meetingDate", to_char(m.start_time,'HH24:MI') AS "startTime",
    t.name AS "meetingType", s.agenda_item_id AS "agendaItemId", ai.item_no AS "itemNo", ai.title AS "itemTitle", s.customer_id AS "customerId", s.speaker_name AS "speakerName",
    s.organisation, s.position, s.summary, s.attend_online AS "attendOnline", s.status, s.decision_note AS "decisionNote", s.registered_in_app AS "registeredInApp", s.created_at AS "registeredAt"`;
  private static spkFrom = `property.gov_speaker s JOIN property.gov_meeting m ON m.id=s.meeting_id JOIN property.meeting_type t ON t.id=m.meeting_type_id LEFT JOIN property.agenda_item ai ON ai.id=s.agenda_item_id`;
  private static spkShape(r: any) { return { ...r, meetingDate: asYmd(r.meetingDate), item: r.agendaItemId ? `${r.itemNo ? r.itemNo + ' ' : ''}${r.itemTitle}` : 'Public forum' }; }
  async getSpeaker(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.spkCols} FROM ${ResidentDealingsService.spkFrom} WHERE s.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('Registration not found.');
    return ResidentDealingsService.spkShape(r);
  }
  async listSpeakers(council: string, meetingId?: string) {
    const params: any[] = []; let where = `WHERE m.meeting_date >= current_date - 30`;
    if (meetingId && isUuid(meetingId)) { params.push(meetingId); where = `WHERE s.meeting_id=$1`; }
    return (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.spkCols} FROM ${ResidentDealingsService.spkFrom} ${where} ORDER BY m.meeting_date, ai.sort_order NULLS FIRST, s.position, s.created_at`, params)).map(ResidentDealingsService.spkShape);
  }
  async register(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const open = await this.openMeetings(council);
    if (!open.open) throw new BadRequestException('The council has not confirmed when speaker registrations close yet.');
    const m = open.meetings.find((x) => x.id === dto?.meetingId);
    if (!m) throw new BadRequestException('Choose a meeting with a published agenda that is still to come.');
    if (opts.residentCustomerId && !m.canRegister) throw new BadRequestException('Registrations for this meeting have closed.');
    const itemId = dto?.agendaItemId ? String(dto.agendaItemId) : null;
    if (itemId && !m.items.some((i: any) => i.id === itemId)) throw new BadRequestException('Choose an item on this agenda, or the public forum.');
    const position = ['for', 'against', 'neutral'].includes(dto?.position) ? dto.position : 'neutral';
    const summary = trim(dto?.summary, 1000);
    if (!summary || summary.length < 15) throw new BadRequestException('Say in a sentence or two what you would like to say.');
    const customerId = opts.residentCustomerId || (isUuid(dto?.customerId) ? dto.customerId : null);
    const cust = customerId ? await this.customer(council, customerId) : null;
    const name = cust?.full_name || trim(dto?.speakerName, 200);
    if (!name) throw new BadRequestException('Enter the speaker’s name.');
    try {
      const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
        `INSERT INTO property.gov_speaker (speaker_number, meeting_id, agenda_item_id, customer_id, speaker_name, organisation, position, summary, attend_online, registered_in_app, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [await this.seq(c, 'GOV_SPEAKER'), m.id, itemId, customerId, name, trim(dto?.organisation, 200), position, summary, dto?.attendOnline === true, !!opts.residentCustomerId, user])).rows[0].id);
      return this.getSpeaker(council, id);
    } catch (e: any) {
      if (String(e?.code) === '23505') throw new BadRequestException('You are already registered to speak on this item.');
      throw e;
    }
  }
  async decideSpeaker(council: string, user: string | null, id: string, dto: any) {
    const s = await this.getSpeaker(council, id);
    const to = ['confirmed', 'declined', 'spoke', 'did_not_attend'].includes(dto?.status) ? dto.status : null;
    if (!to) throw new BadRequestException('Confirm, decline, or record whether they spoke.');
    if (['confirmed', 'declined'].includes(to) && s.status !== 'registered') throw new BadRequestException('Only a new registration is confirmed or declined.');
    if (['spoke', 'did_not_attend'].includes(to) && s.status !== 'confirmed') throw new BadRequestException('Record attendance for a confirmed speaker.');
    const note = trim(dto?.note, 1000);
    if (to === 'declined' && !note) throw new BadRequestException('Give the reason, as it goes to the speaker.');
    if (to === 'confirmed' && s.agendaItemId) {
      const max = (await this.tenant.query<any>(council, `SELECT amount FROM property.info_rule WHERE code='speaker_max_per_item' AND confirmed_at IS NOT NULL`))[0];
      if (max && s.position !== 'neutral') {
        const n = Number((await this.tenant.query<any>(council, `SELECT count(*) AS n FROM property.gov_speaker WHERE agenda_item_id=$1 AND position=$2 AND status='confirmed'`, [s.agendaItemId, s.position]))[0].n);
        if (n >= Number(max.amount)) throw new BadRequestException(`${Number(max.amount)} speaker(s) ${s.position} this item are already confirmed. Decline with the reason, or ask the chair.`);
      }
    }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.gov_speaker SET status=$2, decision_note=coalesce($3, decision_note), decided_by=$4, updated_at=now() WHERE id=$1`, [id, to, note, user]));
    if (to === 'confirmed') await this.tell(council, s.customerId, `${s.speakerNumber}: you are confirmed to speak`, `${s.meetingTitle}, ${s.meetingDate} at ${s.startTime}, on ${s.item}.${note ? ' ' + note : ''}`, 'SpeakAtMeeting', id);
    if (to === 'declined') await this.tell(council, s.customerId, `${s.speakerNumber}: not able to speak`, note!, 'SpeakAtMeeting', id);
    return this.getSpeaker(council, id);
  }
  async withdrawSpeaker(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const s = await this.getSpeaker(council, id);
    if (opts.residentCustomerId && s.customerId !== opts.residentCustomerId) throw new ForbiddenException('That registration is not yours.');
    if (!['registered', 'confirmed'].includes(s.status)) throw new BadRequestException('This registration is no longer open.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.gov_speaker SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getSpeaker(council, id);
  }
  async residentSpeaking(council: string, customerId: string) {
    const open = await this.openMeetings(council);
    const mine = (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.spkCols} FROM ${ResidentDealingsService.spkFrom} WHERE s.customer_id=$1 ORDER BY m.meeting_date DESC, s.created_at DESC`, [customerId]))
      .map(ResidentDealingsService.spkShape).map((s) => ({ ...ResidentDealingsService.strip(s), canWithdraw: ['registered', 'confirmed'].includes(s.status) }));
    return { ...open, mine };
  }

  // ---- claims against the council --------------------------------------------------------
  private static clmCols = `k.id, k.claim_number AS "claimNumber", k.kind, k.customer_id AS "customerId", k.claimant_name AS "claimantName", k.incident_on AS "incidentOn",
    k.location, k.property_id AS "propertyId", k.description, k.amount_claimed AS "amountClaimed", k.status, k.insurer_reference AS "insurerReference",
    k.decision_note AS "decisionNote", k.amount_accepted AS "amountAccepted", k.decided_on AS "decidedOn", k.risk_id AS "riskId", r.title AS "riskTitle",
    k.lodged_in_app AS "lodgedInApp", k.created_at AS "lodgedAt"`;
  private static clmFrom = `property.council_claim k LEFT JOIN property.risk r ON r.id=k.risk_id`;
  private static clmShape(r: any) { return { ...r, incidentOn: asYmd(r.incidentOn), decidedOn: asYmd(r.decidedOn), amountClaimed: money(r.amountClaimed), amountAccepted: money(r.amountAccepted) }; }
  async getClaim(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.clmCols} FROM ${ResidentDealingsService.clmFrom} WHERE k.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('Claim not found.');
    return ResidentDealingsService.clmShape(r);
  }
  async listClaims(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status === 'open') where = `WHERE k.status IN ('lodged','investigating','with_insurer')`;
    else if (status) { params.push(status); where = 'WHERE k.status=$1'; }
    return (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.clmCols} FROM ${ResidentDealingsService.clmFrom} ${where} ORDER BY k.created_at DESC LIMIT 500`, params)).map(ResidentDealingsService.clmShape);
  }
  async lodgeClaim(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const kind = CLAIM_KINDS.includes(dto?.kind) ? dto.kind : null;
    if (!kind) throw new BadRequestException('Choose what kind of claim this is.');
    const on = asYmd(dto?.incidentOn);
    if (!on || on > ymd(new Date())) throw new BadRequestException('Give the date it happened (not in the future).');
    const location = trim(dto?.location, 300);
    if (!location) throw new BadRequestException('Say where it happened.');
    const description = trim(dto?.description, 4000);
    if (!description || description.length < 30) throw new BadRequestException('Describe what happened and what the council did or did not do (a few sentences).');
    const amount = dto?.amountClaimed === '' || dto?.amountClaimed == null ? null : Number(dto.amountClaimed);
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) throw new BadRequestException('The amount claimed is 0 or more.');
    const customerId = opts.residentCustomerId || (isUuid(dto?.customerId) ? dto.customerId : null);
    const cust = customerId ? await this.customer(council, customerId) : null;
    const name = cust?.full_name || trim(dto?.claimantName, 200);
    if (!name) throw new BadRequestException('Enter the claimant’s name.');
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.council_claim (claim_number, kind, customer_id, claimant_name, incident_on, location, description, amount_claimed, lodged_in_app, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [await this.seq(c, 'COUNCIL_CLAIM'), kind, customerId, name, on, location, description, amount, !!opts.residentCustomerId, user])).rows[0].id);
    return this.getClaim(council, id);
  }
  async progressClaim(council: string, user: string | null, id: string, dto: any) {
    const k = await this.getClaim(council, id);
    if (!['lodged', 'investigating', 'with_insurer'].includes(k.status)) throw new BadRequestException('This claim has already been decided.');
    const to = ['investigating', 'with_insurer'].includes(dto?.status) ? dto.status : null;
    if (!to) throw new BadRequestException('Move it to investigating or with the insurer.');
    const ins = trim(dto?.insurerReference, 100);
    if (to === 'with_insurer' && !ins && !k.insurerReference) throw new BadRequestException('Record the insurer’s reference.');
    const riskId = isUuid(dto?.riskId) ? dto.riskId : null;
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.council_claim SET status=$2, insurer_reference=coalesce($3, insurer_reference), risk_id=coalesce($4, risk_id), updated_at=now() WHERE id=$1`, [id, to, ins, riskId]));
    await this.tell(council, k.customerId, `${k.claimNumber}: ${to === 'with_insurer' ? 'referred to the council’s insurer' : 'being investigated'}`, to === 'with_insurer' ? 'The council has referred your claim to its insurer, who may contact you.' : 'The council is looking into your claim.', 'Claims', id);
    return this.getClaim(council, id);
  }
  async decideClaim(council: string, user: string | null, id: string, dto: any) {
    const k = await this.getClaim(council, id);
    if (!['lodged', 'investigating', 'with_insurer'].includes(k.status)) throw new BadRequestException('This claim has already been decided.');
    const to = ['accepted', 'part_accepted', 'denied'].includes(dto?.status) ? dto.status : null;
    if (!to) throw new BadRequestException('Choose accepted, accepted in part, or denied.');
    const note = trim(dto?.note, 4000);
    if (!note) throw new BadRequestException('Give the decision and the reasons, as they go to the claimant.');
    const amount = to === 'denied' ? null : Number(dto?.amountAccepted);
    if (to !== 'denied' && (!Number.isFinite(amount!) || amount! < 0)) throw new BadRequestException('Enter the amount accepted.');
    if (to === 'part_accepted' && k.amountClaimed != null && amount! >= k.amountClaimed) throw new BadRequestException('A claim accepted in part is for less than was claimed.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.council_claim SET status=$2, decision_note=$3, amount_accepted=$4, decided_by=$5, decided_on=current_date, updated_at=now() WHERE id=$1`, [id, to, note, amount, user]));
    await this.tell(council, k.customerId, `${k.claimNumber}: decided`, note.slice(0, 600), 'Claims', id);
    return this.getClaim(council, id);
  }
  async withdrawClaim(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const k = await this.getClaim(council, id);
    if (opts.residentCustomerId && k.customerId !== opts.residentCustomerId) throw new ForbiddenException('That claim is not yours.');
    if (!['lodged', 'investigating'].includes(k.status)) throw new BadRequestException('Only an open claim not yet with the insurer is withdrawn here.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.council_claim SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getClaim(council, id);
  }
  async residentClaims(council: string, customerId: string) {
    return (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.clmCols} FROM ${ResidentDealingsService.clmFrom} WHERE k.customer_id=$1 ORDER BY k.created_at DESC`, [customerId]))
      .map(ResidentDealingsService.clmShape).map((k) => { const { riskId, riskTitle, ...rest } = ResidentDealingsService.strip(k); return { ...rest, canWithdraw: ['lodged', 'investigating'].includes(k.status) }; });
  }

  // ---- volunteering ---------------------------------------------------------------
  async programs(council: string) {
    return this.tenant.query<any>(council, `SELECT id, code, name, description, checks_needed AS "checksNeeded", is_active AS "isActive", sort_order AS "sortOrder" FROM property.volunteer_program ORDER BY sort_order, name`);
  }
  async saveProgram(council: string, user: string | null, dto: any) {
    const name = trim(dto?.name, 120); if (!name) throw new BadRequestException('Give the program a name.');
    const vals = [name, trim(dto?.description, 1000), trim(dto?.checksNeeded, 300), dto?.isActive === true];
    await this.tenant.withUser(council, user, async (c) => {
      if (isUuid(dto?.id)) { const r = await c.query(`UPDATE property.volunteer_program SET name=$2, description=$3, checks_needed=$4, is_active=$5, updated_at=now() WHERE id=$1`, [dto.id, ...vals]); if (!r.rowCount) throw new NotFoundException('Program not found.'); }
      else await c.query(`INSERT INTO property.volunteer_program (code, name, description, checks_needed, is_active, sort_order) VALUES ($1,$2,$3,$4,$5,100)`, [name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 30) + '_' + Date.now().toString(36).toUpperCase(), ...vals]);
    });
    return this.programs(council);
  }
  private static volCols = `a.id, a.application_number AS "applicationNumber", a.program_id AS "programId", p.name AS "program", p.checks_needed AS "checksNeeded", a.customer_id AS "customerId",
    a.first_name AS "firstName", a.last_name AS "lastName", a.email, a.phone, a.availability, a.experience, a.checks_held AS "checksHeld", a.status, a.decision_note AS "decisionNote",
    a.volunteer_id AS "volunteerId", v.member_number AS "memberNumber", a.lodged_in_app AS "lodgedInApp", a.created_at AS "lodgedAt"`;
  private static volFrom = `property.volunteer_application a JOIN property.volunteer_program p ON p.id=a.program_id LEFT JOIN property.volunteer v ON v.id=a.volunteer_id`;
  async getVolunteerApp(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.volCols} FROM ${ResidentDealingsService.volFrom} WHERE a.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('Application not found.');
    return r;
  }
  async listVolunteerApps(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status) { params.push(status); where = 'WHERE a.status=$1'; }
    return this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.volCols} FROM ${ResidentDealingsService.volFrom} ${where} ORDER BY a.created_at DESC LIMIT 500`, params);
  }
  async applyToVolunteer(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const p = (await this.tenant.query<any>(council, `SELECT id, name, is_active FROM property.volunteer_program WHERE id=$1`, [isUuid(dto?.programId) ? dto.programId : null]))[0];
    if (!p || (opts.residentCustomerId && !p.is_active)) throw new BadRequestException('Choose one of the programs the council is taking volunteers for.');
    const customerId = opts.residentCustomerId || (isUuid(dto?.customerId) ? dto.customerId : null);
    if (customerId && (await this.tenant.query<any>(council, `SELECT 1 FROM property.volunteer_application WHERE customer_id=$1 AND program_id=$2 AND status='lodged'`, [customerId, p.id]))[0]) throw new BadRequestException(`You have already applied for ${p.name}.`);
    const cust = customerId ? await this.customer(council, customerId) : null;
    const first = trim(cust?.first_name || dto?.firstName, 100), last = trim(cust?.last_name || dto?.lastName, 100);
    if (!first || !last) throw new BadRequestException('Enter the first and last name.');
    const availability = trim(dto?.availability, 500);
    if (!availability) throw new BadRequestException('Say when you are available.');
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.volunteer_application (application_number, program_id, customer_id, first_name, last_name, email, phone, availability, experience, checks_held, lodged_in_app, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [await this.seq(c, 'VOLUNTEER_APP'), p.id, customerId, first, last, cust?.email || trim(dto?.email, 200), cust?.phone || trim(dto?.phone, 40), availability, trim(dto?.experience, 2000), trim(dto?.checksHeld, 300), !!opts.residentCustomerId, user])).rows[0].id);
    return this.getVolunteerApp(council, id);
  }
  /** Accepting puts the person on the volunteer register (the same register the
   *  brigades use), with the program as their group. */
  async decideVolunteerApp(council: string, user: string | null, id: string, dto: any) {
    const a = await this.getVolunteerApp(council, id);
    if (a.status !== 'lodged') throw new BadRequestException('This application has already been decided.');
    const to = dto?.decision === 'accept' ? 'accepted' : dto?.decision === 'decline' ? 'declined' : null;
    if (!to) throw new BadRequestException('Accept or decline.');
    const note = trim(dto?.note, 1000);
    if (to === 'declined' && !note) throw new BadRequestException('Give the reason, as it goes to the applicant.');
    await this.tenant.withUser(council, user, async (c) => {
      let volId: string | null = null;
      if (to === 'accepted') {
        volId = (await c.query(`INSERT INTO property.volunteer (member_number, brigade, first_name, last_name, email, phone, date_joined, status) VALUES ($1,$2,$3,$4,$5,$6,current_date,'active') RETURNING id`,
          [await this.seq(c, 'VOLUNTEER_NUMBER'), a.program, a.firstName, a.lastName, a.email, a.phone])).rows[0].id;
      }
      await c.query(`UPDATE property.volunteer_application SET status=$2, decision_note=$3, volunteer_id=$4, decided_by=$5, updated_at=now() WHERE id=$1`, [id, to, note, volId, user]);
    });
    await this.tell(council, a.customerId, `${a.applicationNumber}: ${to === 'accepted' ? 'welcome aboard' : 'not this time'}`, note || (to === 'accepted' ? `You are now a ${a.program} volunteer. The coordinator will be in touch.` : ''), 'GetInvolved', id);
    return this.getVolunteerApp(council, id);
  }
  async withdrawVolunteerApp(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const a = await this.getVolunteerApp(council, id);
    if (opts.residentCustomerId && a.customerId !== opts.residentCustomerId) throw new ForbiddenException('That application is not yours.');
    if (a.status !== 'lodged') throw new BadRequestException('Only an application not yet decided is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.volunteer_application SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getVolunteerApp(council, id);
  }

  // ---- plaque nominations -----------------------------------------------------------
  private static plqCols = `n.id, n.nomination_number AS "nominationNumber", n.kind, n.customer_id AS "customerId", n.nominator_name AS "nominatorName", n.honouring,
    n.proposed_location AS "proposedLocation", n.citation, n.connection, n.status, n.decision_note AS "decisionNote", n.installed_on AS "installedOn", n.lodged_in_app AS "lodgedInApp", n.created_at AS "lodgedAt"`;
  async getPlaque(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.plqCols} FROM property.plaque_nomination n WHERE n.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('Nomination not found.');
    return { ...r, installedOn: asYmd(r.installedOn) };
  }
  async listPlaques(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status) { params.push(status); where = 'WHERE n.status=$1'; }
    return (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.plqCols} FROM property.plaque_nomination n ${where} ORDER BY n.created_at DESC LIMIT 500`, params)).map((r) => ({ ...r, installedOn: asYmd(r.installedOn) }));
  }
  async nominatePlaque(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const kind = ['person', 'place', 'event'].includes(dto?.kind) ? dto.kind : null;
    if (!kind) throw new BadRequestException('Choose a person, a place or an event.');
    const honouring = trim(dto?.honouring, 200); if (!honouring) throw new BadRequestException('Name who or what the plaque would honour.');
    const citation = trim(dto?.citation, 4000);
    if (!citation || citation.length < 40) throw new BadRequestException('Explain why they should be commemorated (a short paragraph).');
    const customerId = opts.residentCustomerId || (isUuid(dto?.customerId) ? dto.customerId : null);
    const cust = customerId ? await this.customer(council, customerId) : null;
    const name = cust?.full_name || trim(dto?.nominatorName, 200); if (!name) throw new BadRequestException('Enter the nominator’s name.');
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.plaque_nomination (nomination_number, kind, customer_id, nominator_name, honouring, proposed_location, citation, connection, lodged_in_app, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [await this.seq(c, 'PLAQUE_NOMINATION'), kind, customerId, name, honouring, trim(dto?.proposedLocation, 300), citation, trim(dto?.connection, 500), !!opts.residentCustomerId, user])).rows[0].id);
    return this.getPlaque(council, id);
  }
  async decidePlaque(council: string, user: string | null, id: string, dto: any) {
    const n = await this.getPlaque(council, id);
    const to = ['assessing', 'approved', 'declined', 'installed'].includes(dto?.status) ? dto.status : null;
    if (!to) throw new BadRequestException('Choose assessing, approved, declined or installed.');
    const allowed: Record<string, string[]> = { assessing: ['lodged'], approved: ['lodged', 'assessing'], declined: ['lodged', 'assessing'], installed: ['approved'] };
    if (!allowed[to].includes(n.status)) throw new BadRequestException('That step does not follow from where the nomination is.');
    const note = trim(dto?.note, 2000);
    if (to === 'declined' && !note) throw new BadRequestException('Give the reasons, as they go to the nominator.');
    const installed = to === 'installed' ? asYmd(dto?.installedOn) || ymd(new Date()) : null;
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.plaque_nomination SET status=$2, decision_note=coalesce($3, decision_note), installed_on=coalesce($4::date, installed_on), decided_by=$5, updated_at=now() WHERE id=$1`, [id, to, note, installed, user]));
    if (to !== 'assessing') await this.tell(council, n.customerId, `${n.nominationNumber}: ${to === 'approved' ? 'approved' : to === 'declined' ? 'not approved' : 'installed'}`, note || `The plaque for ${n.honouring} is ${to}.`, 'GetInvolved', id);
    return this.getPlaque(council, id);
  }
  async withdrawPlaque(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const n = await this.getPlaque(council, id);
    if (opts.residentCustomerId && n.customerId !== opts.residentCustomerId) throw new ForbiddenException('That nomination is not yours.');
    if (!['lodged', 'assessing'].includes(n.status)) throw new BadRequestException('Only an undecided nomination is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.plaque_nomination SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getPlaque(council, id);
  }
  async residentGetInvolved(council: string, customerId: string) {
    const programs = (await this.programs(council)).filter((p) => p.isActive).map(({ isActive, sortOrder, code, ...p }) => p);
    const applications = (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.volCols} FROM ${ResidentDealingsService.volFrom} WHERE a.customer_id=$1 ORDER BY a.created_at DESC`, [customerId]))
      .map((a) => { const { volunteerId, email, phone, ...rest } = ResidentDealingsService.strip(a); return { ...rest, canWithdraw: a.status === 'lodged' }; });
    const nominations = (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.plqCols} FROM property.plaque_nomination n WHERE n.customer_id=$1 ORDER BY n.created_at DESC`, [customerId]))
      .map((n) => ({ ...ResidentDealingsService.strip(n), installedOn: asYmd(n.installedOn), canWithdraw: ['lodged', 'assessing'].includes(n.status) }));
    return { programs, applications, nominations };
  }

  // ---- impounded articles and vehicles ------------------------------------------------
  private static impCols = `i.id, i.impound_number AS "impoundNumber", i.kind, i.description, i.registration, i.found_location AS "foundLocation", i.impounded_on AS "impoundedOn",
    i.held_at AS "heldAt", i.owner_customer_id AS "ownerCustomerId", o.full_name AS "ownerName", i.owner_notified_on AS "ownerNotifiedOn", i.dispose_after AS "disposeAfter", i.status,
    i.claim_detail AS "claimDetail", i.claimed_by_customer_id AS "claimedByCustomerId", i.claimed_at AS "claimedAt", inv.invoice_number AS "invoiceNumber", inv.total AS "invoiceTotal",
    inv.balance AS "invoiceBalance", i.released_on AS "releasedOn", i.outcome_note AS "outcomeNote"`;
  private static impFrom = `property.impounded_item i LEFT JOIN property.customer o ON o.id=i.owner_customer_id LEFT JOIN property.ar_invoice inv ON inv.id=i.fee_invoice_id`;
  private static impShape(r: any) {
    return { ...r, impoundedOn: asYmd(r.impoundedOn), ownerNotifiedOn: asYmd(r.ownerNotifiedOn), disposeAfter: asYmd(r.disposeAfter), releasedOn: asYmd(r.releasedOn),
      invoiceTotal: money(r.invoiceTotal), invoiceBalance: money(r.invoiceBalance), paid: !!r.invoiceNumber && Number(r.invoiceBalance) <= 0.005 };
  }
  async getImpound(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.impCols} FROM ${ResidentDealingsService.impFrom} WHERE i.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('Impounded item not found.');
    return ResidentDealingsService.impShape(r);
  }
  async listImpound(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status === 'open') where = `WHERE i.status IN ('held','claimed','awaiting_payment')`;
    else if (status) { params.push(status); where = 'WHERE i.status=$1'; }
    return (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.impCols} FROM ${ResidentDealingsService.impFrom} ${where} ORDER BY i.impounded_on DESC, i.created_at DESC LIMIT 500`, params)).map(ResidentDealingsService.impShape);
  }
  async recordImpound(council: string, user: string | null, dto: any) {
    const kind = IMPOUND_KINDS.includes(dto?.kind) ? dto.kind : null; if (!kind) throw new BadRequestException('Choose what was impounded.');
    const description = trim(dto?.description, 500); if (!description) throw new BadRequestException('Describe what was impounded.');
    const found = trim(dto?.foundLocation, 300); if (!found) throw new BadRequestException('Say where it was found.');
    const on = asYmd(dto?.impoundedOn) || ymd(new Date());
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.impounded_item (impound_number, kind, description, registration, found_location, impounded_on, held_at, dispose_after, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [await this.seq(c, 'IMPOUND_ITEM'), kind, description, trim(dto?.registration, 20)?.toUpperCase() || null, found, on, trim(dto?.heldAt, 200), asYmd(dto?.disposeAfter), user])).rows[0].id);
    return this.getImpound(council, id);
  }
  /** Name the owner once the council knows who it is (from the registration, a
   *  label, or the owner coming in). Only then does the owner see it in the app. */
  async identifyOwner(council: string, user: string | null, id: string, dto: any) {
    const i = await this.getImpound(council, id);
    if (!['held', 'claimed'].includes(i.status)) throw new BadRequestException('This item has already been dealt with.');
    if (!isUuid(dto?.customerId) || !(await this.customer(council, dto.customerId))) throw new BadRequestException('Choose the owner from the customer register.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.impounded_item SET owner_customer_id=$2, owner_notified_on=current_date, updated_at=now() WHERE id=$1`, [id, dto.customerId]));
    await this.tell(council, dto.customerId, `${i.impoundNumber}: the council is holding your ${i.kind === 'vehicle' ? 'vehicle' : 'property'}`,
      `${i.description}${i.registration ? ` (${i.registration})` : ''}, impounded ${i.impoundedOn} from ${i.foundLocation}.${i.disposeAfter ? ` It may be disposed of after ${i.disposeAfter} if not claimed.` : ''} Claim it in the app.`, 'Impounded', id);
    return this.getImpound(council, id);
  }
  private async releaseFee(council: string, i: any): Promise<{ fee: number; days: number; storage: number }> {
    const fee = await this.rule(council, i.kind === 'vehicle' ? 'impound_vehicle_release_fee' : 'impound_release_fee', i.kind === 'vehicle' ? 'vehicle release fee' : 'release fee');
    const daily = await this.rule(council, 'impound_storage_daily', 'daily storage charge');
    // Whole calendar days held, by the council's own date, less the first day.
    const held = Number((await this.tenant.query<any>(council, `SELECT (timezone(property.council_timezone(), now())::date - $1::date) AS d`, [i.impoundedOn]))[0]?.d ?? 0);
    const days = Math.max(0, held - 1);
    return { fee, days, storage: Math.round(days * daily * 100) / 100 };
  }
  async claimImpound(council: string, user: string | null, id: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const i = await this.getImpound(council, id);
    if (opts.residentCustomerId && i.ownerCustomerId !== opts.residentCustomerId) throw new ForbiddenException('That item is not one the council is holding for you.');
    if (i.status !== 'held') throw new BadRequestException('This item has already been claimed or dealt with.');
    const detail = trim(dto?.detail, 1000);
    if (!detail) throw new BadRequestException('Say how you can show it is yours (for example, registration papers or a receipt you will bring).');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.impounded_item SET status='claimed', claim_detail=$2, claimed_by_customer_id=$3, claimed_at=now(), updated_at=now() WHERE id=$1`, [id, detail, opts.residentCustomerId || i.ownerCustomerId]));
    return this.getImpound(council, id);
  }
  /** Approve the release: the release fee plus storage after the first day is
   *  invoiced to the owner, unless waived. Collection is recorded once paid. */
  async approveRelease(council: string, user: string | null, id: string, dto: any) {
    const i = await this.getImpound(council, id);
    if (i.status !== 'claimed') throw new BadRequestException('Approve the release of a claimed item.');
    const owner = i.claimedByCustomerId || i.ownerCustomerId;
    if (!owner) throw new BadRequestException('Name the owner first.');
    let invId: string | null = null;
    if (dto?.waive !== true) {
      const f = await this.releaseFee(council, i);
      const lines: any[] = [{ description: `Release of impounded ${i.kind === 'vehicle' ? 'vehicle' : 'item'}, ${i.impoundNumber}`, quantity: 1, unitPrice: f.fee, taxable: false }];
      if (f.storage > 0.005) lines.push({ description: `Storage, ${f.days} day(s)`, quantity: 1, unitPrice: f.storage, taxable: false });
      if (f.fee + f.storage > 0.005) {
        let debtor = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [owner]))[0]?.id;
        if (!debtor) { const cu = await this.customer(council, owner); debtor = (await this.ar.saveDebtor(council, user, { name: cu?.full_name || 'Owner', email: cu?.email || null, phone: cu?.phone || null, customerId: owner })).id; }
        invId = (await this.ar.createInvoice(council, user, { debtorId: debtor, description: `Impounded item ${i.impoundNumber}`, lines })).id;
      }
    } else if (!trim(dto?.note)) throw new BadRequestException('Record why the fee is waived.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.impounded_item SET status='awaiting_payment', fee_invoice_id=$2, outcome_note=coalesce($3, outcome_note), updated_at=now() WHERE id=$1`, [id, invId, trim(dto?.note, 1000)]));
    const after = await this.getImpound(council, id);
    await this.tell(council, owner, `${i.impoundNumber}: ready to collect`, after.invoiceNumber ? `Pay invoice ${after.invoiceNumber} (${after.invoiceTotal}) in the app, then collect it${i.heldAt ? ` from ${i.heldAt}` : ''}, bringing proof it is yours.` : `Collect it${i.heldAt ? ` from ${i.heldAt}` : ''}, bringing proof it is yours.`, 'Impounded', id);
    return after;
  }
  async recordRelease(council: string, user: string | null, id: string, dto: any) {
    const i = await this.getImpound(council, id);
    if (i.status !== 'awaiting_payment') throw new BadRequestException('Approve the release first.');
    if (i.invoiceNumber && !i.paid) throw new BadRequestException(`Invoice ${i.invoiceNumber} has not been paid yet.`);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.impounded_item SET status='released', released_on=current_date, released_by=$2, outcome_note=coalesce($3, outcome_note), updated_at=now() WHERE id=$1`, [id, user, trim(dto?.note, 1000)]));
    return this.getImpound(council, id);
  }
  async disposeImpound(council: string, user: string | null, id: string, dto: any) {
    const i = await this.getImpound(council, id);
    if (!['held'].includes(i.status)) throw new BadRequestException('Only an unclaimed item is disposed of or sold.');
    if (i.disposeAfter && i.disposeAfter > ymd(new Date())) throw new BadRequestException(`It is held until ${i.disposeAfter}.`);
    const to = dto?.outcome === 'sold' ? 'sold' : 'disposed';
    const note = trim(dto?.note, 1000); if (!note) throw new BadRequestException('Record how it was disposed of or sold.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.impounded_item SET status=$2, outcome_note=$3, released_by=$4, released_on=current_date, updated_at=now() WHERE id=$1`, [id, to, note, user]));
    return this.getImpound(council, id);
  }

  // ---- surrendering a vehicle -------------------------------------------------------
  private static vsCols = `v.id, v.surrender_number AS "surrenderNumber", v.customer_id AS "customerId", v.owner_name AS "ownerName", v.registration, v.make_model AS "makeModel", v.vin,
    v.location, v.notes, v.status, v.collection_on AS "collectionOn", v.decision_note AS "decisionNote", v.lodged_in_app AS "lodgedInApp", v.created_at AS "lodgedAt"`;
  async getSurrender(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.vsCols} FROM property.vehicle_surrender v WHERE v.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('Surrender not found.');
    return { ...r, collectionOn: asYmd(r.collectionOn) };
  }
  async listSurrenders(council: string, status?: string) {
    const params: any[] = []; let where = '';
    if (status) { params.push(status); where = 'WHERE v.status=$1'; }
    return (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.vsCols} FROM property.vehicle_surrender v ${where} ORDER BY v.created_at DESC LIMIT 500`, params)).map((r) => ({ ...r, collectionOn: asYmd(r.collectionOn) }));
  }
  async surrenderVehicle(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    if (dto?.isRegisteredOwner !== true) throw new BadRequestException('Only the registered owner can surrender a vehicle. Confirm that you are.');
    const makeModel = trim(dto?.makeModel, 120); if (!makeModel) throw new BadRequestException('Give the make and model.');
    const location = trim(dto?.location, 300); if (!location) throw new BadRequestException('Say where the vehicle is.');
    const rego = trim(dto?.registration, 20)?.toUpperCase() || null; const vin = trim(dto?.vin, 30)?.toUpperCase() || null;
    if (!rego && !vin) throw new BadRequestException('Give the registration number or, if it is unregistered, the VIN.');
    const customerId = opts.residentCustomerId || (isUuid(dto?.customerId) ? dto.customerId : null);
    const cust = customerId ? await this.customer(council, customerId) : null;
    const name = cust?.full_name || trim(dto?.ownerName, 200); if (!name) throw new BadRequestException('Enter the owner’s name.');
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.vehicle_surrender (surrender_number, customer_id, owner_name, registration, make_model, vin, location, is_registered_owner, notes, lodged_in_app, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8,$9,$10) RETURNING id`,
      [await this.seq(c, 'VEHICLE_SURRENDER'), customerId, name, rego, makeModel, vin, location, trim(dto?.notes, 1000), !!opts.residentCustomerId, user])).rows[0].id);
    return this.getSurrender(council, id);
  }
  async decideSurrender(council: string, user: string | null, id: string, dto: any) {
    const v = await this.getSurrender(council, id);
    const to = ['accepted', 'collected', 'declined'].includes(dto?.status) ? dto.status : null;
    if (!to) throw new BadRequestException('Accept, record collection, or decline.');
    const allowed: Record<string, string[]> = { accepted: ['lodged'], declined: ['lodged'], collected: ['accepted'] };
    if (!allowed[to].includes(v.status)) throw new BadRequestException('That step does not follow from where the surrender is.');
    const note = trim(dto?.note, 1000);
    if (to === 'declined' && !note) throw new BadRequestException('Give the reason, as it goes to the owner.');
    const on = to === 'accepted' ? asYmd(dto?.collectionOn) : null;
    if (to === 'accepted' && (!on || on < ymd(new Date()))) throw new BadRequestException('Give the collection date (today or later).');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.vehicle_surrender SET status=$2, collection_on=coalesce($3::date, collection_on), decision_note=coalesce($4, decision_note), decided_by=$5, updated_at=now() WHERE id=$1`, [id, to, on, note, user]));
    if (to !== 'collected') await this.tell(council, v.customerId, `${v.surrenderNumber}: ${to === 'accepted' ? `collection on ${on}` : 'not accepted'}`, to === 'accepted' ? `The council will collect the ${v.makeModel} from ${v.location} on ${on}. Leave the keys as arranged.${note ? ' ' + note : ''}` : note!, 'Impounded', id);
    return this.getSurrender(council, id);
  }
  async withdrawSurrender(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const v = await this.getSurrender(council, id);
    if (opts.residentCustomerId && v.customerId !== opts.residentCustomerId) throw new ForbiddenException('That surrender is not yours.');
    if (!['lodged', 'accepted'].includes(v.status)) throw new BadRequestException('Only a surrender not yet collected is withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.vehicle_surrender SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getSurrender(council, id);
  }
  async residentImpound(council: string, customerId: string) {
    const items = (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.impCols} FROM ${ResidentDealingsService.impFrom} WHERE (i.owner_customer_id=$1 OR i.claimed_by_customer_id=$1) ORDER BY i.impounded_on DESC`, [customerId]))
      .map(ResidentDealingsService.impShape).map((i) => { const { ownerName, ...rest } = ResidentDealingsService.strip(i); return { ...rest, canClaim: i.status === 'held' }; });
    const surrenders = (await this.tenant.query<any>(council, `SELECT ${ResidentDealingsService.vsCols} FROM property.vehicle_surrender v WHERE v.customer_id=$1 ORDER BY v.created_at DESC`, [customerId]))
      .map((v) => ({ ...ResidentDealingsService.strip(v), collectionOn: asYmd(v.collectionOn), canWithdraw: ['lodged', 'accepted'].includes(v.status) }));
    return { items, surrenders };
  }
}

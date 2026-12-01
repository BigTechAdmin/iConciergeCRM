import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { InfringementsService } from '../infringements/infringements.service';
import { RangerService } from './ranger.service';

/* =============================================================================
 * THE RANGER IN THE FIELD (WP13.22)
 *
 * A phone sized screen for the three things a ranger does away from the desk:
 * issue a penalty notice, record a complaint, and log an incident they come
 * across. Each is ONE call carrying the key the device made, so a call queued
 * without coverage and sent on reconnection is recorded once (the
 * Idempotency-Key interceptor). The time recorded is when the ranger saw it on
 * the device, not when the phone found coverage, and the location is kept
 * with it when the ranger allows it.
 *
 * A penalty notice is created and issued together. If it cannot be issued as
 * it stands (a notice served in person names nobody, say), it is kept as a
 * draft with the reason, so what the ranger saw is never lost, and the draft is
 * finished at the desk. Complaints and incidents become compliance cases, the
 * complainant's details kept on the case for the officer, never shown to the
 * person complained about.
 * ========================================================================== */
const trim = (v: any) => { const s = v == null ? '' : String(v).trim(); return s || null; };
const num = (v: any) => (v == null || v === '' ? null : Number(v));

@Injectable()
export class RangerFieldService {
  constructor(private readonly tenant: TenantService, private readonly infringements: InfringementsService, private readonly ranger: RangerService) {}

  private where(dto: any) {
    const lat = num(dto?.latitude); const lng = num(dto?.longitude);
    if ((lat != null && !(lat >= -90 && lat <= 90)) || (lng != null && !(lng >= -180 && lng <= 180))) throw new BadRequestException('That location is not a place on earth.');
    return lat != null && lng != null ? { lat, lng, text: `${lat.toFixed(5)}, ${lng.toFixed(5)}` } : null;
  }
  private when(dto: any) {
    const at = trim(dto?.observedAt);
    if (!at || Number.isNaN(Date.parse(at))) throw new BadRequestException('The device did not send when this was seen.');
    if (Date.parse(at) > Date.now() + 10 * 60 * 1000) throw new BadRequestException('That time is in the future. Check the clock on the phone.');
    return new Date(at).toISOString();
  }

  /** The offences a ranger can pick from on the phone, short. */
  offences(council: string) {
    return this.tenant.query(council,
      `SELECT o.id, o.code, o.short_title AS "shortTitle", o.is_vehicle AS "isVehicle", o.category
         FROM property.offence o WHERE o.is_active ORDER BY o.category NULLS LAST, o.code`);
  }

  async notice(council: string, user: string | null, officerName: string | null, dto: any) {
    const at = this.when(dto);
    const place = this.where(dto);
    const code = trim(dto?.offenceCode);
    let offenceId = trim(dto?.offenceId);
    if (!offenceId && code) {
      const [o] = await this.tenant.query<any>(council, `SELECT id FROM property.offence WHERE upper(code)=upper($1)`, [code]);
      if (!o) throw new BadRequestException(`There is no offence ${code}.`);
      offenceId = o.id;
    }
    if (!offenceId) throw new BadRequestException('Choose the offence.');
    const locationText = trim(dto?.locationText) || (place ? `Near ${place.text}` : null);
    if (!locationText) throw new BadRequestException('Say where the offence was, or let the phone record the location.');
    const notes = [trim(dto?.notes), place ? `Recorded in the field at ${place.text}${num(dto?.accuracy) != null ? ` (within ${Math.round(Number(dto.accuracy))} m)` : ''}.` : 'Recorded in the field.'].filter(Boolean).join(' ');
    const draft: any = await this.infringements.create(council, user, officerName, {
      offenceId, offenceAt: at, locationText, plate: trim(dto?.plate), plateState: trim(dto?.plateState), vehicleMake: trim(dto?.vehicleMake),
      vehicleModel: trim(dto?.vehicleModel), recipientName: trim(dto?.recipientName), recipientAddress: trim(dto?.recipientAddress),
      isCompany: dto?.isCompany === true, notes,
    });
    const id = draft?.id;
    const method = trim(dto?.serviceMethod) || (trim(dto?.plate) && !trim(dto?.recipientName) ? 'on_vehicle' : 'in_person');
    try {
      const issued: any = await this.infringements.issue(council, user, officerName, id, { serviceMethod: method, servedAt: new Date().toISOString() });
      return { id, noticeNumber: draft?.noticeNumber || issued?.noticeNumber || null, issued: true, serviceMethod: method, amount: issued?.amount ?? draft?.amount ?? null };
    } catch (e: any) {
      return { id, noticeNumber: draft?.noticeNumber || null, issued: false, keptAsDraft: e?.message || String(e) };
    }
  }

  /** A complaint or an incident, as a compliance case. */
  async report(council: string, user: string | null, dto: any) {
    const kind = String(dto?.kind || '');
    if (!['complaint', 'incident'].includes(kind)) throw new BadRequestException('Is this a complaint someone made, or an incident you came across?');
    const at = this.when(dto);
    const place = this.where(dto);
    const description = trim(dto?.description);
    if (!description) throw new BadRequestException(kind === 'complaint' ? 'Say what the complaint is.' : 'Say what you found.');
    const locationText = trim(dto?.locationText) || (place ? `Near ${place.text}` : null);
    if (!locationText && !dto?.propertyId) throw new BadRequestException('Say where, or let the phone record the location.');
    const complainant = kind === 'complaint' ? [trim(dto?.complainantName), trim(dto?.complainantPhone)].filter(Boolean).join(', ') : '';
    const k: any = await this.ranger.openCase(council, user, {
      category: trim(dto?.category) || 'other', propertyId: dto?.propertyId || null, locationText,
      subjectName: trim(dto?.subjectName),
      description: `${kind === 'complaint' ? 'Complaint received in the field' : 'Incident found in the field'} at ${at.slice(0, 16).replace('T', ' ')} UTC. ${description}`,
    });
    if (complainant) await this.ranger.addCaseNote(council, user, k.id, { kind: 'contact', note: `Complainant: ${complainant}. Not to be disclosed to the person complained about.` });
    if (place) await this.ranger.addCaseNote(council, user, k.id, { kind: 'site_visit', note: `Recorded at ${place.text}${num(dto?.accuracy) != null ? ` (within ${Math.round(Number(dto.accuracy))} m)` : ''}.` });
    return { id: k.id, caseNumber: k.caseNumber, kind };
  }
}

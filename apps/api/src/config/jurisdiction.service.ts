import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { AREAS, JurisdictionArea, JurisdictionProfile, PROFILES, areaRows } from './jurisdiction-profiles';

/* =============================================================================
 * THE STATE PACKS (the Market Leadership Requirements, ML-10 to ML-15; build
 * 13d; migration 0471). The council's state decides the profile; each area of
 * it is "awaiting practitioner check" until a check is recorded for that state
 * and area. See jurisdiction-profiles.ts for what each area holds.
 * ===========================================================================*/
const D = /^\d{4}-\d{2}-\d{2}$/;
const txt = (v: any, n = 500) => String(v ?? '').trim().slice(0, n) || null;

@Injectable()
export class JurisdictionService {
  constructor(private readonly tenant: TenantService) {}

  /** The council's own state code, NSW when nothing is set (as the rest of the product assumes). */
  async stateOf(council: string): Promise<string> {
    const [r] = await this.tenant.query<any>(council, `SELECT property.council_state_code() AS s`).catch(() => [] as any[]);
    const s = String(r?.s || '').toUpperCase();
    return PROFILES[s] ? s : 'NSW';
  }

  /** The council's profile, for code that needs one value from it. */
  async profile(council: string): Promise<JurisdictionProfile> { return PROFILES[await this.stateOf(council)]; }

  private async view(council: string, state: string) {
    const p = PROFILES[state];
    const checks = await this.tenant.query<any>(council,
      `SELECT area, checked_name AS "checkedName", checked_role AS "checkedRole", checked_on::text AS "checkedOn", reference, note, recorded_at AS "recordedAt"
         FROM property.jurisdiction_check WHERE state=$1`, [state]);
    const areas = AREAS.map((a) => {
      const c = checks.find((x) => x.area === a.key) || null;
      return { key: a.key, label: a.label, who: a.who, rows: areaRows(p, a.key), status: c ? 'checked' : 'awaiting', statusText: c ? `Checked by ${c.checkedName}${c.checkedRole ? ` (${c.checkedRole})` : ''} on ${c.checkedOn.split('-').reverse().join('/')}${c.reference ? `, ${c.reference}` : ''}.` : `Awaiting practitioner check by ${a.who}.`, check: c };
    });
    return { state, name: p.name, hasCouncils: p.hasCouncils, areas, checked: areas.filter((a) => a.status === 'checked').length, awaiting: areas.filter((a) => a.status === 'awaiting').length };
  }

  async current(council: string) { return { ...(await this.view(council, await this.stateOf(council))), current: true }; }

  async forState(council: string, state: string) {
    const s = String(state || '').toUpperCase();
    if (!PROFILES[s]) throw new NotFoundException(`There is no state pack for ${state}. The packs are ${Object.keys(PROFILES).join(', ')}.`);
    return { ...(await this.view(council, s)), current: s === (await this.stateOf(council)) };
  }

  states() { return Object.values(PROFILES).map((p) => ({ state: p.state, name: p.name, hasCouncils: p.hasCouncils })); }

  async recordCheck(council: string, user: string | null, state: string, area: string, b: any) {
    const s = String(state || '').toUpperCase();
    if (!PROFILES[s]) throw new NotFoundException(`There is no state pack for ${state}.`);
    if (!AREAS.some((a) => a.key === area)) throw new BadRequestException(`There is no area called ${area}. The areas are ${AREAS.map((a) => a.key).join(', ')}.`);
    const name = txt(b?.checkedName, 120);
    if (!name) throw new BadRequestException('Give the name of the practitioner who checked it.');
    const on = D.test(String(b?.checkedOn || '')) ? b.checkedOn : null;
    if (!on) throw new BadRequestException('Give the date they checked it.');
    if (on > new Date().toISOString().slice(0, 10)) throw new BadRequestException('A check cannot be dated in the future.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.jurisdiction_check (state, area, checked_by, checked_name, checked_role, checked_on, reference, note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (state, area) DO UPDATE SET checked_by=EXCLUDED.checked_by, checked_name=EXCLUDED.checked_name, checked_role=EXCLUDED.checked_role,
         checked_on=EXCLUDED.checked_on, reference=EXCLUDED.reference, note=EXCLUDED.note, recorded_at=now()`,
      [s, area as JurisdictionArea, user, name, txt(b?.checkedRole, 120), on, txt(b?.reference, 200), txt(b?.note, 2000)]));
    return this.forState(council, s);
  }

  async clearCheck(council: string, user: string | null, state: string, area: string) {
    const s = String(state || '').toUpperCase();
    const r = await this.tenant.withUser(council, user, (c) => c.query(`DELETE FROM property.jurisdiction_check WHERE state=$1 AND area=$2`, [s, area]));
    if (!r.rowCount) throw new NotFoundException('That area has no recorded check.');
    return this.forState(council, s);
  }
}

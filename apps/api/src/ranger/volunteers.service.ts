import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { hasPermission } from '../auth/auth.decorators';

/* =============================================================================
 * BUSHFIRE BRIGADE VOLUNTEERS (WP13.20, WP13.21; migration 0412)
 *
 * The register of brigade members: who they are, how to reach them, their next
 * of kin, and the clearances, licences and certificates that run out. A
 * credential coming up for expiry goes on the staff reminder digest, and the
 * list of members with a lapsed one is a click away, because a volunteer on a
 * fire ground with a lapsed licence is the council's exposure, not theirs.
 *
 * MEDICAL INFORMATION is kept in its own table and is returned only to a person
 * holding `orders.volunteer_medical`. Everyone else who can see the register
 * sees that a member has medical information recorded, never what it is.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: any) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
const trim = (v: any) => { const s = v == null ? '' : String(v).trim(); return s || null; };
export const MEDICAL_PERMISSION = 'orders.volunteer_medical';

@Injectable()
export class VolunteersService {
  constructor(private readonly tenant: TenantService) {}

  private canMedical(me: any): boolean {
    return hasPermission(me?.permissions, MEDICAL_PERMISSION);
  }

  async list(council: string, q: any = {}) {
    const where: string[] = []; const p: any[] = [];
    if (q.brigade) { p.push(q.brigade); where.push(`v.brigade=$${p.length}`); }
    if (q.status) { p.push(q.status); where.push(`v.status=$${p.length}`); }
    if (q.search) { p.push('%' + String(q.search).trim() + '%'); where.push(`(v.first_name ILIKE $${p.length} OR v.last_name ILIKE $${p.length} OR v.member_number ILIKE $${p.length})`); }
    const rows = await this.tenant.query<any>(council,
      `SELECT v.id, v.member_number AS "memberNumber", v.brigade, v.first_name AS "firstName", v.last_name AS "lastName",
              v.role, v.phone, v.email, v.status, v.date_joined AS "dateJoined",
              (SELECT count(*)::int FROM property.volunteer_credential k WHERE k.volunteer_id=v.id AND k.expires_on < current_date) AS "expiredCredentials",
              (SELECT min(k.expires_on) FROM property.volunteer_credential k WHERE k.volunteer_id=v.id AND k.expires_on >= current_date) AS "nextExpiry"
         FROM property.volunteer v
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY v.brigade, v.last_name, v.first_name LIMIT 2000`, p);
    return rows.map((r) => ({ ...r, dateJoined: day(r.dateJoined), nextExpiry: day(r.nextExpiry) }));
  }

  async get(council: string, me: any, id: string) {
    const [v] = await this.tenant.query<any>(council,
      `SELECT v.id, v.member_number AS "memberNumber", v.brigade, v.first_name AS "firstName", v.last_name AS "lastName",
              v.role, v.email, v.phone, v.address, v.date_joined AS "dateJoined", v.status,
              v.next_of_kin_name AS "nextOfKinName", v.next_of_kin_phone AS "nextOfKinPhone",
              v.next_of_kin_relationship AS "nextOfKinRelationship",
              m.information AS medical, (m.volunteer_id IS NOT NULL AND btrim(COALESCE(m.information,'')) <> '') AS "hasMedical"
         FROM property.volunteer v LEFT JOIN property.volunteer_medical m ON m.volunteer_id=v.id
        WHERE v.id=$1`, [id]);
    if (!v) throw new NotFoundException('That member is not on the register.');
    const credentials = await this.tenant.query<any>(council,
      `SELECT id, kind, reference, issued_on AS "issuedOn", expires_on AS "expiresOn", notes
         FROM property.volunteer_credential WHERE volunteer_id=$1 ORDER BY expires_on NULLS LAST, kind`, [id]);
    const t = new Date().toISOString().slice(0, 10);
    const canSee = this.canMedical(me);
    const out: any = { ...v, dateJoined: day(v.dateJoined), canSeeMedical: canSee,
      credentials: credentials.map((k) => ({ ...k, issuedOn: day(k.issuedOn), expiresOn: day(k.expiresOn), expired: !!k.expiresOn && day(k.expiresOn)! < t })) };
    if (!canSee) delete out.medical;
    return out;
  }

  async save(council: string, user: string | null, dto: any) {
    const first = trim(dto?.firstName); const last = trim(dto?.lastName); const brigade = trim(dto?.brigade);
    if (!first || !last) throw new BadRequestException('Give the member\'s first and last name.');
    if (!brigade) throw new BadRequestException('Say which brigade the member belongs to.');
    const status = trim(dto?.status) || 'active';
    if (!['active', 'inactive', 'resigned'].includes(status)) throw new BadRequestException('A member is active, inactive or resigned.');
    const joined = trim(dto?.dateJoined);
    if (joined && !D.test(joined)) throw new BadRequestException('Give the date joined as a date.');
    const email = trim(dto?.email);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new BadRequestException('That email address does not look right.');
    return this.tenant.withUser(council, user, async (c) => {
      const p = [brigade, first, last, trim(dto?.role), email, trim(dto?.phone), trim(dto?.address), joined, status,
        trim(dto?.nextOfKinName), trim(dto?.nextOfKinPhone), trim(dto?.nextOfKinRelationship)];
      if (dto?.id) {
        const r = await c.query(
          `UPDATE property.volunteer SET brigade=$2, first_name=$3, last_name=$4, role=$5, email=$6, phone=$7, address=$8,
                  date_joined=$9::date, status=$10, next_of_kin_name=$11, next_of_kin_phone=$12, next_of_kin_relationship=$13, updated_at=now()
            WHERE id=$1 RETURNING id, member_number AS "memberNumber"`, [dto.id, ...p]);
        if (!r.rowCount) throw new NotFoundException('That member is not on the register.');
        return r.rows[0];
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('VOLUNTEER_NUMBER') AS v`)).rows[0].v;
      const r = await c.query(
        `INSERT INTO property.volunteer (member_number, brigade, first_name, last_name, role, email, phone, address, date_joined, status,
                                         next_of_kin_name, next_of_kin_phone, next_of_kin_relationship)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,$11,$12,$13) RETURNING id, member_number AS "memberNumber"`, [num, ...p]);
      return r.rows[0];
    });
  }

  async saveMedical(council: string, me: any, user: string | null, id: string, dto: any) {
    if (!this.canMedical(me)) throw new ForbiddenException(`Recording a member's medical information needs ${MEDICAL_PERMISSION}.`);
    return this.tenant.withUser(council, user, async (c) => {
      const [v] = (await c.query(`SELECT 1 FROM property.volunteer WHERE id=$1`, [id])).rows;
      if (!v) throw new NotFoundException('That member is not on the register.');
      await c.query(
        `INSERT INTO property.volunteer_medical (volunteer_id, information, updated_by, updated_at) VALUES ($1,$2,$3,now())
         ON CONFLICT (volunteer_id) DO UPDATE SET information=EXCLUDED.information, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [id, trim(dto?.information), user]);
      return { ok: true };
    });
  }

  async addCredential(council: string, user: string | null, id: string, dto: any) {
    const kind = trim(dto?.kind);
    if (!kind) throw new BadRequestException('Say what the credential is, for example a working with children check or a heavy rigid licence.');
    const issued = trim(dto?.issuedOn); const expires = trim(dto?.expiresOn);
    if ((issued && !D.test(issued)) || (expires && !D.test(expires))) throw new BadRequestException('Give the dates as dates.');
    if (issued && expires && expires < issued) throw new BadRequestException('A credential cannot expire before it was issued.');
    return this.tenant.withUser(council, user, async (c) => {
      const [v] = (await c.query(`SELECT 1 FROM property.volunteer WHERE id=$1`, [id])).rows;
      if (!v) throw new NotFoundException('That member is not on the register.');
      const r = await c.query(
        `INSERT INTO property.volunteer_credential (volunteer_id, kind, reference, issued_on, expires_on, notes)
         VALUES ($1,$2,$3,$4::date,$5::date,$6) RETURNING id`, [id, kind, trim(dto?.reference), issued, expires, trim(dto?.notes)]);
      return { id: r.rows[0].id };
    });
  }

  async removeCredential(council: string, user: string | null, credentialId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.volunteer_credential WHERE id=$1`, [credentialId]);
      if (!r.rowCount) throw new NotFoundException('That credential is not on the register.');
      return { ok: true };
    });
  }

  /** Credentials expired or expiring within the window, for active members. */
  async expiring(council: string, q: any = {}) {
    const days = Math.max(0, Math.min(365, Number(q.days ?? 60) || 60));
    const rows = await this.tenant.query<any>(council,
      `SELECT k.id, k.kind, k.reference, k.expires_on AS "expiresOn", v.id AS "volunteerId", v.member_number AS "memberNumber",
              v.first_name || ' ' || v.last_name AS name, v.brigade
         FROM property.volunteer_credential k JOIN property.volunteer v ON v.id=k.volunteer_id
        WHERE v.status='active' AND k.expires_on IS NOT NULL
          AND k.expires_on <= (current_date + ($1 || ' days')::interval)::date
        ORDER BY k.expires_on, v.last_name`, [String(days)]);
    const t = new Date().toISOString().slice(0, 10);
    return rows.map((r) => ({ ...r, expiresOn: day(r.expiresOn), expired: day(r.expiresOn)! < t }));
  }

  async brigades(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT brigade, count(*)::int AS members, count(*) FILTER (WHERE status='active')::int AS active
         FROM property.volunteer GROUP BY brigade ORDER BY brigade`);
    return rows;
  }
}

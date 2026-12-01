import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * PLANT SERVICE HISTORY, COMPLIANCE AND THE ATTRACTIVE ITEMS REGISTER
 * (WP10.14, WP10.19, WP10.21, WP10.23, WP10.17; migration 0408)
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const r2 = (n: any) => (n == null || n === '' ? null : Math.round(Number(n) * 100) / 100);
const day = (v: any) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
const KINDS = ['registration', 'inspection', 'certification', 'insurance'];
const ITEM_STATUS: Record<string, string> = { issued: 'in_use', returned: 'in_store', lost: 'lost', stolen: 'stolen', disposed: 'disposed', found: 'in_store' };

@Injectable()
export class PlantRecordsService {
  constructor(private readonly tenant: TenantService) {}

  /* ---- WP10.14: every service, kept ---------------------------------------- */
  async serviceHistory(council: string, plantId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT s.id, s.service_date AS "serviceDate", s.reading, s.description, s.cost, s.performed_by AS "performedBy",
              r.name AS regime, j.job_number AS "jobNumber"
         FROM property.plant_service_record s LEFT JOIN property.plant_service_regime r ON r.id=s.regime_id LEFT JOIN property.job j ON j.id=s.job_id
        WHERE s.plant_id=$1 ORDER BY s.service_date DESC, s.created_at DESC`, [plantId]);
    const readings = await this.tenant.query<any>(council,
      `SELECT reading_date AS date, reading FROM property.plant_meter_reading WHERE plant_id=$1 ORDER BY reading_date DESC LIMIT 200`, [plantId]);
    return {
      services: rows.map((r) => ({ ...r, serviceDate: day(r.serviceDate), reading: r.reading == null ? null : Number(r.reading), cost: r2(r.cost) })),
      readings: readings.map((r) => ({ date: day(r.date), reading: Number(r.reading) })),
      totals: { services: rows.length, cost: r2(rows.reduce((t, r) => t + Number(r.cost || 0), 0)) },
    };
  }
  /** Called when a service is recorded against a regime, so history is kept as
   *  well as the regime's last service moving on. */
  async addServiceRecord(c: any, user: string | null, plantId: string, regimeId: string | null, dto: any) {
    const date = D.test(String(dto?.serviceDate || '')) ? dto.serviceDate : new Date().toISOString().slice(0, 10);
    const r = await c.query(
      `INSERT INTO property.plant_service_record (plant_id, regime_id, service_date, reading, description, cost, job_id, performed_by, created_by)
       VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [plantId, regimeId, date, dto?.reading == null || dto.reading === '' ? null : Number(dto.reading), dto?.description || null, r2(dto?.cost), dto?.jobId || null, dto?.performedBy || null, user]);
    return r.rows[0].id as string;
  }
  async recordAdHocService(council: string, user: string | null, plantId: string, dto: any) {
    if (!dto?.description) throw new BadRequestException('Say what was done.');
    return this.tenant.withUser(council, user, async (c) => {
      if (!(await c.query(`SELECT 1 FROM property.plant WHERE id=$1`, [plantId])).rowCount) throw new NotFoundException('That machine is not on the register.');
      return { id: await this.addServiceRecord(c, user, plantId, dto.regimeId || null, dto) };
    });
  }

  /* ---- WP10.23: registration, inspection and certification expiry ------------ */
  async compliance(council: string, q: any = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT k.id, k.plant_id AS "plantId", p.plant_number AS "plantNumber", p.name AS "plantName", k.kind, k.name, k.reference, k.issued_on AS "issuedOn",
              k.expires_on AS "expiresOn", k.provider, k.premium, k.sum_insured AS "sumInsured", k.status, k.notes, (k.expires_on - current_date) AS "daysLeft"
         FROM property.plant_compliance k JOIN property.plant p ON p.id=k.plant_id
        WHERE ($1::uuid IS NULL OR k.plant_id=$1::uuid) AND ($2::text IS NULL OR k.kind=$2) AND ($3::boolean IS NOT TRUE OR k.status='current')
          AND ($4::int IS NULL OR (k.status='current' AND k.expires_on <= current_date + $4::int))
        ORDER BY k.expires_on, p.plant_number`, [q.plantId || null, q.kind || null, q.current === 'true' || q.current === true, q.withinDays != null && q.withinDays !== '' ? Number(q.withinDays) : null]);
    return rows.map((r) => ({ ...r, issuedOn: day(r.issuedOn), expiresOn: day(r.expiresOn), premium: r2(r.premium), sumInsured: r2(r.sumInsured), daysLeft: Number(r.daysLeft), overdue: r.status === 'current' && Number(r.daysLeft) < 0 }));
  }
  async saveCompliance(council: string, user: string | null, dto: any) {
    if (!KINDS.includes(dto?.kind)) throw new BadRequestException('Record a registration, an inspection, a certification or insurance.');
    if (!String(dto?.name || '').trim()) throw new BadRequestException('Name it: "Registration", "Crane load test", "Comprehensive motor".');
    if (!D.test(String(dto?.expiresOn || ''))) throw new BadRequestException('Give the date it expires.');
    if (dto.issuedOn && dto.issuedOn > dto.expiresOn) throw new BadRequestException('It cannot expire before it was issued.');
    return this.tenant.withUser(council, user, async (c) => {
      const vals = [dto.kind, String(dto.name).trim(), dto.reference || null, dto.issuedOn || null, dto.expiresOn, dto.provider || null, r2(dto.premium), r2(dto.sumInsured), dto.notes || null];
      if (dto.id) {
        const r = await c.query(`UPDATE property.plant_compliance SET kind=$2, name=$3, reference=$4, issued_on=$5::date, expires_on=$6::date, provider=$7, premium=$8, sum_insured=$9, notes=$10, updated_at=now() WHERE id=$1 RETURNING id`, [dto.id, ...vals]);
        if (!r.rowCount) throw new NotFoundException('That record is not there.');
        return { id: dto.id };
      }
      if (!(await c.query(`SELECT 1 FROM property.plant WHERE id=$1`, [dto.plantId])).rowCount) throw new BadRequestException('Choose the machine.');
      const r = await c.query(`INSERT INTO property.plant_compliance (plant_id, kind, name, reference, issued_on, expires_on, provider, premium, sum_insured, notes, created_by) VALUES ($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9,$10,$11) RETURNING id`, [dto.plantId, ...vals, user]);
      return { id: r.rows[0].id };
    });
  }
  /** Renewing keeps the old record, marked renewed, and starts a new one. */
  async renewCompliance(council: string, user: string | null, id: string, dto: any) {
    if (!D.test(String(dto?.expiresOn || ''))) throw new BadRequestException('Give the date the renewal expires.');
    return this.tenant.withUser(council, user, async (c) => {
      const old = (await c.query(`SELECT * FROM property.plant_compliance WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!old) throw new NotFoundException('That record is not there.');
      if (old.status !== 'current') throw new BadRequestException('Only the current record is renewed.');
      if (dto.expiresOn <= day(old.expires_on)!) throw new BadRequestException(`A renewal runs past the old expiry, ${day(old.expires_on)}.`);
      const r = await c.query(
        `INSERT INTO property.plant_compliance (plant_id, kind, name, reference, issued_on, expires_on, provider, premium, sum_insured, notes, created_by)
         VALUES ($1,$2,$3,$4,COALESCE($5::date,current_date),$6::date,$7,$8,$9,$10,$11) RETURNING id`,
        [old.plant_id, old.kind, old.name, dto.reference ?? old.reference, dto.issuedOn || null, dto.expiresOn, dto.provider ?? old.provider, r2(dto.premium ?? old.premium), r2(dto.sumInsured ?? old.sum_insured), dto.notes || null, user]);
      await c.query(`UPDATE property.plant_compliance SET status='renewed', renewed_by_id=$2, updated_at=now() WHERE id=$1`, [id, r.rows[0].id]);
      return { id: r.rows[0].id };
    });
  }
  /** WP10.21: the insurance renewal schedule. */
  async insuranceSchedule(council: string) {
    const rows = await this.compliance(council, { kind: 'insurance', current: true });
    const [noCover] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.plant p WHERE p.status NOT IN ('decommissioned','disposed')
          AND NOT EXISTS (SELECT 1 FROM property.plant_compliance k WHERE k.plant_id=p.id AND k.kind='insurance' AND k.status='current' AND k.expires_on >= current_date)`);
    const byMonth = new Map<string, any>();
    for (const r of rows) { const m = r.expiresOn!.slice(0, 7); const g = byMonth.get(m) || { month: m, policies: 0, premium: 0, sumInsured: 0 }; g.policies++; g.premium = r2(g.premium + (r.premium || 0)); g.sumInsured = r2(g.sumInsured + (r.sumInsured || 0)); byMonth.set(m, g); }
    return { rows, byMonth: [...byMonth.values()], totals: { policies: rows.length, premium: r2(rows.reduce((t, r) => t + (r.premium || 0), 0)), sumInsured: r2(rows.reduce((t, r) => t + (r.sumInsured || 0), 0)) }, machinesWithoutCurrentCover: noCover.n };
  }

  /* ---- WP10.17: the attractive items register --------------------------------- */
  async items(council: string, q: any = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT i.id, i.item_number AS "itemNumber", i.description, i.category, i.make_model AS "makeModel", i.serial_number AS "serialNumber", i.location,
              cc.code AS "costCentre", i.custodian_employee_id AS "custodianId", NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS custodian,
              i.purchase_date AS "purchaseDate", i.cost, i.status, i.status_date AS "statusDate", i.last_sighted_on AS "lastSightedOn", i.last_sighted_by AS "lastSightedBy"
         FROM property.attractive_item i LEFT JOIN property.gl_cost_centre cc ON cc.id=i.cost_centre_id LEFT JOIN property.employee e ON e.id=i.custodian_employee_id
        WHERE ($1::text IS NULL OR i.status=$1) AND ($2::text IS NULL OR i.category=$2) AND ($3::uuid IS NULL OR i.custodian_employee_id=$3::uuid)
          AND ($4::text IS NULL OR i.item_number ILIKE $4 OR i.description ILIKE $4 OR i.serial_number ILIKE $4)
          AND ($5::date IS NULL OR (i.status IN ('in_use','in_store') AND (i.last_sighted_on IS NULL OR i.last_sighted_on < $5::date)))
        ORDER BY i.item_number LIMIT 2000`, [q.status || null, q.category || null, q.custodianId || null, q.q ? `%${q.q}%` : null, D.test(String(q.notSightedSince || '')) ? q.notSightedSince : null]);
    const out = rows.map((r) => ({ ...r, purchaseDate: day(r.purchaseDate), statusDate: day(r.statusDate), lastSightedOn: day(r.lastSightedOn), cost: r2(r.cost) }));
    return { rows: out, totals: { items: out.length, cost: r2(out.reduce((t, r) => t + (r.cost || 0), 0)) } };
  }
  async item(council: string, id: string) {
    const [i] = (await this.items(council, {})).rows.filter((x) => x.id === id);
    if (!i) throw new NotFoundException('That item is not on the register.');
    const events = await this.tenant.query<any>(council, `SELECT kind, detail, at, created_at AS "createdAt" FROM property.attractive_item_event WHERE item_id=$1 ORDER BY at DESC, created_at DESC`, [id]);
    return { ...i, events: events.map((e) => ({ ...e, at: day(e.at) })) };
  }
  async saveItem(council: string, user: string | null, dto: any) {
    if (!String(dto?.description || '').trim()) throw new BadRequestException('Describe the item.');
    if (dto.cost != null && dto.cost !== '' && !(Number(dto.cost) >= 0)) throw new BadRequestException('The cost is an amount, not below nothing.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.serialNumber) {
        const dup = (await c.query(`SELECT item_number FROM property.attractive_item WHERE lower(serial_number)=lower($1) AND status <> 'disposed' AND ($2::uuid IS NULL OR id <> $2::uuid)`, [dto.serialNumber, dto.id || null])).rows[0];
        if (dup) throw new BadRequestException(`Serial number ${dto.serialNumber} is already on the register as ${dup.item_number}.`);
      }
      const vals = [String(dto.description).trim(), dto.category || 'equipment', dto.makeModel || null, dto.serialNumber || null, dto.location || null, dto.costCentreId || null, dto.purchaseDate || null, r2(dto.cost), dto.supplier || null, dto.notes || null];
      if (dto.id) {
        const r = await c.query(`UPDATE property.attractive_item SET description=$2, category=$3, make_model=$4, serial_number=$5, location=$6, cost_centre_id=$7, purchase_date=$8::date, cost=$9, supplier=$10, notes=$11, updated_at=now() WHERE id=$1 RETURNING id`, [dto.id, ...vals]);
        if (!r.rowCount) throw new NotFoundException('That item is not on the register.');
        return { id: dto.id };
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('ATTRACTIVE_ITEM') AS n`)).rows[0].n;
      const r = await c.query(
        `INSERT INTO property.attractive_item (item_number, description, category, make_model, serial_number, location, cost_centre_id, purchase_date, cost, supplier, notes, custodian_employee_id, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [num, ...vals, dto.custodianId || null, dto.custodianId ? 'in_use' : 'in_store', user]);
      await c.query(`INSERT INTO property.attractive_item_event (item_id, kind, detail, by_user) VALUES ($1,'added',$2,$3)`, [r.rows[0].id, `Added to the register${dto.custodianId ? ' and issued' : ''}`, user]);
      return { id: r.rows[0].id, itemNumber: num };
    });
  }
  /** Issue, return, sight, move, lose, find or dispose of an item. */
  async itemEvent(council: string, user: string | null, id: string, dto: any) {
    const kind = String(dto?.kind || '');
    if (!['issued', 'returned', 'sighted', 'moved', 'lost', 'stolen', 'disposed', 'found'].includes(kind)) throw new BadRequestException('Issue, return, sight, move, report lost or stolen, find or dispose of the item.');
    const at = D.test(String(dto.at || '')) ? dto.at : new Date().toISOString().slice(0, 10);
    return this.tenant.withUser(council, user, async (c) => {
      const it = (await c.query(`SELECT * FROM property.attractive_item WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!it) throw new NotFoundException('That item is not on the register.');
      if (it.status === 'disposed') throw new BadRequestException(`${it.item_number} has been disposed of.`);
      if (kind === 'issued' && !dto.custodianId) throw new BadRequestException('Say who the item is issued to.');
      if ((kind === 'lost' || kind === 'stolen' || kind === 'disposed') && !String(dto.detail || '').trim()) throw new BadRequestException('Say what happened.');
      if (kind === 'found' && !['lost', 'stolen'].includes(it.status)) throw new BadRequestException(`${it.item_number} is not missing.`);
      const sets: string[] = ['updated_at=now()']; const params: any[] = [id];
      const set = (col: string, v: any) => { params.push(v); sets.push(`${col}=$${params.length}`); };
      if (ITEM_STATUS[kind]) { set('status', ITEM_STATUS[kind]); set('status_date', at); set('status_note', dto.detail || null); }
      if (kind === 'issued') set('custodian_employee_id', dto.custodianId);
      if (kind === 'returned' || kind === 'disposed') set('custodian_employee_id', null);
      if (dto.location) set('location', dto.location);
      if (kind === 'sighted' || kind === 'issued' || kind === 'returned' || kind === 'found') { set('last_sighted_on', at); set('last_sighted_by', dto.by || null); }
      await c.query(`UPDATE property.attractive_item SET ${sets.join(', ')} WHERE id=$1`, params);
      await c.query(`INSERT INTO property.attractive_item_event (item_id, kind, detail, at, by_user) VALUES ($1,$2,$3,$4::date,$5)`, [id, kind, dto.detail || dto.location || null, at, user]);
      return { id, kind };
    });
  }
}

import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * LOCAL GOVERNMENT ELECTIONS (M06 WP01.31; migration 0370)
 *
 * Elections and their wards, elector eligibility claims for the owners and
 * occupiers roll, the roll produced as at the day it closes (with a file for
 * the Electoral Commission), and candidate nominations.
 *
 * THE ROLL. As at the close of roll: accepted claims, not ceased, received on
 * or before the close; the property rateable then (an active rate
 * assessment); an owner's claim whose claimant is linked to a customer still
 * matched by a current owner role on the property; an occupier's lease not
 * ended by the close; and no more than two nominees of one body corporate on
 * one property (the first two received). Each entry left out is listed with
 * the reason, so the officer can see why.
 *
 * THE COMMISSION FILE. A CSV in a layout proposed for the Electoral
 * Commission to confirm. LGERP sends nothing anywhere; the file is handed
 * over by the returning officer.
 * ========================================================================== */
const BASES = ['owner', 'occupier', 'body_corporate_nominee'];
const BASIS_LABEL: Record<string, string> = { owner: 'Owner', occupier: 'Occupier', body_corporate_nominee: 'Body corporate nominee' };

@Injectable()
export class ElectionsService {
  constructor(private readonly tenant: TenantService) {}

  /* ---- Elections and wards ------------------------------------------------- */
  async elections(council: string) {
    return this.tenant.query(council,
      `SELECT e.id, e.name, e.election_day AS "electionDay", e.roll_close_date AS "rollCloseDate", e.nominations_open AS "nominationsOpen",
              e.nominations_close AS "nominationsClose", e.deposit_amount AS "depositAmount", e.status,
              COALESCE((SELECT json_agg(json_build_object('id', w.id, 'name', w.name, 'vacancies', w.vacancies) ORDER BY w.name) FROM property.election_ward w WHERE w.election_id=e.id), '[]') AS wards
         FROM property.election e ORDER BY e.election_day DESC`);
  }

  async saveElection(council: string, user: string | null, dto: any) {
    const name = String(dto.name || '').trim();
    if (!name || !dto.electionDay || !dto.rollCloseDate || !dto.nominationsOpen || !dto.nominationsClose) throw new BadRequestException('An election needs a name, its day, the day the roll closes and the nomination period.');
    if (!(dto.rollCloseDate < dto.electionDay)) throw new BadRequestException('The roll closes before election day.');
    if (!(new Date(dto.nominationsOpen) < new Date(dto.nominationsClose))) throw new BadRequestException('Nominations open before they close.');
    if (String(dto.nominationsClose).slice(0, 10) > dto.electionDay) throw new BadRequestException('Nominations close on or before election day.');
    const wards: any[] = Array.isArray(dto.wards) && dto.wards.length ? dto.wards : [{ name: 'Whole district', vacancies: 1 }];
    for (const w of wards) if (!String(w.name || '').trim() || !(Number(w.vacancies) >= 1)) throw new BadRequestException('Each ward needs a name and at least one vacancy.');
    return this.tenant.withUser(council, user, async (c) => {
      const vals = [name, dto.electionDay, dto.rollCloseDate, dto.nominationsOpen, dto.nominationsClose, Number(dto.depositAmount || 0)];
      let id = dto.id;
      if (id) {
        const r = await c.query(`UPDATE property.election SET name=$2, election_day=$3, roll_close_date=$4, nominations_open=$5, nominations_close=$6, deposit_amount=$7 WHERE id=$1 RETURNING id`, [id, ...vals]);
        if (!r.rowCount) throw new NotFoundException('There is no such election.');
      } else {
        id = (await c.query(`INSERT INTO property.election (name, election_day, roll_close_date, nominations_open, nominations_close, deposit_amount, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [...vals, user])).rows[0].id;
      }
      for (const w of wards) {
        await c.query(`INSERT INTO property.election_ward (election_id, name, vacancies) VALUES ($1,$2,$3) ON CONFLICT (election_id, name) DO UPDATE SET vacancies=EXCLUDED.vacancies`, [id, String(w.name).trim(), Number(w.vacancies)]);
      }
      return { id };
    });
  }

  /* ---- Eligibility claims --------------------------------------------------- */
  claims(council: string, status?: string) {
    return this.tenant.query(council,
      `SELECT ec.id, ec.claim_number AS "claimNumber", ec.property_id AS "propertyId", p.formatted_address AS address, ec.basis, ec.claimant_name AS "claimantName",
              ec.body_corporate_name AS "bodyCorporateName", ec.lease_ends AS "leaseEnds", ec.received_on AS "receivedOn", ec.status,
              ec.decision_reason AS "decisionReason", ec.ceased_on AS "ceasedOn", ec.ceased_reason AS "ceasedReason"
         FROM property.elector_claim ec JOIN property.property p ON p.id=ec.property_id
        ${status ? 'WHERE ec.status=$1' : ''} ORDER BY ec.received_on DESC, ec.claim_number DESC LIMIT 1000`, status ? [status] : []);
  }

  async receiveClaim(council: string, user: string | null, dto: any) {
    if (!BASES.includes(dto.basis)) throw new BadRequestException('Say whether the claim is as an owner, an occupier or a body corporate\'s nominee.');
    const name = String(dto.claimantName || '').trim();
    if (!name) throw new BadRequestException('Enter the claimant\'s name.');
    if (dto.basis === 'body_corporate_nominee' && !String(dto.bodyCorporateName || '').trim()) throw new BadRequestException('Name the body corporate the claimant is nominated by.');
    return this.tenant.withUser(council, user, async (c) => {
      let propertyId = dto.propertyId;
      if (!propertyId && dto.propertyNumber) propertyId = (await c.query(`SELECT id FROM property.property WHERE property_number=$1`, [String(dto.propertyNumber).trim()])).rows[0]?.id;
      if (!propertyId) throw new BadRequestException('Choose the property the claim is made on.');
      const no = (await c.query(`SELECT meta.next_sequence_value('ELECTOR_CLAIM') AS n`)).rows[0].n;
      const id = (await c.query(
        `INSERT INTO property.elector_claim (claim_number, property_id, customer_id, basis, claimant_name, residential_address, postal_address, body_corporate_name, lease_ends, received_on, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,COALESCE($10::date,current_date),$11) RETURNING id`,
        [no, propertyId, dto.customerId || null, dto.basis, name, dto.residentialAddress || null, dto.postalAddress || null, dto.bodyCorporateName || null, dto.leaseEnds || null, dto.receivedOn || null, user])).rows[0].id;
      return { id, claimNumber: no };
    });
  }

  async decideClaim(council: string, user: string | null, id: string, dto: any) {
    const decision = dto.decision;
    if (!['accepted', 'rejected', 'ceased'].includes(decision)) throw new BadRequestException('Accept, reject or cease the claim.');
    const why = String(dto.reason || '').trim();
    if (decision !== 'accepted' && !why) throw new BadRequestException('Give the reason.');
    return this.tenant.withUser(council, user, async (c) => {
      const cl = (await c.query(`SELECT * FROM property.elector_claim WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!cl) throw new NotFoundException('There is no such claim.');
      if (decision === 'ceased') {
        if (cl.status !== 'accepted') throw new BadRequestException('Only an accepted claim ceases.');
        await c.query(`UPDATE property.elector_claim SET status='ceased', ceased_on=COALESCE($2::date,current_date), ceased_reason=$3 WHERE id=$1`, [id, dto.ceasedOn || null, why]);
        return { id, status: 'ceased' };
      }
      if (cl.status !== 'received') throw new BadRequestException('This claim has already been decided.');
      if (decision === 'accepted') {
        const rateable = (await c.query(`SELECT 1 FROM property.rate_assessment WHERE property_id=$1 AND status='active'`, [cl.property_id])).rowCount;
        if (!rateable) throw new BadRequestException('The property is not rateable, so a claim on it cannot be accepted.');
      }
      await c.query(`UPDATE property.elector_claim SET status=$2, decision_reason=$3, decided_by=$4, decided_at=now() WHERE id=$1`, [id, decision, why || null, user]);
      return { id, status: decision };
    });
  }

  /* ---- The roll ------------------------------------------------------------- */
  async roll(council: string, electionId: string) {
    const [e] = await this.tenant.query<any>(council, `SELECT id, name, to_char(roll_close_date,'YYYY-MM-DD') AS close FROM property.election WHERE id=$1`, [electionId]);
    if (!e) throw new NotFoundException('There is no such election.');
    const rows = await this.tenant.query<any>(council,
      `SELECT ec.id, ec.claim_number, ec.basis, ec.claimant_name, ec.postal_address, ec.residential_address, ec.body_corporate_name, ec.lease_ends, ec.received_on, ec.customer_id,
              ec.property_id, p.formatted_address, p.property_number, ec.status, ec.ceased_on,
              EXISTS (SELECT 1 FROM property.rate_assessment ra WHERE ra.property_id=ec.property_id AND ra.status='active') AS rateable,
              (ec.customer_id IS NULL OR EXISTS (SELECT 1 FROM property.property_role r WHERE r.property_id=ec.property_id AND r.customer_id=ec.customer_id AND r.role='owner' AND r.is_current)) AS owner_ok
         FROM property.elector_claim ec JOIN property.property p ON p.id=ec.property_id
        WHERE ec.status IN ('accepted','ceased') AND ec.received_on <= $1::date
        ORDER BY ec.received_on, ec.claim_number`, [e.close]);
    const entries: any[] = []; const excluded: any[] = [];
    const bcCount = new Map<string, number>();
    for (const r of rows) {
      const why = r.status === 'ceased' && (!r.ceased_on || String(r.ceased_on instanceof Date ? r.ceased_on.toISOString() : r.ceased_on).slice(0, 10) <= e.close) ? 'The claim had ceased'
        : !r.rateable ? 'The property is not rateable'
        : r.basis === 'owner' && !r.owner_ok ? 'The claimant is no longer an owner of the property'
        : r.basis === 'occupier' && r.lease_ends && String(r.lease_ends instanceof Date ? r.lease_ends.toISOString() : r.lease_ends).slice(0, 10) < e.close ? 'The lease ended before the roll closed'
        : null;
      if (why) { excluded.push({ claimNumber: r.claim_number, claimantName: r.claimant_name, address: r.formatted_address, reason: why }); continue; }
      if (r.basis === 'body_corporate_nominee') {
        const k = `${r.property_id}|${String(r.body_corporate_name).trim().toLowerCase()}`;
        const n = (bcCount.get(k) || 0) + 1; bcCount.set(k, n);
        if (n > 2) { excluded.push({ claimNumber: r.claim_number, claimantName: r.claimant_name, address: r.formatted_address, reason: 'A body corporate may nominate no more than two electors for one property' }); continue; }
      }
      entries.push({ claimNumber: r.claim_number, claimantName: r.claimant_name, basis: BASIS_LABEL[r.basis], bodyCorporateName: r.body_corporate_name, propertyNumber: r.property_number, address: r.formatted_address, postalAddress: r.postal_address || r.residential_address || '' });
    }
    entries.sort((a, b) => String(a.claimantName).localeCompare(String(b.claimantName)));
    return { election: e.name, rollCloses: e.close, entries, excluded };
  }

  async rollCsv(council: string, electionId: string) {
    const r = await this.roll(council, electionId);
    const esc = (v: any) => { const s = v == null ? '' : String(v); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const head = ['Surname and given names', 'Basis of enrolment', 'Body corporate', 'Property number', 'Property address (eligibility)', 'Postal address', 'Claim number', 'Roll closes'];
    return [head.join(','), ...r.entries.map((x) => [x.claimantName, x.basis, x.bodyCorporateName || '', x.propertyNumber, x.address, x.postalAddress, x.claimNumber, r.rollCloses].map(esc).join(','))].join('\r\n') + '\r\n';
  }

  /* ---- Nominations ---------------------------------------------------------- */
  nominations(council: string, electionId: string) {
    return this.tenant.query(council,
      `SELECT n.id, n.ward_id AS "wardId", w.name AS ward, n.candidate_name AS "candidateName", n.received_at AS "receivedAt", n.deposit_paid AS "depositPaid",
              n.deposit_receipt AS "depositReceipt", n.eligibility_confirmed AS "eligibilityConfirmed", n.eligibility_note AS "eligibilityNote", n.status, n.decision_reason AS "decisionReason"
         FROM property.candidate_nomination n JOIN property.election_ward w ON w.id=n.ward_id WHERE n.election_id=$1 ORDER BY w.name, n.received_at`, [electionId]);
  }

  async receiveNomination(council: string, user: string | null, dto: any) {
    const name = String(dto.candidateName || '').trim();
    if (!dto.electionId || !dto.wardId || !name) throw new BadRequestException('Choose the election and ward, and enter the candidate\'s name.');
    return this.tenant.withUser(council, user, async (c) => {
      const e = (await c.query(`SELECT * FROM property.election WHERE id=$1`, [dto.electionId])).rows[0];
      if (!e) throw new NotFoundException('There is no such election.');
      if (!(await c.query(`SELECT 1 FROM property.election_ward WHERE id=$1 AND election_id=$2`, [dto.wardId, dto.electionId])).rowCount) throw new BadRequestException('That ward is not part of this election.');
      const at = dto.receivedAt ? new Date(dto.receivedAt) : new Date();
      if (isNaN(at.getTime())) throw new BadRequestException('The time the nomination was received is not a time.');
      if (at < new Date(e.nominations_open) || at > new Date(e.nominations_close)) throw new BadRequestException('The nomination was received outside the nomination period, so it cannot be taken.');
      const id = (await c.query(
        `INSERT INTO property.candidate_nomination (election_id, ward_id, candidate_name, received_at, deposit_paid, deposit_receipt, eligibility_confirmed, eligibility_note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [dto.electionId, dto.wardId, name, at.toISOString(), Number(dto.depositPaid || 0), dto.depositReceipt || null, !!dto.eligibilityConfirmed, dto.eligibilityNote || null, user])).rows[0].id;
      return { id };
    });
  }

  async decideNomination(council: string, user: string | null, id: string, dto: any) {
    const decision = dto.decision;
    if (!['accepted', 'rejected', 'withdrawn'].includes(decision)) throw new BadRequestException('Accept, reject or withdraw the nomination.');
    const why = String(dto.reason || '').trim();
    if (decision !== 'accepted' && !why) throw new BadRequestException('Give the reason.');
    return this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(`SELECT n.*, e.deposit_amount FROM property.candidate_nomination n JOIN property.election e ON e.id=n.election_id WHERE n.id=$1 FOR UPDATE OF n`, [id])).rows[0];
      if (!n) throw new NotFoundException('There is no such nomination.');
      if (decision === 'withdrawn' ? !['received', 'accepted'].includes(n.status) : n.status !== 'received') throw new BadRequestException('This nomination cannot be changed that way now.');
      if (decision === 'accepted') {
        if (Number(n.deposit_paid) + 0.001 < Number(n.deposit_amount)) throw new BadRequestException(`The deposit of $${Number(n.deposit_amount).toFixed(2)} has not been paid.`);
        if (!n.eligibility_confirmed) throw new BadRequestException('Confirm the candidate is eligible before accepting the nomination.');
      }
      await c.query(`UPDATE property.candidate_nomination SET status=$2, decision_reason=$3, decided_by=$4, decided_at=now() WHERE id=$1`, [id, decision, why || null, user]);
      return { id, status: decision };
    });
  }

  /** After nominations close: each ward's accepted candidates against its vacancies. */
  async nominationsSummary(council: string, electionId: string) {
    const [e] = await this.tenant.query<any>(council, `SELECT nominations_close FROM property.election WHERE id=$1`, [electionId]);
    if (!e) throw new NotFoundException('There is no such election.');
    const closed = new Date(e.nominations_close) <= new Date();
    const wards = await this.tenant.query<any>(council,
      `SELECT w.id, w.name, w.vacancies, COALESCE(json_agg(n.candidate_name ORDER BY n.candidate_name) FILTER (WHERE n.status='accepted'), '[]') AS candidates
         FROM property.election_ward w LEFT JOIN property.candidate_nomination n ON n.ward_id=w.id
        WHERE w.election_id=$1 GROUP BY w.id ORDER BY w.name`, [electionId]);
    return { closed, wards: wards.map((w) => {
      const n = (w.candidates || []).length;
      const outcome = !closed ? 'Nominations are open' : n === 0 ? 'No candidates: the vacancies remain' : n <= w.vacancies ? 'Elected unopposed' : 'Contested: a poll is needed';
      return { ward: w.name, vacancies: w.vacancies, candidates: w.candidates, outcome };
    }) };
  }
}

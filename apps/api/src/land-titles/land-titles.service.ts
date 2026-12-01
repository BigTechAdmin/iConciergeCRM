import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * THE LAND TITLES REGISTER (build 17a).
 *
 * Gloria, 16 November, of the Norfolk Island services: build them all out,
 * one build at a time, the biggest gaps first. This is the first: a register
 * of titles, who holds each one, what is registered against it, and dealings
 * lodged, examined and registered so that they change it.
 *
 * THE RULES THIS HOLDS TO
 *   - The register is changed only by registering a dealing (or by an officer
 *     opening a title, which is itself recorded). A proprietor is never edited
 *     away: a transfer ENDS the old holding and starts the new one.
 *   - Dealings on one title register in the order they were lodged. A later
 *     one waits while an earlier one is still lodged or requisitioned.
 *   - Over a current caveat, a dealing other than its withdrawal registers only
 *     once the registrar records that the caveator's consent is held or the
 *     caveat has lapsed.
 *   - Shares of a new holding add up to the whole title.
 *   - The fee for a kind of dealing, or a search, is the council's: nothing is
 *     lodged in a kind whose fee the council has not confirmed.
 *   - A resident sees only titles their own council records link them to (a
 *     property they hold a role on, or a title they are a proprietor of), and
 *     lodges dealings only on those. A search can be asked for on any title,
 *     but the certificate is shown in the app only when the title is theirs;
 *     otherwise the council sends it.
 * ===========================================================================*/

export const DEALING_KINDS = ['transfer', 'transmission', 'mortgage', 'discharge_of_mortgage', 'lease', 'surrender_of_lease',
  'caveat', 'withdrawal_of_caveat', 'easement', 'covenant', 'release_of_easement'] as const;
export type DealingKind = typeof DEALING_KINDS[number];
export const DEALING_LABEL: Record<string, string> = {
  transfer: 'Transfer', transmission: 'Transmission (on death or bankruptcy)', mortgage: 'Mortgage', discharge_of_mortgage: 'Discharge of mortgage',
  lease: 'Lease', surrender_of_lease: 'Surrender of lease', caveat: 'Caveat', withdrawal_of_caveat: 'Withdrawal of caveat',
  easement: 'Easement', covenant: 'Covenant', release_of_easement: 'Release of easement', search: 'Title search',
};
/** A dealing that creates an interest, and the interest it creates. */
const CREATES: Record<string, string> = { mortgage: 'mortgage', lease: 'lease', caveat: 'caveat', easement: 'easement', covenant: 'covenant' };
/** A dealing that ends an interest, and the kind it must end. */
const ENDS: Record<string, string> = { discharge_of_mortgage: 'mortgage', surrender_of_lease: 'lease', withdrawal_of_caveat: 'caveat', release_of_easement: 'easement' };
const CHANGES_OWNER = ['transfer', 'transmission'];

const trim = (v: any, max = 200): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

type NewProprietor = { name: string; customerId: string | null; shareNum: number; shareDen: number };

@Injectable()
export class LandTitlesService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService) {}

  // ---- titles -----------------------------------------------------------------
  async listTitles(council: string, q: { search?: string; status?: string } = {}) {
    const s = trim(q.search, 80);
    const rows = await this.tenant.query<any>(council,
      `SELECT t.id, t.title_ref AS "titleRef", t.land_description AS "landDescription", t.area_sqm AS "areaSqm", t.status,
              p.formatted_address AS address,
              (SELECT string_agg(pr.name, ', ' ORDER BY pr.name) FROM property.land_title_proprietor pr WHERE pr.title_id = t.id AND pr.ended_dealing_id IS NULL) AS proprietors,
              (SELECT count(*)::int FROM property.land_title_interest i WHERE i.title_id = t.id AND i.discharged_dealing_id IS NULL) AS interests,
              (SELECT count(*)::int FROM property.land_dealing d WHERE d.title_id = t.id AND d.status IN ('lodged','requisitioned')) AS pending
         FROM property.land_title t LEFT JOIN property.property p ON p.id = t.property_id
        WHERE ($1::text IS NULL OR t.status = $1::text)
          AND ($2::text IS NULL OR t.title_ref ILIKE '%' || $2::text || '%' OR t.land_description ILIKE '%' || $2::text || '%'
               OR p.formatted_address ILIKE '%' || $2::text || '%'
               OR EXISTS (SELECT 1 FROM property.land_title_proprietor pr WHERE pr.title_id = t.id AND pr.ended_dealing_id IS NULL AND pr.name ILIKE '%' || $2::text || '%'))
        ORDER BY t.title_ref LIMIT 500`, [q.status && ['current', 'cancelled'].includes(q.status) ? q.status : null, s]);
    return rows.map((r) => ({ ...r, areaSqm: r.areaSqm == null ? null : Number(r.areaSqm) }));
  }

  async getTitle(council: string, id: string) {
    const t = (await this.tenant.query<any>(council,
      `SELECT t.id, t.title_ref AS "titleRef", t.land_description AS "landDescription", t.area_sqm AS "areaSqm", t.status, t.notes,
              t.property_id AS "propertyId", p.formatted_address AS address, t.created_at AS "createdAt"
         FROM property.land_title t LEFT JOIN property.property p ON p.id = t.property_id WHERE t.id = $1`, [id]))[0];
    if (!t) throw new NotFoundException('That title is not on the register.');
    const proprietors = await this.tenant.query<any>(council,
      `SELECT pr.id, pr.name, pr.customer_id AS "customerId", pr.share_num AS "shareNum", pr.share_den AS "shareDen", pr.tenancy,
              pr.created_at AS "since", fd.dealing_number AS "fromDealing", ed.dealing_number AS "endedBy", (pr.ended_dealing_id IS NULL) AS current
         FROM property.land_title_proprietor pr
         LEFT JOIN property.land_dealing fd ON fd.id = pr.from_dealing_id
         LEFT JOIN property.land_dealing ed ON ed.id = pr.ended_dealing_id
        WHERE pr.title_id = $1 ORDER BY (pr.ended_dealing_id IS NULL) DESC, pr.created_at DESC, pr.name`, [id]);
    const interests = await this.tenant.query<any>(council,
      `SELECT i.id, i.kind, i.party_name AS "partyName", i.details, i.term_to AS "termTo", rd.dealing_number AS "registeredBy",
              dd.dealing_number AS "dischargedBy", (i.discharged_dealing_id IS NULL) AS current
         FROM property.land_title_interest i
         LEFT JOIN property.land_dealing rd ON rd.id = i.registered_dealing_id
         LEFT JOIN property.land_dealing dd ON dd.id = i.discharged_dealing_id
        WHERE i.title_id = $1 ORDER BY (i.discharged_dealing_id IS NULL) DESC, i.created_at`, [id]);
    const dealings = await this.tenant.query<any>(council,
      `SELECT d.id, d.dealing_number AS "dealingNumber", d.kind, d.status, d.lodger_name AS "lodgerName", d.lodged_at AS "lodgedAt", d.registered_at AS "registeredAt"
         FROM property.land_dealing d WHERE d.title_id = $1 ORDER BY d.lodged_at DESC`, [id]);
    return { ...t, areaSqm: t.areaSqm == null ? null : Number(t.areaSqm), proprietors: proprietors.map(LandTitlesService.shapeShare),
      interests: interests.map((i) => ({ ...i, label: DEALING_LABEL[i.kind] || i.kind })), dealings: dealings.map((d) => ({ ...d, label: DEALING_LABEL[d.kind] })) };
  }
  private static shapeShare(p: any) { return { ...p, share: p.shareDen === 1 ? 'Whole' : `${p.shareNum}/${p.shareDen}` }; }

  /** Open a title on the register, with its first proprietors. This is how the
   *  register is loaded; after that, only a dealing changes who holds it. */
  async createTitle(council: string, user: string | null, dto: any) {
    const titleRef = trim(dto?.titleRef, 60);
    if (!titleRef) throw new BadRequestException('Give the title its reference, for example the portion or lot and plan.');
    const land = trim(dto?.landDescription, 500);
    if (!land) throw new BadRequestException('Describe the land the title is for.');
    const area = dto?.areaSqm === '' || dto?.areaSqm == null ? null : Number(dto.areaSqm);
    if (area != null && (!Number.isFinite(area) || area <= 0)) throw new BadRequestException('The area is a number of square metres more than 0, or blank.');
    const props = LandTitlesService.cleanProprietors(dto?.proprietors);
    const tenancy = LandTitlesService.tenancyFor(props, dto?.tenancy);
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.land_title (title_ref, property_id, land_description, area_sqm, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [titleRef, dto?.propertyId || null, land, area, trim(dto?.notes, 1000), user]).catch((e: any) => {
        if (String(e?.code) === '23505') throw new BadRequestException(`There is already a title ${titleRef} on the register.`);
        throw e;
      });
      for (const p of props) {
        await c.query(`INSERT INTO property.land_title_proprietor (title_id, customer_id, name, share_num, share_den, tenancy) VALUES ($1,$2,$3,$4,$5,$6)`,
          [r.rows[0].id, p.customerId, p.name, p.shareNum, p.shareDen, tenancy]);
      }
      return { id: r.rows[0].id };
    });
  }

  /** The holding a transfer, transmission or a new title creates: named,
   *  shares adding up to the whole. One proprietor holds the whole title. */
  private static cleanProprietors(raw: any): NewProprietor[] {
    const arr = Array.isArray(raw) ? raw : [];
    const out: NewProprietor[] = [];
    for (const p of arr.slice(0, 20)) {
      const name = trim(p?.name, 160);
      if (!name) continue;
      const num = p?.shareNum == null || p?.shareNum === '' ? 1 : Math.round(Number(p.shareNum));
      const den = p?.shareDen == null || p?.shareDen === '' ? 1 : Math.round(Number(p.shareDen));
      if (!Number.isFinite(num) || !Number.isFinite(den) || num < 1 || den < 1 || num > den) throw new BadRequestException(`The share for ${name} is a fraction such as 1/2.`);
      out.push({ name, customerId: p?.customerId || null, shareNum: num, shareDen: den });
    }
    if (!out.length) throw new BadRequestException('Name who will hold the title.');
    if (out.length === 1) { out[0].shareNum = 1; out[0].shareDen = 1; return out; }
    // Shares add up to one whole: sum of a/b exactly, by a common denominator.
    let n = 0, d = 1;
    for (const p of out) { n = n * p.shareDen + p.shareNum * d; d = d * p.shareDen; const g = gcd(n, d); n /= g; d /= g; }
    const allWhole = out.every((p) => p.shareNum === 1 && p.shareDen === 1);
    if (!allWhole && n !== d) throw new BadRequestException(`The shares add up to ${n}/${d}, not the whole title.`);
    return out;
  }
  /** Joint tenants each hold the whole (shares all 1/1); tenants in common hold shares. */
  private static tenancyFor(props: NewProprietor[], asked: any): 'sole' | 'joint' | 'common' {
    if (props.length === 1) return 'sole';
    const allWhole = props.every((p) => p.shareNum === 1 && p.shareDen === 1);
    if (asked === 'common' && allWhole) throw new BadRequestException('Tenants in common each hold a share: give each one a share, such as 1/2.');
    if (asked === 'joint' && !allWhole) throw new BadRequestException('Joint tenants hold the whole title together, not shares. Choose tenants in common for shares.');
    return allWhole ? 'joint' : 'common';
  }

  async setTitleStatus(council: string, user: string | null, id: string, dto: any) {
    const status = dto?.status === 'cancelled' ? 'cancelled' : dto?.status === 'current' ? 'current' : null;
    if (!status) throw new BadRequestException('A title is current or cancelled.');
    const note = trim(dto?.note, 500);
    if (status === 'cancelled' && !note) throw new BadRequestException('Say why the title is cancelled (for example, the new titles it was subdivided into).');
    const pending = (await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.land_dealing WHERE title_id=$1 AND status IN ('lodged','requisitioned')`, [id]))[0];
    if (status === 'cancelled' && pending?.n) throw new BadRequestException('A title with dealings still waiting to be registered cannot be cancelled. Register, reject or withdraw them first.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.land_title SET status=$2, notes = CASE WHEN $3::text IS NULL THEN notes ELSE concat_ws(E'\n', notes, $3::text) END, updated_at=now() WHERE id=$1`, [id, status, note]));
    return this.getTitle(council, id);
  }

  // ---- fees -------------------------------------------------------------------
  async fees(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT kind, label, amount, taxable, confirmed_at AS "confirmedAt" FROM property.land_title_fee ORDER BY label`);
    return rows.map((r) => ({ ...r, amount: r.amount == null ? null : Number(r.amount), confirmed: !!r.confirmedAt }));
  }
  /** Changing an amount clears its confirmation, as everywhere else. */
  async saveFee(council: string, user: string | null, kind: string, dto: any) {
    const amount = dto?.amount === '' || dto?.amount == null ? null : Number(dto.amount);
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) throw new BadRequestException('The fee is an amount of $0 or more.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.land_title_fee SET amount=$2, taxable=$3,
              confirmed_at = CASE WHEN amount IS DISTINCT FROM $2::numeric OR taxable IS DISTINCT FROM $3 THEN NULL ELSE confirmed_at END,
              confirmed_by = CASE WHEN amount IS DISTINCT FROM $2::numeric OR taxable IS DISTINCT FROM $3 THEN NULL ELSE confirmed_by END, updated_at=now()
        WHERE kind=$1 RETURNING kind`, [kind, amount, dto?.taxable === true]));
    if (!r.rowCount) throw new NotFoundException('That is not a kind of dealing.');
    return this.fees(council);
  }
  async confirmFee(council: string, user: string | null, kind: string) {
    const f = (await this.tenant.query<any>(council, `SELECT amount FROM property.land_title_fee WHERE kind=$1`, [kind]))[0];
    if (!f) throw new NotFoundException('That is not a kind of dealing.');
    if (f.amount == null) throw new BadRequestException('Set the fee (it can be $0) before confirming it.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.land_title_fee SET confirmed_at=now(), confirmed_by=$2, updated_at=now() WHERE kind=$1`, [kind, user]));
    return this.fees(council);
  }
  private async confirmedFee(council: string, kind: string) {
    const f = (await this.tenant.query<any>(council, `SELECT label, amount, taxable, confirmed_at FROM property.land_title_fee WHERE kind=$1`, [kind]))[0];
    if (!f || !f.confirmed_at) throw new BadRequestException(`The council has not confirmed the fee for a ${String(DEALING_LABEL[kind] || kind).toLowerCase()} yet, so it cannot be lodged.`);
    return { label: f.label as string, amount: Number(f.amount || 0), taxable: !!f.taxable };
  }
  private async raiseInvoice(council: string, user: string | null, customerId: string | null, fee: { label: string; amount: number; taxable: boolean }, ref: string) {
    if (!customerId || fee.amount <= 0.005) return null;
    let debtor = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [customerId]))[0]?.id;
    if (!debtor) {
      const cust = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]))[0];
      debtor = (await this.ar.saveDebtor(council, user, { name: cust?.full_name || 'Customer', email: cust?.email || null, phone: cust?.phone || null, customerId })).id;
    }
    const net = fee.taxable ? r2(fee.amount / 1.1) : fee.amount;
    const inv = await this.ar.createInvoice(council, user, { debtorId: debtor, description: `${fee.label} ${ref}`,
      lines: [{ description: `${fee.label} (${ref})`, quantity: 1, unitPrice: net, taxable: fee.taxable }] });
    return inv.id as string;
  }

  // ---- dealings ---------------------------------------------------------------
  private static dealingCols = `d.id, d.dealing_number AS "dealingNumber", d.kind, d.status, d.title_id AS "titleId", t.title_ref AS "titleRef",
    t.land_description AS "landDescription", d.target_interest_id AS "targetInterestId", ti.kind AS "targetKind", ti.party_name AS "targetParty",
    d.lodger_name AS "lodgerName", d.lodged_by_customer_id AS "lodgedByCustomerId", d.lodged_in_app AS "lodgedInApp", d.parties,
    d.consideration, d.requisition_note AS "requisitionNote", d.decision_note AS "decisionNote", d.caveat_consent AS "caveatConsent",
    d.lodged_at AS "lodgedAt", d.registered_at AS "registeredAt", d.fee_invoice_id AS "feeInvoiceId", inv.invoice_number AS "invoiceNumber",
    inv.balance AS "invoiceBalance"`;
  private static dealingFrom = `FROM property.land_dealing d JOIN property.land_title t ON t.id = d.title_id
    LEFT JOIN property.land_title_interest ti ON ti.id = d.target_interest_id
    LEFT JOIN property.ar_invoice inv ON inv.id = d.fee_invoice_id`;
  private static shapeDealing(d: any) {
    return { ...d, label: DEALING_LABEL[d.kind] || d.kind, consideration: d.consideration == null ? null : Number(d.consideration),
      invoiceBalance: d.invoiceBalance == null ? null : Number(d.invoiceBalance) };
  }

  async listDealings(council: string, q: { status?: string; titleId?: string } = {}) {
    const st = q.status === 'pending' ? null : q.status && ['lodged', 'requisitioned', 'registered', 'rejected', 'withdrawn'].includes(q.status) ? q.status : null;
    const rows = await this.tenant.query<any>(council,
      `SELECT ${LandTitlesService.dealingCols} ${LandTitlesService.dealingFrom}
        WHERE ($1::text IS NULL OR d.status = $1::text) AND ($2::boolean IS NOT TRUE OR d.status IN ('lodged','requisitioned'))
          AND ($3::uuid IS NULL OR d.title_id = $3::uuid)
        ORDER BY (d.status IN ('lodged','requisitioned')) DESC, d.lodged_at LIMIT 500`, [st, q.status === 'pending', q.titleId || null]);
    return rows.map(LandTitlesService.shapeDealing);
  }

  async getDealing(council: string, id: string) {
    const d = (await this.tenant.query<any>(council, `SELECT ${LandTitlesService.dealingCols} ${LandTitlesService.dealingFrom} WHERE d.id = $1`, [id]))[0];
    if (!d) throw new NotFoundException('That dealing is not on the register.');
    const earlier = await this.tenant.query<any>(council,
      `SELECT dealing_number AS "dealingNumber", kind FROM property.land_dealing WHERE title_id=$1 AND status IN ('lodged','requisitioned') AND lodged_at < $2 ORDER BY lodged_at`,
      [d.titleId, d.lodgedAt]);
    const caveats = await this.tenant.query<any>(council,
      `SELECT id, party_name AS "partyName" FROM property.land_title_interest WHERE title_id=$1 AND kind='caveat' AND discharged_dealing_id IS NULL`, [d.titleId]);
    return { ...LandTitlesService.shapeDealing(d), waitingBehind: earlier.map((e) => ({ ...e, label: DEALING_LABEL[e.kind] })), currentCaveats: caveats };
  }

  /** Lodge a dealing on a title. Checked now for what can be checked now (the
   *  title is current, the kind's fee is confirmed, the interest it ends is on
   *  the title, the new holding adds up); registered later, in order. */
  async lodge(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const kind = (DEALING_KINDS as readonly string[]).includes(dto?.kind) ? (dto.kind as DealingKind) : null;
    if (!kind) throw new BadRequestException('Choose the kind of dealing.');
    const title = (await this.tenant.query<any>(council, `SELECT id, title_ref, status FROM property.land_title WHERE id=$1`, [dto?.titleId || null]).catch(() => []))[0];
    if (!title) throw new NotFoundException('That title is not on the register.');
    if (title.status !== 'current') throw new BadRequestException(`Title ${title.title_ref} is cancelled, so nothing can be lodged on it.`);
    if (opts.residentCustomerId && !(await this.residentHolds(council, opts.residentCustomerId, title.id))) throw new ForbiddenException('That title is not one the council’s records link to you.');
    const parties: any = {};
    if (CHANGES_OWNER.includes(kind)) {
      parties.proprietors = LandTitlesService.cleanProprietors(dto?.proprietors);
      parties.tenancy = LandTitlesService.tenancyFor(parties.proprietors, dto?.tenancy);
    }
    if (CREATES[kind]) {
      parties.partyName = trim(dto?.partyName, 160);
      if (!parties.partyName) throw new BadRequestException(kind === 'mortgage' ? 'Name the mortgagee (the lender).' : kind === 'lease' ? 'Name the lessee.' : kind === 'caveat' ? 'Name the caveator.' : 'Name who has the benefit of it.');
      parties.details = trim(dto?.details, 1000);
      parties.termTo = kind === 'lease' ? (typeof dto?.termTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dto.termTo) ? dto.termTo : null) : null;
      if (kind === 'lease' && !parties.termTo) throw new BadRequestException('Give the date the lease ends.');
    }
    let targetId: string | null = null;
    if (ENDS[kind]) {
      const target = (await this.tenant.query<any>(council,
        `SELECT id, kind FROM property.land_title_interest WHERE id=$1 AND title_id=$2 AND discharged_dealing_id IS NULL`, [dto?.targetInterestId || null, title.id]).catch(() => []))[0];
      if (!target || target.kind !== ENDS[kind]) throw new BadRequestException(`Choose the ${ENDS[kind]} on this title that this ${String(DEALING_LABEL[kind]).toLowerCase()} ends.`);
      targetId = target.id;
    }
    const consideration = dto?.consideration === '' || dto?.consideration == null ? null : Number(dto.consideration);
    if (consideration != null && (!Number.isFinite(consideration) || consideration < 0)) throw new BadRequestException('The consideration is an amount of $0 or more, or blank.');
    const fee = await this.confirmedFee(council, kind);
    const lodgerCustomer = opts.residentCustomerId || dto?.lodgedByCustomerId || null;
    let lodgerName = trim(dto?.lodgerName, 160);
    if (lodgerCustomer && !lodgerName) lodgerName = (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [lodgerCustomer]))[0]?.full_name || null;
    if (!lodgerName) throw new BadRequestException('Name who is lodging it (the solicitor, conveyancer or party).');
    const created = await this.tenant.withUser(council, user, async (c) => {
      const number = (await c.query(`SELECT meta.next_sequence_value('LT_DEALING') AS v`)).rows[0].v;
      const r = await c.query(
        `INSERT INTO property.land_dealing (dealing_number, kind, title_id, target_interest_id, lodged_by_customer_id, lodger_name, lodged_in_app, parties, consideration, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10) RETURNING id, dealing_number AS "dealingNumber"`,
        [number, kind, title.id, targetId, lodgerCustomer, lodgerName, !!opts.residentCustomerId, JSON.stringify(parties), consideration, user]);
      return r.rows[0];
    });
    const invoiceId = await this.raiseInvoice(council, user, lodgerCustomer, fee, created.dealingNumber);
    if (invoiceId) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.land_dealing SET fee_invoice_id=$2, updated_at=now() WHERE id=$1`, [created.id, invoiceId]));
    return this.getDealing(council, created.id);
  }

  /** Requisition: the dealing stays in its place in the queue, with what the
   *  lodger must put right. Answering returns it to lodged. */
  async requisition(council: string, user: string | null, id: string, dto: any) {
    const d = await this.getDealing(council, id);
    if (d.status !== 'lodged') throw new BadRequestException('Only a lodged dealing can be requisitioned.');
    const note = trim(dto?.note, 1000);
    if (!note) throw new BadRequestException('Say what the lodger must put right.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.land_dealing SET status='requisitioned', requisition_note=$2, updated_at=now() WHERE id=$1`, [id, note]));
    return this.getDealing(council, id);
  }
  async requisitionAnswered(council: string, user: string | null, id: string) {
    const d = await this.getDealing(council, id);
    if (d.status !== 'requisitioned') throw new BadRequestException('Only a requisitioned dealing can be marked answered.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.land_dealing SET status='lodged', updated_at=now() WHERE id=$1`, [id]));
    return this.getDealing(council, id);
  }
  async reject(council: string, user: string | null, id: string, dto: any) {
    const d = await this.getDealing(council, id);
    if (!['lodged', 'requisitioned'].includes(d.status)) throw new BadRequestException('This dealing has already been decided.');
    const note = trim(dto?.note, 1000);
    if (!note) throw new BadRequestException('Say why it is rejected. The lodger is told.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.land_dealing SET status='rejected', decision_note=$2, decided_by=$3, updated_at=now() WHERE id=$1`, [id, note, user]));
    return this.getDealing(council, id);
  }
  async withdraw(council: string, user: string | null, id: string, opts: { residentCustomerId?: string } = {}) {
    const d = await this.getDealing(council, id);
    if (opts.residentCustomerId && d.lodgedByCustomerId !== opts.residentCustomerId) throw new NotFoundException('That dealing is not one you lodged.');
    if (!['lodged', 'requisitioned'].includes(d.status)) throw new BadRequestException('Only a dealing not yet decided can be withdrawn.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.land_dealing SET status='withdrawn', updated_at=now() WHERE id=$1`, [id]));
    return this.getDealing(council, id);
  }

  /** Register: the only thing that changes the register after a title is
   *  opened. In lodgement order, over a caveat only with consent recorded, in
   *  one transaction with the title row locked. */
  async register(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const d = (await c.query(`SELECT * FROM property.land_dealing WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!d) throw new NotFoundException('That dealing is not on the register.');
      if (d.status !== 'lodged') throw new BadRequestException(d.status === 'requisitioned' ? 'The requisition has not been answered yet.' : 'This dealing has already been decided.');
      const title = (await c.query(`SELECT id, title_ref, status FROM property.land_title WHERE id=$1 FOR UPDATE`, [d.title_id])).rows[0];
      if (title.status !== 'current') throw new BadRequestException(`Title ${title.title_ref} has been cancelled.`);
      const earlier = (await c.query(`SELECT dealing_number FROM property.land_dealing WHERE title_id=$1 AND status IN ('lodged','requisitioned') AND lodged_at < $2 ORDER BY lodged_at LIMIT 1`, [d.title_id, d.lodged_at])).rows[0];
      if (earlier) throw new BadRequestException(`Dealing ${earlier.dealing_number} was lodged on this title first and must be registered, rejected or withdrawn before this one.`);
      if (d.kind !== 'withdrawal_of_caveat') {
        const cav = (await c.query(`SELECT party_name FROM property.land_title_interest WHERE title_id=$1 AND kind='caveat' AND discharged_dealing_id IS NULL LIMIT 1`, [d.title_id])).rows[0];
        if (cav && d.kind !== 'caveat' && dto?.caveatConsent !== true) {
          throw new BadRequestException(`A caveat by ${cav.party_name} is on this title. Record that the caveator’s consent is held, or that the caveat has lapsed, to register over it.`);
        }
      }
      const p = d.parties || {};
      if (CHANGES_OWNER.includes(d.kind)) {
        await c.query(`UPDATE property.land_title_proprietor SET ended_dealing_id=$2, updated_at=now() WHERE title_id=$1 AND ended_dealing_id IS NULL`, [d.title_id, d.id]);
        for (const pr of p.proprietors || []) {
          await c.query(`INSERT INTO property.land_title_proprietor (title_id, customer_id, name, share_num, share_den, tenancy, from_dealing_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [d.title_id, pr.customerId || null, pr.name, pr.shareNum, pr.shareDen, p.tenancy || 'sole', d.id]);
        }
      } else if (CREATES[d.kind]) {
        await c.query(`INSERT INTO property.land_title_interest (title_id, kind, party_name, details, term_to, registered_dealing_id) VALUES ($1,$2,$3,$4,$5,$6)`,
          [d.title_id, CREATES[d.kind], p.partyName, p.details || null, p.termTo || null, d.id]);
      } else if (ENDS[d.kind]) {
        const t = await c.query(`UPDATE property.land_title_interest SET discharged_dealing_id=$2, updated_at=now() WHERE id=$1 AND discharged_dealing_id IS NULL`, [d.target_interest_id, d.id]);
        if (!t.rowCount) throw new BadRequestException('The interest this dealing ends has already been discharged.');
      }
      await c.query(`UPDATE property.land_dealing SET status='registered', registered_at=now(), decided_by=$2, caveat_consent=$3, decision_note=$4, updated_at=now() WHERE id=$1`,
        [d.id, user, dto?.caveatConsent === true, trim(dto?.note, 1000)]);
      return { id: d.id };
    }).then(() => this.getDealing(council, id));
  }

  // ---- searches ---------------------------------------------------------------
  private async certificate(council: string, titleId: string) {
    const t = await this.getTitle(council, titleId);
    return {
      titleRef: t.titleRef, landDescription: t.landDescription, areaSqm: t.areaSqm, address: t.address, status: t.status, asAt: new Date().toISOString(),
      proprietors: t.proprietors.filter((p: any) => p.current).map((p: any) => ({ name: p.name, share: p.share, tenancy: p.tenancy })),
      interests: t.interests.filter((i: any) => i.current).map((i: any) => ({ kind: i.kind, partyName: i.partyName, details: i.details, termTo: i.termTo, registeredBy: i.registeredBy })),
      pendingDealings: t.dealings.filter((d: any) => ['lodged', 'requisitioned'].includes(d.status)).map((d: any) => ({ dealingNumber: d.dealingNumber, label: d.label, lodgedAt: d.lodgedAt })),
    };
  }

  async requestSearch(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const asked = trim(dto?.titleRef, 60);
    if (!asked) throw new BadRequestException('Give the title reference to search.');
    const fee = await this.confirmedFee(council, 'search');
    const title = (await this.tenant.query<any>(council, `SELECT id FROM property.land_title WHERE lower(title_ref) = lower($1)`, [asked]))[0];
    const customerId = opts.residentCustomerId || dto?.customerId || null;
    let name = trim(dto?.requesterName, 160);
    if (customerId && !name) name = (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [customerId]))[0]?.full_name || null;
    if (!name) throw new BadRequestException('Name who the search is for.');
    const created = await this.tenant.withUser(council, user, async (c) => {
      const number = (await c.query(`SELECT meta.next_sequence_value('LT_SEARCH') AS v`)).rows[0].v;
      return (await c.query(
        `INSERT INTO property.land_title_search (search_number, title_id, title_ref_asked, requested_by_customer_id, requester_name, purpose, requested_in_app)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, search_number AS "searchNumber"`,
        [number, title?.id || null, asked, customerId, name, trim(dto?.purpose, 300), !!opts.residentCustomerId])).rows[0];
    });
    const invoiceId = await this.raiseInvoice(council, user, customerId, fee, created.searchNumber);
    if (invoiceId) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.land_title_search SET fee_invoice_id=$2, updated_at=now() WHERE id=$1`, [created.id, invoiceId]));
    // An officer's own search is issued at once; a request from the app waits for an officer.
    if (!opts.residentCustomerId && title && dto?.issueNow === true) return this.issueSearch(council, user, created.id);
    return this.getSearch(council, created.id);
  }

  async listSearches(council: string, status?: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT s.id, s.search_number AS "searchNumber", s.title_ref_asked AS "titleRefAsked", s.title_id AS "titleId", s.requester_name AS "requesterName",
              s.purpose, s.requested_in_app AS "requestedInApp", s.status, s.created_at AS "createdAt", s.issued_at AS "issuedAt"
         FROM property.land_title_search s WHERE ($1::text IS NULL OR s.status = $1::text) ORDER BY (s.status='requested') DESC, s.created_at DESC LIMIT 300`,
      [status && ['requested', 'issued', 'refused'].includes(status) ? status : null]);
    return rows;
  }
  async getSearch(council: string, id: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT s.id, s.search_number AS "searchNumber", s.title_ref_asked AS "titleRefAsked", s.title_id AS "titleId", s.requested_by_customer_id AS "customerId",
              s.requester_name AS "requesterName", s.purpose, s.requested_in_app AS "requestedInApp", s.status, s.decision_note AS "decisionNote",
              s.certificate, s.created_at AS "createdAt", s.issued_at AS "issuedAt", inv.invoice_number AS "invoiceNumber"
         FROM property.land_title_search s LEFT JOIN property.ar_invoice inv ON inv.id = s.fee_invoice_id WHERE s.id=$1`, [id]))[0];
    if (!s) throw new NotFoundException('That search is not on the register.');
    return s;
  }
  async issueSearch(council: string, user: string | null, id: string) {
    const s = await this.getSearch(council, id);
    if (s.status !== 'requested') throw new BadRequestException('This search has already been issued or refused.');
    if (!s.titleId) throw new BadRequestException(`There is no title ${s.titleRefAsked} on the register. Refuse the search, saying so.`);
    const cert = await this.certificate(council, s.titleId);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.land_title_search SET status='issued', certificate=$2::jsonb, issued_at=now(), issued_by=$3, updated_at=now() WHERE id=$1`, [id, JSON.stringify(cert), user]));
    return this.getSearch(council, id);
  }
  async refuseSearch(council: string, user: string | null, id: string, dto: any) {
    const s = await this.getSearch(council, id);
    if (s.status !== 'requested') throw new BadRequestException('This search has already been issued or refused.');
    const note = trim(dto?.note, 500);
    if (!note) throw new BadRequestException('Say why the search is refused. The requester is told.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.land_title_search SET status='refused', decision_note=$2, issued_by=$3, updated_at=now() WHERE id=$1`, [id, note, user]));
    return this.getSearch(council, id);
  }

  async dashboard(council: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.land_title WHERE status='current') AS titles,
              (SELECT count(*)::int FROM property.land_dealing WHERE status='lodged') AS lodged,
              (SELECT count(*)::int FROM property.land_dealing WHERE status='requisitioned') AS requisitioned,
              (SELECT count(*)::int FROM property.land_dealing WHERE status='registered' AND registered_at > now() - interval '30 days') AS "registered30",
              (SELECT count(*)::int FROM property.land_title_search WHERE status='requested') AS searches,
              (SELECT count(*)::int FROM property.land_title_fee WHERE confirmed_at IS NULL) AS "unconfirmedFees"`))[0];
    return r;
  }

  // ---- the resident's side ----------------------------------------------------
  /** A title is the resident's when the council's own records link them to it:
   *  a current role on its property, or a current holding on the title. */
  private async residentHolds(council: string, customerId: string, titleId: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT 1 FROM property.land_title t
        WHERE t.id = $2 AND (EXISTS (SELECT 1 FROM property.land_title_proprietor pr WHERE pr.title_id = t.id AND pr.ended_dealing_id IS NULL AND pr.customer_id = $1)
              OR EXISTS (SELECT 1 FROM property.property_role r WHERE r.property_id = t.property_id AND r.customer_id = $1 AND r.is_current))`, [customerId, titleId]))[0];
    return !!r;
  }
  async residentTitles(council: string, customerId: string) {
    const ids = await this.tenant.query<any>(council,
      `SELECT t.id FROM property.land_title t
        WHERE t.status = 'current' AND (EXISTS (SELECT 1 FROM property.land_title_proprietor pr WHERE pr.title_id = t.id AND pr.ended_dealing_id IS NULL AND pr.customer_id = $1)
              OR EXISTS (SELECT 1 FROM property.property_role r WHERE r.property_id = t.property_id AND r.customer_id = $1 AND r.is_current))
        ORDER BY t.title_ref LIMIT 20`, [customerId]);
    const out: any[] = [];
    for (const { id } of ids) {
      const c = await this.certificate(council, id);
      // The resident's own title: the interest ids let them choose which one a discharge ends.
      const ints = await this.tenant.query<any>(council, `SELECT id, kind, party_name AS "partyName" FROM property.land_title_interest WHERE title_id=$1 AND discharged_dealing_id IS NULL ORDER BY created_at`, [id]);
      out.push({ id, ...c, interests: c.interests.map((i: any, n: number) => ({ ...i, id: ints[n]?.id })) });
    }
    return out;
  }
  async residentDealings(council: string, customerId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT d.id, d.dealing_number AS "dealingNumber", d.kind, d.status, t.title_ref AS "titleRef", d.requisition_note AS "requisitionNote",
              d.decision_note AS "decisionNote", d.lodged_at AS "lodgedAt", d.registered_at AS "registeredAt", inv.invoice_number AS "invoiceNumber", inv.balance AS "invoiceBalance"
         FROM property.land_dealing d JOIN property.land_title t ON t.id = d.title_id LEFT JOIN property.ar_invoice inv ON inv.id = d.fee_invoice_id
        WHERE d.lodged_by_customer_id = $1 ORDER BY d.lodged_at DESC LIMIT 100`, [customerId]);
    return rows.map((d) => ({ ...d, label: DEALING_LABEL[d.kind], invoiceBalance: d.invoiceBalance == null ? null : Number(d.invoiceBalance) }));
  }
  /** The resident's searches. The certificate is shown only for a title the
   *  council's records link them to; for any other title the council sends it. */
  async residentSearches(council: string, customerId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT s.id, s.search_number AS "searchNumber", s.title_ref_asked AS "titleRefAsked", s.title_id AS "titleId", s.status,
              s.decision_note AS "decisionNote", s.certificate, s.created_at AS "createdAt", s.issued_at AS "issuedAt"
         FROM property.land_title_search s WHERE s.requested_by_customer_id = $1 ORDER BY s.created_at DESC LIMIT 100`, [customerId]);
    const out: any[] = [];
    for (const s of rows) {
      const own = s.titleId ? await this.residentHolds(council, customerId, s.titleId) : false;
      const { certificate, titleId, ...rest } = s;
      out.push({ ...rest, certificate: s.status === 'issued' && own ? certificate : null, sentByCouncil: s.status === 'issued' && !own });
    }
    return out;
  }
  async residentFees(council: string) {
    return (await this.fees(council)).filter((f) => f.confirmed).map((f) => ({ kind: f.kind, label: f.label, amount: f.amount }));
  }
}

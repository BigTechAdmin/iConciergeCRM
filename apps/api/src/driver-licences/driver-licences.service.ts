import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * DRIVER LICENCES AND PHOTO IDENTITY CARDS (build 18b).
 *
 * The third Norfolk Island service built out in full: tests, licences and
 * their classes, demerit points, suspensions, photo identity cards, and the
 * card printed for each (every reprint a new version).
 *
 * THE RULES THIS HOLDS TO
 *   - A class is granted only on a passed knowledge test and a passed driving
 *     test for that class, each no older than the days the council sets.
 *   - Issuing or renewing needs a passed eyesight check no older than the days
 *     the council sets. A failed test never counts.
 *   - A renewal runs from the current expiry (renewing early loses nothing),
 *     or from today if the licence has lapsed. A cancelled or disqualified
 *     licence is not renewed.
 *   - Demerit points count for the years the council sets. Reaching its
 *     threshold brings the licence up for suspension; an officer suspends it.
 *     The product does not suspend anyone by itself.
 *   - A photo card records the proof of identity sighted, and that the photo
 *     was taken. Whether it is only for people without a driver licence is the
 *     council's rule.
 *   - Every fee and rule is the council's to set and confirm.
 *   - A resident sees only their own licence and card, and renews in the app
 *     on the same rule as at the counter.
 * ===========================================================================*/

export const CLASSES: Record<string, string> = { C: 'Car', R: 'Rider (motorcycle)', LR: 'Light rigid', MR: 'Medium rigid', HR: 'Heavy rigid', HC: 'Heavy combination', MC: 'Multi combination' };
const trim = (v: any, max = 200): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asYmd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? ymd(v) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const addYears = (iso: string, n: number) => { const [y, m, d] = iso.split('-').map(Number); return ymd(new Date(y + n, m - 1, d)); };
const daysBetween = (a: string, b: string) => { const [y1, m1, d1] = a.split('-').map(Number); const [y2, m2, d2] = b.split('-').map(Number); return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000); };

@Injectable()
export class DriverLicencesService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService) {}

  // ---- fees and rules ---------------------------------------------------------
  async fees(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT code, label, amount, confirmed_at AS "confirmedAt" FROM property.dl_fee ORDER BY code`);
    return rows.map((r) => ({ ...r, amount: r.amount == null ? null : Number(r.amount), confirmed: !!r.confirmedAt }));
  }
  async saveFee(council: string, user: string | null, code: string, dto: any) {
    const amount = dto?.amount === '' || dto?.amount == null ? null : Number(dto.amount);
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) throw new BadRequestException('The amount is 0 or more.');
    if (code === 'photo_id_needs_no_licence' && amount != null && amount !== 0 && amount !== 1) throw new BadRequestException('This rule is 1 (yes) or 0 (no).');
    if (['test_valid_days', 'eyesight_valid_days', 'demerit_threshold', 'demerit_years'].includes(code) && amount != null && (!Number.isInteger(amount) || amount < 1)) throw new BadRequestException('This rule is a whole number of 1 or more.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.dl_fee SET amount=$2,
              confirmed_at = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_at END,
              confirmed_by = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_by END, updated_at=now()
        WHERE code=$1 RETURNING code`, [code, amount]));
    if (!r.rowCount) throw new NotFoundException('That is not one of the licensing fees or rules.');
    return this.fees(council);
  }
  async confirmFee(council: string, user: string | null, code: string) {
    const f = (await this.tenant.query<any>(council, `SELECT amount FROM property.dl_fee WHERE code=$1`, [code]))[0];
    if (!f) throw new NotFoundException('That is not one of the licensing fees or rules.');
    if (f.amount == null) throw new BadRequestException('Set it before confirming it.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.dl_fee SET confirmed_at=now(), confirmed_by=$2, updated_at=now() WHERE code=$1`, [code, user]));
    return this.fees(council);
  }
  private async rule(council: string, code: string, what: string) {
    const f = (await this.tenant.query<any>(council, `SELECT label, amount, confirmed_at FROM property.dl_fee WHERE code=$1`, [code]))[0];
    if (!f || !f.confirmed_at) throw new BadRequestException(`The council has not confirmed the ${what} yet.`);
    return { label: f.label as string, amount: Number(f.amount) };
  }
  private async invoice(council: string, user: string | null, customerId: string, label: string, amount: number, ref: string) {
    if (amount <= 0.005) return null;
    let debtor = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [customerId]))[0]?.id;
    if (!debtor) {
      const cust = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]))[0];
      debtor = (await this.ar.saveDebtor(council, user, { name: cust?.full_name || 'Customer', email: cust?.email || null, phone: cust?.phone || null, customerId })).id;
    }
    const inv = await this.ar.createInvoice(council, user, { debtorId: debtor, description: `${label} ${ref}`, lines: [{ description: `${label} (${ref})`, quantity: 1, unitPrice: r2(amount), taxable: false }] });
    return { id: inv.id as string, number: inv.invoiceNumber as string };
  }

  // ---- tests ------------------------------------------------------------------
  async recordTest(council: string, user: string | null, dto: any) {
    const customerId = dto?.customerId;
    if (!customerId) throw new BadRequestException('Choose the person tested.');
    const kind = ['knowledge', 'driving', 'eyesight'].includes(dto?.kind) ? dto.kind : null;
    if (!kind) throw new BadRequestException('Choose the kind of test.');
    const cls = kind === 'eyesight' ? null : (CLASSES[dto?.classCode] ? dto.classCode : null);
    if (kind !== 'eyesight' && !cls) throw new BadRequestException('Choose the class the test is for.');
    const on = asYmd(dto?.testedOn);
    if (!on) throw new BadRequestException('Give the date of the test.');
    if (on > ymd(new Date())) throw new BadRequestException('A test cannot be dated in the future.');
    const result = dto?.result === 'pass' ? 'pass' : dto?.result === 'fail' ? 'fail' : null;
    if (!result) throw new BadRequestException('Record whether it was passed or failed.');
    const examiner = trim(dto?.examiner, 120);
    if (!examiner) throw new BadRequestException('Name the examiner.');
    const fee = kind === 'eyesight' ? null : await this.rule(council, `test:${kind}`, `fee for a ${kind} test`);
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.dl_test (customer_id, kind, class_code, tested_on, examiner, result, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [customerId, kind, cls, on, examiner, result, trim(dto?.notes, 1000), user])).rows[0].id);
    if (fee) await this.invoice(council, user, customerId, `${kind === 'knowledge' ? 'Knowledge' : 'Driving'} test, class ${cls}`, fee.amount, on);
    return { id };
  }
  async tests(council: string, customerId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT id, kind, class_code AS "classCode", tested_on AS "testedOn", examiner, result, notes FROM property.dl_test WHERE customer_id=$1 ORDER BY tested_on DESC, created_at DESC`, [customerId]);
    return rows.map((r) => ({ ...r, testedOn: asYmd(r.testedOn) }));
  }
  /** The latest pass of a kind (and class) still within the council's days. */
  private async passWithin(council: string, customerId: string, kind: string, cls: string | null, days: number) {
    const t = (await this.tenant.query<any>(council,
      `SELECT id, tested_on FROM property.dl_test WHERE customer_id=$1 AND kind=$2 AND ($3::text IS NULL OR class_code=$3::text) AND result='pass' ORDER BY tested_on DESC LIMIT 1`,
      [customerId, kind, cls]))[0];
    const on = asYmd(t?.tested_on);
    return on && daysBetween(on, ymd(new Date())) <= days ? { id: t.id as string, on } : null;
  }
  private async eyesightOk(council: string, customerId: string) {
    const days = await this.rule(council, 'eyesight_valid_days', 'number of days an eyesight check can be relied on');
    const e = await this.passWithin(council, customerId, 'eyesight', null, days.amount);
    if (!e) throw new BadRequestException(`There is no passed eyesight check in the last ${days.amount} days. One is needed first.`);
    return e;
  }
  private async classTests(council: string, customerId: string, cls: string) {
    const days = await this.rule(council, 'test_valid_days', 'number of days a test can be relied on');
    const k = await this.passWithin(council, customerId, 'knowledge', cls, days.amount);
    const d = await this.passWithin(council, customerId, 'driving', cls, days.amount);
    if (!k || !d) throw new BadRequestException(`Class ${cls} needs a passed knowledge test and a passed driving test for that class in the last ${days.amount} days${!k && !d ? '; neither is on record' : !k ? '; the knowledge test is missing' : '; the driving test is missing'}.`);
    return { k, d };
  }

  // ---- licences ---------------------------------------------------------------
  private static licCols = `l.id, l.licence_number AS "licenceNumber", l.customer_id AS "customerId", cu.full_name AS holder, l.status,
    l.issued_on AS "issuedOn", l.expires_on AS "expiresOn", l.conditions, l.card_version AS "cardVersion", l.card_printed_at AS "cardPrintedAt"`;
  async listLicences(council: string, status?: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ${DriverLicencesService.licCols},
              (SELECT string_agg(c.class_code, ', ' ORDER BY c.class_code) FROM property.dl_licence_class c WHERE c.licence_id = l.id AND c.removed_on IS NULL) AS classes,
              (SELECT COALESCE(sum(d.points),0)::int FROM property.dl_demerit d WHERE d.licence_id = l.id AND d.counts_until >= current_date) AS points
         FROM property.dl_licence l JOIN property.customer cu ON cu.id = l.customer_id
        WHERE ($1::text IS NULL OR l.status = $1::text) ORDER BY l.licence_number LIMIT 2000`,
      [status && ['current', 'suspended', 'cancelled', 'expired', 'disqualified'].includes(status) ? status : null]);
    return rows.map((r) => ({ ...r, issuedOn: asYmd(r.issuedOn), expiresOn: asYmd(r.expiresOn) }));
  }
  async getLicence(council: string, id: string) {
    const l = (await this.tenant.query<any>(council, `SELECT ${DriverLicencesService.licCols} FROM property.dl_licence l JOIN property.customer cu ON cu.id = l.customer_id WHERE l.id=$1`, [id]))[0];
    if (!l) throw new NotFoundException('That licence is not on the register.');
    const classes = await this.tenant.query<any>(council, `SELECT id, class_code AS "classCode", granted_on AS "grantedOn", removed_on AS "removedOn" FROM property.dl_licence_class WHERE licence_id=$1 ORDER BY granted_on, class_code`, [id]);
    const demerits = await this.tenant.query<any>(council, `SELECT id, points, offence, offence_date AS "offenceDate", counts_until AS "countsUntil", reference FROM property.dl_demerit WHERE licence_id=$1 ORDER BY offence_date DESC`, [id]);
    const suspensions = await this.tenant.query<any>(council, `SELECT id, kind, from_date AS "fromDate", to_date AS "toDate", reason, lifted_on AS "liftedOn" FROM property.dl_suspension WHERE licence_id=$1 ORDER BY from_date DESC`, [id]);
    const today = ymd(new Date());
    const points = demerits.filter((d: any) => asYmd(d.countsUntil)! >= today).reduce((n: number, d: any) => n + d.points, 0);
    const thr = (await this.tenant.query<any>(council, `SELECT amount, confirmed_at FROM property.dl_fee WHERE code='demerit_threshold'`))[0];
    const threshold = thr?.confirmed_at ? Number(thr.amount) : null;
    return { ...l, issuedOn: asYmd(l.issuedOn), expiresOn: asYmd(l.expiresOn),
      classes: classes.map((c: any) => ({ ...c, label: CLASSES[c.classCode], grantedOn: asYmd(c.grantedOn), removedOn: asYmd(c.removedOn), current: !c.removedOn })),
      demerits: demerits.map((d: any) => ({ ...d, offenceDate: asYmd(d.offenceDate), countsUntil: asYmd(d.countsUntil), counting: asYmd(d.countsUntil)! >= today })),
      suspensions: suspensions.map((s: any) => ({ ...s, fromDate: asYmd(s.fromDate), toDate: asYmd(s.toDate), liftedOn: asYmd(s.liftedOn) })),
      points, threshold, upForSuspension: threshold != null && points >= threshold && l.status === 'current' };
  }

  /** Issue a first licence: eyesight, and the tests for every class asked for. */
  async issue(council: string, user: string | null, dto: any) {
    const customerId = dto?.customerId;
    if (!customerId) throw new BadRequestException('Choose the person the licence is for.');
    const live = (await this.tenant.query<any>(council, `SELECT licence_number, status FROM property.dl_licence WHERE customer_id=$1 AND status IN ('current','suspended','disqualified')`, [customerId]))[0];
    if (live) throw new BadRequestException(`This person already holds licence ${live.licence_number} (${live.status}). Add a class or renew it instead.`);
    const classes: string[] = Array.from(new Set<string>((Array.isArray(dto?.classes) ? dto.classes : []).filter((c: any) => CLASSES[c])));
    if (!classes.length) throw new BadRequestException('Choose at least one class.');
    const years = Math.round(Number(dto?.termYears));
    const fee = await this.rule(council, `licence:${years}`, `fee for a ${years} year licence`);
    const eye = await this.eyesightOk(council, customerId);
    const tests: Record<string, { k: any; d: any }> = {};
    for (const cls of classes) tests[cls] = await this.classTests(council, customerId, cls);
    const today = ymd(new Date());
    const id = await this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('DL_NUMBER') AS v`)).rows[0].v;
      const l = await c.query(`INSERT INTO property.dl_licence (licence_number, customer_id, issued_on, expires_on, conditions, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [num, customerId, today, addYears(today, years), trim(dto?.conditions, 200), user]);
      for (const cls of classes) await c.query(`INSERT INTO property.dl_licence_class (licence_id, class_code, knowledge_test_id, driving_test_id) VALUES ($1,$2,$3,$4)`, [l.rows[0].id, cls, tests[cls].k.id, tests[cls].d.id]);
      return l.rows[0].id;
    });
    void eye;
    await this.invoice(council, user, customerId, `Driver licence, ${years} year${years === 1 ? '' : 's'}`, fee.amount, today);
    return this.getLicence(council, id);
  }

  async addClass(council: string, user: string | null, id: string, dto: any) {
    const l = await this.getLicence(council, id);
    if (l.status !== 'current') throw new BadRequestException(`A ${l.status} licence cannot have a class added.`);
    const cls = CLASSES[dto?.classCode] ? dto.classCode : null;
    if (!cls) throw new BadRequestException('Choose the class to add.');
    if (l.classes.some((c: any) => c.current && c.classCode === cls)) throw new BadRequestException(`The licence already carries class ${cls}.`);
    const fee = await this.rule(council, 'class_add', 'fee for adding a class');
    const t = await this.classTests(council, l.customerId, cls);
    await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.dl_licence_class (licence_id, class_code, knowledge_test_id, driving_test_id) VALUES ($1,$2,$3,$4)`, [id, cls, t.k.id, t.d.id]));
    await this.invoice(council, user, l.customerId, `Class ${cls} added`, fee.amount, l.licenceNumber);
    return this.getLicence(council, id);
  }

  /** Renew from the current expiry, or from today if it has lapsed. */
  async renew(council: string, user: string | null, id: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const l = await this.getLicence(council, id);
    if (opts.residentCustomerId && l.customerId !== opts.residentCustomerId) throw new ForbiddenException('That is not your licence.');
    if (['cancelled', 'disqualified'].includes(l.status)) throw new BadRequestException(`A ${l.status} licence cannot be renewed.`);
    if (l.status === 'suspended') throw new BadRequestException('A suspended licence cannot be renewed until the suspension ends.');
    const years = Math.round(Number(dto?.termYears));
    const fee = await this.rule(council, `licence:${years}`, `fee for a ${years} year licence`);
    await this.eyesightOk(council, l.customerId);
    const today = ymd(new Date());
    const from = l.expiresOn >= today ? l.expiresOn : today;
    const to = addYears(from, years);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.dl_licence SET expires_on=$2, status='current', updated_at=now() WHERE id=$1`, [id, to]));
    const inv = await this.invoice(council, user, l.customerId, `Driver licence renewal, ${years} year${years === 1 ? '' : 's'}`, fee.amount, l.licenceNumber);
    return { ...(await this.getLicence(council, id)), renewedTo: to, invoiceNumber: inv?.number || null };
  }
  async quoteRenewal(council: string, id: string, years: number, residentCustomerId?: string) {
    const l = await this.getLicence(council, id);
    if (residentCustomerId && l.customerId !== residentCustomerId) throw new NotFoundException('That is not your licence.');
    const fee = await this.rule(council, `licence:${years}`, `fee for a ${years} year licence`);
    const days = await this.rule(council, 'eyesight_valid_days', 'number of days an eyesight check can be relied on');
    const eye = await this.passWithin(council, l.customerId, 'eyesight', null, days.amount);
    const today = ymd(new Date());
    const from = l.expiresOn >= today ? l.expiresOn : today;
    return { renewTo: addYears(from, years), fee: fee.amount, eyesightOk: !!eye, eyesightOn: eye?.on || null, eyesightDays: days.amount, canRenew: !!eye && ['current', 'expired'].includes(l.status) };
  }

  async addDemerit(council: string, user: string | null, id: string, dto: any) {
    const l = await this.getLicence(council, id);
    const points = Math.round(Number(dto?.points));
    if (!Number.isFinite(points) || points < 1 || points > 20) throw new BadRequestException('Demerit points are a whole number from 1 to 20.');
    const offence = trim(dto?.offence, 200);
    if (!offence) throw new BadRequestException('Name the offence.');
    const on = asYmd(dto?.offenceDate);
    if (!on || on > ymd(new Date())) throw new BadRequestException('Give the date of the offence (not in the future).');
    const years = await this.rule(council, 'demerit_years', 'number of years a demerit point counts for');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.dl_demerit (licence_id, points, offence, offence_date, counts_until, reference, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, points, offence, on, addYears(on, years.amount), trim(dto?.reference, 60), user]));
    void l;
    return this.getLicence(council, id);
  }

  async suspend(council: string, user: string | null, id: string, dto: any) {
    const l = await this.getLicence(council, id);
    if (!['current', 'suspended'].includes(l.status)) throw new BadRequestException(`A ${l.status} licence cannot be suspended.`);
    const kind = ['demerit', 'court', 'medical', 'unpaid', 'other', 'disqualification'].includes(dto?.kind) ? dto.kind : null;
    if (!kind) throw new BadRequestException('Choose why: demerit points, a court order, a medical reason, unpaid fines, a disqualification or other.');
    const from = asYmd(dto?.fromDate) || ymd(new Date());
    const to = asYmd(dto?.toDate);
    if (kind !== 'disqualification' && !to) throw new BadRequestException('Give the date the suspension ends.');
    if (to && to < from) throw new BadRequestException('The suspension ends after it starts.');
    const reason = trim(dto?.reason, 1000);
    if (!reason) throw new BadRequestException('Give the reason, which the holder is told.');
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`INSERT INTO property.dl_suspension (licence_id, kind, from_date, to_date, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [id, kind, from, to, reason, user]);
      if (from <= ymd(new Date())) await c.query(`UPDATE property.dl_licence SET status=$2, updated_at=now() WHERE id=$1`, [id, kind === 'disqualification' ? 'disqualified' : 'suspended']);
    });
    return this.getLicence(council, id);
  }
  /** Suspensions whose end date has passed are lifted; ones starting today begin. */
  async runSuspensions(council: string, user: string | null = null) {
    return this.tenant.withUser(council, user, async (c) => {
      const lifted = await c.query(`UPDATE property.dl_suspension SET lifted_on=current_date, updated_at=now() WHERE lifted_on IS NULL AND to_date IS NOT NULL AND to_date < current_date RETURNING licence_id`);
      for (const r of lifted.rows) {
        await c.query(`UPDATE property.dl_licence l SET status = CASE WHEN l.expires_on < current_date THEN 'expired' ELSE 'current' END, updated_at=now()
                        WHERE l.id=$1 AND l.status IN ('suspended','disqualified')
                          AND NOT EXISTS (SELECT 1 FROM property.dl_suspension s WHERE s.licence_id=l.id AND s.lifted_on IS NULL AND s.from_date <= current_date)`, [r.licence_id]);
      }
      const started = await c.query(`UPDATE property.dl_licence l SET status = CASE WHEN s.kind='disqualification' THEN 'disqualified' ELSE 'suspended' END, updated_at=now()
                                       FROM property.dl_suspension s WHERE s.licence_id=l.id AND s.lifted_on IS NULL AND s.from_date <= current_date AND l.status='current' RETURNING l.id`);
      const expired = await c.query(`UPDATE property.dl_licence SET status='expired', updated_at=now() WHERE status='current' AND expires_on < current_date RETURNING id`);
      return { lifted: lifted.rowCount || 0, started: started.rowCount || 0, expired: expired.rowCount || 0 };
    });
  }

  async cancel(council: string, user: string | null, id: string, dto: any) {
    const l = await this.getLicence(council, id);
    if (l.status === 'cancelled') throw new BadRequestException('Already cancelled.');
    const reason = trim(dto?.reason, 500);
    if (!reason) throw new BadRequestException('Give the reason the licence is cancelled.');
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.dl_licence SET status='cancelled', updated_at=now() WHERE id=$1`, [id]);
      await c.query(`INSERT INTO property.dl_suspension (licence_id, kind, from_date, reason, created_by) VALUES ($1,'other',current_date,$2,$3)`, [id, `Cancelled: ${reason}`, user]);
    });
    return this.getLicence(council, id);
  }

  /** Print (or reprint) the card: a new version each time; a reprint is a replacement, with its fee. */
  async printCard(council: string, user: string | null, id: string, dto: any) {
    const l = await this.getLicence(council, id);
    if (l.status !== 'current') throw new BadRequestException(`A card is not printed for a ${l.status} licence.`);
    const replacement = l.cardVersion > 0 && dto?.replacement !== false;
    const fee = replacement ? await this.rule(council, 'replacement', 'fee for a replacement card') : null;
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.dl_licence SET card_version=card_version+1, card_printed_at=now(), updated_at=now() WHERE id=$1`, [id]));
    if (fee) await this.invoice(council, user, l.customerId, 'Replacement licence card', fee.amount, l.licenceNumber);
    const after = await this.getLicence(council, id);
    return { card: { kind: 'licence', number: after.licenceNumber, holder: after.holder, classes: after.classes.filter((c: any) => c.current).map((c: any) => c.classCode), conditions: after.conditions, expires: after.expiresOn, version: after.cardVersion }, licence: after };
  }

  // ---- photo identity cards ---------------------------------------------------
  async listCards(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT p.id, p.card_number AS "cardNumber", p.customer_id AS "customerId", cu.full_name AS holder, p.status, p.issued_on AS "issuedOn", p.expires_on AS "expiresOn",
              p.card_version AS "cardVersion", p.photo_taken AS "photoTaken"
         FROM property.photo_id_card p JOIN property.customer cu ON cu.id = p.customer_id ORDER BY p.card_number LIMIT 2000`);
    return rows.map((r) => ({ ...r, issuedOn: asYmd(r.issuedOn), expiresOn: asYmd(r.expiresOn) }));
  }
  async issueCard(council: string, user: string | null, dto: any) {
    const customerId = dto?.customerId;
    if (!customerId) throw new BadRequestException('Choose the person the card is for.');
    const poi = (Array.isArray(dto?.poiDocuments) ? dto.poiDocuments : String(dto?.poiDocuments || '').split(/[\n,]+/)).map((s: any) => String(s).trim()).filter(Boolean);
    if (poi.length < 2) throw new BadRequestException('Record at least two proof of identity documents sighted (for example a passport and a utility bill).');
    if (dto?.photoTaken !== true) throw new BadRequestException('Record that the photograph has been taken.');
    const fee = await this.rule(council, 'photo_id:5', 'fee for a photo identity card');
    const noLic = await this.rule(council, 'photo_id_needs_no_licence', 'rule on whether a photo card is only for someone without a driver licence');
    if (noLic.amount === 1) {
      const lic = (await this.tenant.query<any>(council, `SELECT licence_number FROM property.dl_licence WHERE customer_id=$1 AND status='current'`, [customerId]))[0];
      if (lic) throw new BadRequestException(`This person holds current driver licence ${lic.licence_number}; under the council’s rule a photo card is for someone without one.`);
    }
    const live = (await this.tenant.query<any>(council, `SELECT card_number FROM property.photo_id_card WHERE customer_id=$1 AND status='current'`, [customerId]))[0];
    if (live) throw new BadRequestException(`This person already holds photo card ${live.card_number}. Replace it instead.`);
    const today = ymd(new Date());
    const id = await this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('PID_NUMBER') AS v`)).rows[0].v;
      return (await c.query(`INSERT INTO property.photo_id_card (card_number, customer_id, issued_on, expires_on, poi_documents, photo_taken, card_version, card_printed_at, created_by) VALUES ($1,$2,$3,$4,$5,true,1,now(),$6) RETURNING id`,
        [num, customerId, today, addYears(today, 5), poi.join('; '), user])).rows[0].id;
    });
    await this.invoice(council, user, customerId, 'Photo identity card', fee.amount, today);
    return this.getCard(council, id);
  }
  async getCard(council: string, id: string) {
    const p = (await this.tenant.query<any>(council,
      `SELECT p.id, p.card_number AS "cardNumber", p.customer_id AS "customerId", cu.full_name AS holder, p.status, p.issued_on AS "issuedOn", p.expires_on AS "expiresOn",
              p.poi_documents AS "poiDocuments", p.photo_taken AS "photoTaken", p.card_version AS "cardVersion", p.card_printed_at AS "cardPrintedAt"
         FROM property.photo_id_card p JOIN property.customer cu ON cu.id = p.customer_id WHERE p.id=$1`, [id]))[0];
    if (!p) throw new NotFoundException('That card is not on the register.');
    return { ...p, issuedOn: asYmd(p.issuedOn), expiresOn: asYmd(p.expiresOn), card: { kind: 'photo_id', number: p.cardNumber, holder: p.holder, expires: asYmd(p.expiresOn), version: p.cardVersion } };
  }
  async replaceCard(council: string, user: string | null, id: string, dto: any) {
    const p = await this.getCard(council, id);
    if (p.status !== 'current') throw new BadRequestException(`A ${p.status} card is not replaced; issue a new one.`);
    const fee = await this.rule(council, 'photo_id_replacement', 'fee for a replacement photo card');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.photo_id_card SET card_version=card_version+1, card_printed_at=now(), updated_at=now() WHERE id=$1`, [id]));
    await this.invoice(council, user, p.customerId, 'Replacement photo identity card', fee.amount, p.cardNumber);
    void dto;
    return this.getCard(council, id);
  }
  async cancelCard(council: string, user: string | null, id: string, dto: any) {
    const status = dto?.status === 'lost' ? 'lost' : 'cancelled';
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.photo_id_card SET status=$2, updated_at=now() WHERE id=$1 AND status='current'`, [id, status]));
    return this.getCard(council, id);
  }

  async dashboard(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.dl_licence WHERE status='current') AS current,
              (SELECT count(*)::int FROM property.dl_licence WHERE status='current' AND expires_on <= current_date + 60) AS "dueIn60",
              (SELECT count(*)::int FROM property.dl_licence WHERE status IN ('suspended','disqualified')) AS suspended,
              (SELECT count(*)::int FROM property.photo_id_card WHERE status='current') AS "photoCards",
              (SELECT count(*)::int FROM property.dl_fee WHERE confirmed_at IS NULL) AS "unconfirmedFees"`))[0];
  }

  // ---- the resident's side ----------------------------------------------------
  async residentLicence(council: string, customerId: string) {
    const l = (await this.tenant.query<any>(council, `SELECT id FROM property.dl_licence WHERE customer_id=$1 ORDER BY (status IN ('current','suspended','disqualified')) DESC, expires_on DESC LIMIT 1`, [customerId]))[0];
    const card = (await this.tenant.query<any>(council, `SELECT id FROM property.photo_id_card WHERE customer_id=$1 ORDER BY (status='current') DESC, issued_on DESC LIMIT 1`, [customerId]))[0];
    const lic = l ? await this.getLicence(council, l.id) : null;
    const pc = card ? await this.getCard(council, card.id) : null;
    return {
      licence: lic ? { id: lic.id, licenceNumber: lic.licenceNumber, status: lic.status, expiresOn: lic.expiresOn, conditions: lic.conditions,
        classes: lic.classes.filter((c: any) => c.current).map((c: any) => ({ classCode: c.classCode, label: c.label })), points: lic.points,
        suspensions: lic.suspensions.filter((s: any) => !s.liftedOn).map((s: any) => ({ kind: s.kind, fromDate: s.fromDate, toDate: s.toDate, reason: s.reason })) } : null,
      photoCard: pc ? { cardNumber: pc.cardNumber, status: pc.status, expiresOn: pc.expiresOn } : null,
    };
  }
}

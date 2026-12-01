import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { RatesService } from './rates.service';

import { round2 } from '../common/money';
/* =============================================================================
 * WA PENSIONER AND SENIOR REBATES, AND THE CLAIM TO THE STATE (M06 WP01.03,
 * WP01.04; migration 0357)
 *
 * A ratepayer's concession is recorded on the assessment: the rebate (WA-PEN or
 * WA-SEN), the card, its holder and the date they became entitled. The rates
 * engine applies it at the levy and whenever it changes.
 *
 * A CLAIM is a batch, one line per assessment, carrying what it claims and the
 * card as it stood when claimed. ORIGINAL claims take every assessment with a
 * WA rebate this year that has not been claimed. The State's response marks
 * each line accepted or rejected. A REJECTED line is corrected (the card fixed,
 * or withdrawn if the ratepayer was not entitled) and a RESUBMISSION batch then
 * takes every corrected line, recalculated, linking each old line to its new one.
 *
 * The claim file and the response file layouts are PROPOSED until confirmed
 * against the Office of State Revenue's current lodgement specification.
 * ========================================================================== */
const CARD_TYPES = ['pensioner_concession', 'state_concession', 'seniors', 'seniors_health', 'dva_gold', 'dva_white'];
const CARD_LABEL: Record<string, string> = { pensioner_concession: 'Pensioner Concession Card', state_concession: 'State Concession Card', seniors: 'WA Seniors Card', seniors_health: 'Commonwealth Seniors Health Card', dva_gold: 'DVA Gold Card', dva_white: 'DVA White Card' };
const amt = (v: any) => round2(Number(v || 0)).toFixed(2);
const csv = (v: any) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const isDate = (s: any) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const mask = (s: string | null) => (s ? `•••${String(s).slice(-4)}` : null);

@Injectable()
export class WaRebatesService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService) {}

  private async year(council: string, yearId?: string) {
    const [fy] = yearId
      ? await this.tenant.query<any>(council, `SELECT id, code FROM property.financial_year WHERE id=$1`, [yearId])
      : await this.tenant.query<any>(council, `SELECT id, code FROM property.financial_year WHERE is_current LIMIT 1`);
    if (!fy) throw new BadRequestException('There is no such financial year.');
    return fy;
  }

  /** What each WA rebate assessment is entitled to this year, from its charges. */
  private async entitlements(council: string, yearId: string, assessmentIds?: string[]) {
    const params: any[] = [yearId]; let filter = '';
    if (assessmentIds) { params.push(assessmentIds); filter = 'AND ra.id = ANY($2::uuid[])'; }
    return this.tenant.query<any>(council,
      `SELECT ra.id, ra.assessment_number AS "assessmentNumber", p.formatted_address AS address, rr.code AS "rebateCode", rr.name AS "rebateName",
              ra.concession_holder AS holder, ra.concession_card_type AS "cardType", ra.concession_card_number AS "cardNumber",
              to_char(ra.concession_from, 'YYYY-MM-DD') AS "entitledFrom",
              COALESCE(sum(ac.amount) FILTER (WHERE NOT (chg.is_esl OR chg.charge_kind='esl') AND ac.rebate_eligible), 0) AS "ratesLevied",
              COALESCE(sum(ac.amount) FILTER (WHERE chg.is_esl OR chg.charge_kind='esl'), 0) AS "eslLevied",
              COALESCE(sum(ac.rebate_gov) FILTER (WHERE NOT (chg.is_esl OR chg.charge_kind='esl')), 0) AS "ratesRebate",
              COALESCE(sum(ac.rebate_gov) FILTER (WHERE chg.is_esl OR chg.charge_kind='esl'), 0) AS "eslRebate",
              (SELECT COALESCE(sum(d.amount), 0) FROM property.rate_deferment d WHERE d.assessment_id=ra.id AND d.financial_year_id=$1 AND d.kind='deferred') AS "deferred"
         FROM property.rate_assessment ra
         JOIN property.rate_rebate rr ON rr.id=ra.rebate_id AND rr.jurisdiction='WA'
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.assessment_charge ac ON ac.assessment_id=ra.id AND ac.financial_year_id=$1
         LEFT JOIN property.rate_charge chg ON chg.id=ac.rate_charge_id
        WHERE ra.status='active' ${filter}
        GROUP BY ra.id, p.formatted_address, rr.code, rr.name ORDER BY ra.assessment_number`, params);
  }

  /* ---- Concessions ---------------------------------------------------------- */
  async concessions(council: string, yearId?: string) {
    const fy = await this.year(council, yearId);
    const rows = await this.entitlements(council, fy.id);
    const lines = await this.tenant.query<any>(council,
      `SELECT DISTINCT ON (l.assessment_id) l.assessment_id AS id, l.status, c.claim_number AS "claimNumber"
         FROM property.wa_rebate_claim_line l JOIN property.wa_rebate_claim c ON c.id=l.claim_id
        WHERE c.financial_year_id=$1 ORDER BY l.assessment_id, c.created_at DESC, l.line_no DESC`, [fy.id]);
    const by = new Map(lines.map((l) => [l.id, l]));
    return {
      yearCode: fy.code,
      rows: rows.map((r) => ({ ...r, cardNumber: mask(r.cardNumber), cardLabel: CARD_LABEL[r.cardType] || null,
        ratesLevied: round2(r.ratesLevied), eslLevied: round2(r.eslLevied), ratesRebate: round2(r.ratesRebate), eslRebate: round2(r.eslRebate),
        claimStatus: by.get(r.id)?.status || 'unclaimed', claimNumber: by.get(r.id)?.claimNumber || null })),
    };
  }

  async saveConcession(council: string, user: string | null, assessmentId: string, dto: any) {
    const [ra] = await this.tenant.query<any>(council, `SELECT id FROM property.rate_assessment WHERE id=$1`, [assessmentId]);
    if (!ra) throw new NotFoundException('Assessment not found');
    if (!dto.rebateCode) {
      await this.tenant.withUser(council, user, (c) => c.query(
        `UPDATE property.rate_assessment SET concession_holder=NULL, concession_card_type=NULL, concession_card_number=NULL, concession_from=NULL WHERE id=$1`, [assessmentId]));
      await this.rates.updateAssessment(council, user, assessmentId, { rebateId: null });
      return { assessmentId, rebateCode: null };
    }
    const [reb] = await this.tenant.query<any>(council, `SELECT id FROM property.rate_rebate WHERE code=$1 AND jurisdiction='WA' AND is_active`, [dto.rebateCode]);
    if (!reb) throw new BadRequestException(`${dto.rebateCode} is not a WA rebate this council has turned on.`);
    if (!String(dto.holder || '').trim()) throw new BadRequestException('Enter the name on the card.');
    if (!CARD_TYPES.includes(dto.cardType)) throw new BadRequestException('Choose the kind of card.');
    const card = String(dto.cardNumber || '').replace(/\s+/g, '').toUpperCase();
    if (!/^[0-9A-Z]{6,12}$/.test(card)) throw new BadRequestException('Enter the card number as it is printed: 6 to 12 letters and digits.');
    if (!isDate(dto.from)) throw new BadRequestException('Enter the date the ratepayer became entitled.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.rate_assessment SET concession_holder=$2, concession_card_type=$3, concession_card_number=$4, concession_from=$5 WHERE id=$1`,
      [assessmentId, String(dto.holder).trim().slice(0, 120), dto.cardType, card, dto.from]));
    await this.rates.updateAssessment(council, user, assessmentId, { rebateId: reb.id });
    const [e] = await this.entitlements(council, (await this.year(council)).id, [assessmentId]);
    return { assessmentId, rebateCode: dto.rebateCode, ratesRebate: round2(e?.ratesRebate), eslRebate: round2(e?.eslRebate) };
  }

  /* ---- Claims --------------------------------------------------------------- */
  async createClaim(council: string, user: string | null, dto: any) {
    const fy = await this.year(council, dto.financialYearId);
    const kind = dto.kind === 'resubmission' ? 'resubmission' : 'original';
    let targets: any[]; let replaced: any[] = [];
    if (kind === 'original') {
      const all = await this.entitlements(council, fy.id);
      const claimed = new Set((await this.tenant.query<any>(council,
        `SELECT DISTINCT l.assessment_id AS id FROM property.wa_rebate_claim_line l JOIN property.wa_rebate_claim c ON c.id=l.claim_id WHERE c.financial_year_id=$1`, [fy.id])).map((x) => x.id));
      targets = all.filter((r) => !claimed.has(r.id) && round2(r.ratesRebate) + round2(r.eslRebate) + round2(r.deferred) > 0);
      const noCard = targets.filter((r) => !r.cardNumber || !r.holder || !r.entitledFrom);
      if (noCard.length) throw new BadRequestException(`${noCard.length} assessments have a WA rebate but no card details, so they cannot be claimed: ${noCard.slice(0, 5).map((r) => r.assessmentNumber).join(', ')}. Record the card on each first.`);
    } else {
      replaced = await this.tenant.query<any>(council,
        `SELECT l.id, l.assessment_id FROM property.wa_rebate_claim_line l JOIN property.wa_rebate_claim c ON c.id=l.claim_id
          WHERE c.financial_year_id=$1 AND l.status='corrected' ORDER BY l.line_no`, [fy.id]);
      targets = replaced.length ? (await this.entitlements(council, fy.id, replaced.map((r) => r.assessment_id))).filter((r) => round2(r.ratesRebate) + round2(r.eslRebate) + round2(r.deferred) > 0) : [];
    }
    if (!targets.length) throw new BadRequestException(kind === 'original' ? 'Every assessment with a WA rebate this year has already been claimed.' : 'There are no corrected lines waiting to be resubmitted.');
    return this.tenant.withUser(council, user, async (c) => {
      const seq = Number((await c.query(`SELECT count(*) FROM property.wa_rebate_claim WHERE financial_year_id=$1`, [fy.id])).rows[0].count) + 1;
      const number = `WAR-${fy.code}-${String(seq).padStart(3, '0')}`;
      const ratesTotal = round2(targets.reduce((t, r) => t + round2(r.ratesRebate), 0));
      const eslTotal = round2(targets.reduce((t, r) => t + round2(r.eslRebate), 0));
      const deferredTotal = round2(targets.reduce((t, r) => t + round2(r.deferred), 0));
      const claimId = (await c.query(
        `INSERT INTO property.wa_rebate_claim (claim_number, financial_year_id, kind, line_count, rates_total, esl_total, deferred_total, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [number, fy.id, kind, targets.length, ratesTotal, eslTotal, deferredTotal, user])).rows[0].id;
      let n = 0;
      for (const r of targets) {
        n++;
        const lineId = (await c.query(
          `INSERT INTO property.wa_rebate_claim_line (claim_id, line_no, assessment_id, rebate_code, holder_name, card_type, card_number, entitled_from, rates_levied, esl_levied, rates_rebate, esl_rebate, deferred_amount)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
          [claimId, n, r.id, r.rebateCode, r.holder, r.cardType, r.cardNumber, r.entitledFrom, round2(r.ratesLevied), round2(r.eslLevied), round2(r.ratesRebate), round2(r.eslRebate), round2(r.deferred)])).rows[0].id;
        const old = replaced.find((x) => x.assessment_id === r.id);
        if (old) await c.query(`UPDATE property.wa_rebate_claim_line SET status='resubmitted', resubmitted_in=$2 WHERE id=$1`, [old.id, lineId]);
      }
      return { claimId, claimNumber: number, kind, lineCount: targets.length, ratesTotal, eslTotal, deferredTotal };
    });
  }

  private async claimContent(council: string, claimId: string) {
    const [cl] = await this.tenant.query<any>(council, `SELECT c.*, fy.code AS year_code FROM property.wa_rebate_claim c JOIN property.financial_year fy ON fy.id=c.financial_year_id WHERE c.id=$1`, [claimId]);
    if (!cl) throw new NotFoundException('Claim not found');
    const [cn] = await this.tenant.query<any>(council, `SELECT name FROM platform.council WHERE code=$1`, [council]);
    const lines = await this.tenant.query<any>(council,
      `SELECT l.*, ra.assessment_number, p.formatted_address FROM property.wa_rebate_claim_line l
         JOIN property.rate_assessment ra ON ra.id=l.assessment_id LEFT JOIN property.property p ON p.id=ra.property_id
        WHERE l.claim_id=$1 ORDER BY l.line_no`, [claimId]);
    const head = ['claim_number', 'claim_type', 'local_government', 'rating_year', 'line', 'assessment_number', 'property_address', 'card_holder', 'card_type', 'card_number',
      'entitled_from', 'rebate_type', 'rates_levied', 'rates_rebate', 'esl_levied', 'esl_rebate', 'rates_deferred', 'total_claimed'];
    const rows = [head.join(',')];
    for (const l of lines) rows.push([cl.claim_number, cl.kind, cn?.name || council, cl.year_code, l.line_no, l.assessment_number, l.formatted_address || '', l.holder_name || '', l.card_type || '', l.card_number || '',
      l.entitled_from ? new Date(l.entitled_from).toISOString().slice(0, 10) : '', l.rebate_code === 'WA-SEN' ? 'senior' : 'pensioner',
      amt(l.rates_levied), amt(l.rates_rebate), amt(l.esl_levied), amt(l.esl_rebate), amt(l.deferred_amount), amt(Number(l.rates_rebate) + Number(l.esl_rebate) + Number(l.deferred_amount))].map(csv).join(','));
    rows.push(['TOTAL', '', '', '', lines.length, '', '', '', '', '', '', '', '', amt(cl.rates_total), '', amt(cl.esl_total), amt(cl.deferred_total), amt(Number(cl.rates_total) + Number(cl.esl_total) + Number(cl.deferred_total))].map(csv).join(','));
    return { cl, content: rows.join('\r\n') + '\r\n', fileName: `${cl.claim_number}.csv` };
  }

  /** Lodge: the file the State is sent, and the claim marked lodged with its hash. */
  async lodge(council: string, user: string | null, claimId: string) {
    const { cl, content, fileName } = await this.claimContent(council, claimId);
    if (cl.status !== 'draft') throw new BadRequestException(`Claim ${cl.claim_number} was lodged on ${new Date(cl.lodged_at).toISOString().slice(0, 10)}. Download its file instead.`);
    const sha = createHash('sha256').update(content, 'utf8').digest('hex');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.wa_rebate_claim SET status='lodged', lodged_at=now(), lodged_by=$2, file_sha256=$3 WHERE id=$1`, [claimId, user, sha]));
    return { claimNumber: cl.claim_number, fileName, content, sha256: sha };
  }

  async claimFile(council: string, claimId: string) {
    const { cl, content, fileName } = await this.claimContent(council, claimId);
    return { claimNumber: cl.claim_number, fileName, content, sha256: cl.file_sha256 };
  }

  /** The State's response: line (or assessment_number), status, reason_code, reason, amount_paid. */
  async importResponse(council: string, user: string | null, claimId: string, dto: any) {
    const [cl] = await this.tenant.query<any>(council, `SELECT id, claim_number, status FROM property.wa_rebate_claim WHERE id=$1`, [claimId]);
    if (!cl) throw new NotFoundException('Claim not found');
    if (cl.status === 'draft') throw new BadRequestException('Lodge the claim before recording the State\'s response to it.');
    const text = String(dto.content || '').replace(/^﻿/, '');
    const recs = text.split(/\r?\n/).filter((x) => x.trim());
    if (recs.length < 2) throw new BadRequestException('The response file has no lines.');
    const split = (x: string) => { const out: string[] = []; let f = '', q = false; for (let i = 0; i < x.length; i++) { const ch = x[i]; if (q) { if (ch === '"') { if (x[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(f); f = ''; } else f += ch; } out.push(f); return out.map((s) => s.trim()); };
    const head = split(recs[0]).map((h) => h.toLowerCase().replace(/[\s-]+/g, '_'));
    const col = (n: string) => head.indexOf(n);
    if (col('status') < 0 || (col('line') < 0 && col('assessment_number') < 0)) throw new BadRequestException('The response file needs a header with status and either line or assessment_number.');
    let accepted = 0, rejected = 0; const problems: string[] = [];
    await this.tenant.withUser(council, user, async (c) => {
      for (const raw of recs.slice(1)) {
        const r = split(raw);
        const st = String(r[col('status')] || '').toLowerCase();
        const status = ['accepted', 'approved', 'paid'].includes(st) ? 'accepted' : ['rejected', 'declined', 'refused'].includes(st) ? 'rejected' : null;
        const key = col('line') >= 0 && r[col('line')] ? `line ${r[col('line')]}` : `assessment ${r[col('assessment_number')]}`;
        if (!status) { problems.push(`${key}: "${r[col('status')]}" is not accepted or rejected`); continue; }
        const paid = col("amount_paid") >= 0 && r[col("amount_paid")] !== "" ? round2(Number(r[col("amount_paid")])) : null;
        const res = col('line') >= 0 && r[col('line')]
          ? await c.query(`UPDATE property.wa_rebate_claim_line SET status=$3, rejection_code=$4, rejection_reason=$5, amount_paid=$6 WHERE claim_id=$1 AND line_no=$2 AND status='pending' RETURNING id`,
              [claimId, Number(r[col('line')]), status, status === 'rejected' ? (r[col('reason_code')] || null) : null, status === 'rejected' ? (r[col('reason')] || null) : null, status === 'accepted' ? paid : null])
          : await c.query(`UPDATE property.wa_rebate_claim_line l SET status=$3, rejection_code=$4, rejection_reason=$5, amount_paid=$6
                              FROM property.rate_assessment ra WHERE l.claim_id=$1 AND ra.id=l.assessment_id AND ra.assessment_number=$2 AND l.status='pending' RETURNING l.id`,
              [claimId, r[col('assessment_number')], status, status === 'rejected' ? (r[col('reason_code')] || null) : null, status === 'rejected' ? (r[col('reason')] || null) : null, status === 'accepted' ? paid : null]);
        if (!res.rowCount) { problems.push(`${key}: no line waiting for a response matches`); continue; }
        if (status === 'accepted') accepted++; else rejected++;
      }
      await c.query(`UPDATE property.wa_rebate_claim SET status='responded', response_at=now() WHERE id=$1`, [claimId]);
    });
    return { claimNumber: cl.claim_number, accepted, rejected, problems };
  }

  /** A rejected line, put right: new card details (which fix the assessment too), or withdrawn. */
  async correctLine(council: string, user: string | null, lineId: string, dto: any) {
    const [l] = await this.tenant.query<any>(council, `SELECT id, status, assessment_id, rebate_code FROM property.wa_rebate_claim_line WHERE id=$1`, [lineId]);
    if (!l) throw new NotFoundException('Claim line not found');
    if (l.status !== 'rejected') throw new BadRequestException('Only a rejected line is corrected.');
    if (dto.withdraw === true) {
      /* Not entitled after all: the rebate comes off the assessment, which puts
         the amount back on the ratepayer's account, and the line is withdrawn. */
      await this.saveConcession(council, user, l.assessment_id, { rebateCode: null });
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.wa_rebate_claim_line SET status='withdrawn', corrected_at=now(), corrected_by=$2 WHERE id=$1`, [lineId, user]));
      return { lineId, status: 'withdrawn' };
    }
    const [cur] = await this.tenant.query<any>(council,
      `SELECT concession_holder AS holder, concession_card_type AS "cardType", concession_card_number AS "cardNumber", to_char(concession_from,'YYYY-MM-DD') AS "from" FROM property.rate_assessment WHERE id=$1`, [l.assessment_id]);
    await this.saveConcession(council, user, l.assessment_id, {
      rebateCode: dto.rebateCode || l.rebate_code, holder: dto.holder ?? cur.holder, cardType: dto.cardType ?? cur.cardType,
      cardNumber: dto.cardNumber ?? cur.cardNumber, from: dto.from ?? cur.from,
    });
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.wa_rebate_claim_line SET status='corrected', corrected_at=now(), corrected_by=$2 WHERE id=$1`, [lineId, user]));
    return { lineId, status: 'corrected' };
  }

  /** The claim register: every claim with its lines' standing, and the rejections waiting. */
  async register(council: string, yearId?: string) {
    const fy = await this.year(council, yearId);
    const claims = await this.tenant.query<any>(council,
      `SELECT c.id, c.claim_number AS "claimNumber", c.kind, c.status, c.line_count AS "lineCount", c.rates_total AS "ratesTotal", c.esl_total AS "eslTotal",
              c.created_at AS "createdAt", c.lodged_at AS "lodgedAt", c.response_at AS "responseAt", c.file_sha256 AS "sha256",
              count(l.*) FILTER (WHERE l.status='accepted')::int AS accepted, count(l.*) FILTER (WHERE l.status='rejected')::int AS rejected,
              count(l.*) FILTER (WHERE l.status='pending')::int AS pending, COALESCE(sum(l.amount_paid),0) AS paid
         FROM property.wa_rebate_claim c LEFT JOIN property.wa_rebate_claim_line l ON l.claim_id=c.id
        WHERE c.financial_year_id=$1 GROUP BY c.id ORDER BY c.created_at`, [fy.id]);
    const rejections = await this.tenant.query<any>(council,
      `SELECT l.id, c.claim_number AS "claimNumber", l.line_no AS "lineNo", ra.assessment_number AS "assessmentNumber", l.holder_name AS holder,
              l.card_type AS "cardType", l.rejection_code AS "reasonCode", l.rejection_reason AS reason, l.rates_rebate + l.esl_rebate AS amount
         FROM property.wa_rebate_claim_line l JOIN property.wa_rebate_claim c ON c.id=l.claim_id JOIN property.rate_assessment ra ON ra.id=l.assessment_id
        WHERE c.financial_year_id=$1 AND l.status='rejected' ORDER BY c.created_at, l.line_no`, [fy.id]);
    const [cor] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.wa_rebate_claim_line l JOIN property.wa_rebate_claim c ON c.id=l.claim_id WHERE c.financial_year_id=$1 AND l.status='corrected'`, [fy.id]);
    /* Rebates granted on the levy against what has been claimed and what the
       State has paid: the reconciliation a council is asked for at audit. */
    const ent = await this.entitlements(council, fy.id);
    const granted = round2(ent.reduce((t, r) => t + round2(r.ratesRebate) + round2(r.eslRebate), 0));
    const [live] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(l.rates_rebate + l.esl_rebate) FILTER (WHERE l.status IN ('pending','accepted')),0) AS claimed,
              COALESCE(sum(l.amount_paid),0) AS paid,
              COALESCE(sum(l.rates_rebate + l.esl_rebate) FILTER (WHERE l.status IN ('rejected','corrected')),0) AS held
         FROM property.wa_rebate_claim_line l JOIN property.wa_rebate_claim c ON c.id=l.claim_id WHERE c.financial_year_id=$1`, [fy.id]);
    return {
      yearCode: fy.code, claims: claims.map((c) => ({ ...c, ratesTotal: round2(c.ratesTotal), eslTotal: round2(c.eslTotal), paid: round2(c.paid) })),
      rejections: rejections.map((r) => ({ ...r, amount: round2(r.amount), cardLabel: CARD_LABEL[r.cardType] || r.cardType })), correctedWaiting: cor?.n || 0,
      reconciliation: { granted, claimed: round2(live.claimed), heldBack: round2(live.held), notYetClaimed: round2(granted - Number(live.claimed) - Number(live.held)), paid: round2(live.paid), owedByState: round2(Number(live.claimed) - Number(live.paid)) },
    };
  }
}

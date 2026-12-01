import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import * as crypto from 'crypto';
import { TenantService } from '../database/tenant.service';
import { assertConfiguredUrl, fetchWithTimeout } from '../common/http-client';
import { secrets, SECRET_SLOTS } from '../identity/secret-store';
import type { SecretRef } from '../identity/secret-vault';
import { readCredential, type Credential } from './sbr/credential';
import { buildPayee, buildPayer, maskTfn, validTfn, type PayeeInput } from './sbr/payevnt';
import { buildSignedMessage, buildStsRequest, parseAtoAnswer, samlFromStsResponse } from './sbr/ebms';

/* =============================================================================
 * STP PHASE 2 LODGED BY LGERP, THROUGH TO THE ATO (WP08.03, WP08.20;
 * migration 0435)
 *
 *  1. The council's nominated person DECLARES the pay event true and correct,
 *     by name, on the screen. Nothing is sent without it.
 *  2. LGERP builds the PAYEVNT payer record and a PAYEVNTEMP record per payee
 *     (sbr/payevnt.ts), with a Submission Id it generates (the ATO's own rule;
 *     it is NOT a receipt and is never shown as one).
 *  3. It is signed with BTC's machine credential and sent over the ATO's SBR2
 *     ebMS3 channel (sbr/ebms.ts), to the test environment (EVTE) or to
 *     production.
 *  4. The ATO's answer is recorded as it came: a receipt, a partial rejection
 *     naming the payees, or a rejection. Only a receipt from PRODUCTION marks
 *     the pay event as lodged, and the receipt column holds what the ATO sent.
 *     A test lodgement to EVTE never marks a pay event lodged.
 *
 * Production stays shut until three things are true, each recorded with who
 * and when: BTC has passed the ATO's conformance testing (the date and the
 * ATO's reference), the council has notified the ATO that BTC's software
 * lodges for it, and a current machine credential is loaded.
 *
 * Tax file numbers: the full message is rebuilt each time it is sent and
 * checked against the fingerprint taken when it was declared; only a copy with
 * every TFN masked is stored, so no TFN sits in the lodgement table or its
 * audit trail.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const TABLE = 'property.stp_sbr_settings';
const CRED: (c: string) => SecretRef = (council) => ({ council, table: TABLE, column: 'credential_blob', rowKey: '1' });
const CRED_PW: (c: string) => SecretRef = (council) => ({ council, table: TABLE, column: 'credential_password', rowKey: '1' });
for (const [key, label, column] of [['stp.credential', 'ATO machine credential', 'credential_blob'], ['stp.credentialPassword', 'ATO machine credential password', 'credential_password']] as const) {
  if (!SECRET_SLOTS.some((s) => s.key === key)) {
    SECRET_SLOTS.push({
      key, label, table: TABLE, column,
      async select(c) { const r = await c.query(`SELECT '1' AS "rowKey", ${column} AS value FROM ${TABLE} WHERE id = 1`); return r.rows.filter((x: any) => x.value != null && x.value !== ''); },
      async update(c, _rowKey, value) { await c.query(`UPDATE ${TABLE} SET ${column} = $1 WHERE id = 1`, [value]); },
    });
  }
}

export const DECLARATION =
  'I declare that the information in this pay event is true and correct, and that I am authorised by the payer to make this declaration.';

const SERVICE = 'payevnt.0004.2020';
const iso = (v: any) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const utc = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
const sha = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

@Injectable()
export class StpLodgementService {
  constructor(private readonly tenant: TenantService) {}

  /* ---- The channel's settings ------------------------------------------------ */
  private async row(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM ${TABLE} WHERE id=1`);
    return s || {};
  }

  async settings(council: string) {
    const s = await this.row(council);
    return {
      enabled: !!s.enabled, environment: s.environment || 'evte', sbrEndpoint: s.sbr_endpoint || '', stsEndpoint: s.sts_endpoint || '',
      softwareId: s.software_id || '', softwareName: s.software_name || 'LGERP', softwareVersion: s.software_version || '',
      credential: s.credential_blob ? { format: s.credential_format, alias: s.credential_alias, subject: s.credential_subject, abn: s.credential_abn, notAfter: iso(s.credential_not_after), fingerprint: s.credential_fingerprint } : null,
      clientNotifiedOn: iso(s.client_notified_on), conformancePassedOn: iso(s.conformance_passed_on), conformanceReference: s.conformance_reference || '',
      readiness: this.readiness(s), declaration: DECLARATION,
    };
  }

  private readiness(s: any) {
    const today = new Date().toISOString().slice(0, 10);
    const prod = s.environment === 'production';
    const items = [
      { key: 'software_id', ok: !!s.software_id, text: 'BTC\'s software ID from the ATO\'s Online services for DSPs is entered.' },
      { key: 'credential', ok: !!s.credential_blob && (!s.credential_not_after || iso(s.credential_not_after)! >= today), text: s.credential_blob && s.credential_not_after && iso(s.credential_not_after)! < today ? `The machine credential expired on ${iso(s.credential_not_after)}; load the renewed one.` : 'A current machine credential is loaded.' },
      { key: 'endpoint', ok: !!s.sbr_endpoint, text: `The ATO's SBR endpoint for ${prod ? 'production' : 'the test environment (EVTE)'} is entered.` },
      { key: 'client_notified', ok: !!s.client_notified_on, text: 'The council has notified the ATO, in Online services for business, that BTC\'s software lodges for it.' },
      { key: 'conformance', ok: !prod || !!s.conformance_passed_on, text: 'BTC has passed the ATO\'s conformance testing for STP Phase 2 (needed for production only).' },
      { key: 'enabled', ok: !!s.enabled, text: 'Lodging through LGERP is switched on.' },
    ];
    return { ready: items.every((i) => i.ok), items };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const cur = await this.row(council);
    const sets: string[] = []; const vals: any[] = [];
    const put = (col: string, v: any) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
    const has = (k: string) => Object.prototype.hasOwnProperty.call(dto || {}, k);
    if (has('environment')) {
      if (!['evte', 'production'].includes(dto.environment)) throw new BadRequestException('The environment is the ATO\'s test environment (EVTE) or production.');
      const passed = has('conformancePassedOn') ? dto.conformancePassedOn : iso(cur.conformance_passed_on);
      const ref = has('conformanceReference') ? dto.conformanceReference : cur.conformance_reference;
      if (dto.environment === 'production' && (!passed || !String(ref || '').trim())) throw new BadRequestException('Production opens only once BTC has passed the ATO\'s conformance testing: enter the date it passed and the ATO\'s reference first.');
      put('environment', dto.environment);
    }
    for (const [k, col] of [['sbrEndpoint', 'sbr_endpoint'], ['stsEndpoint', 'sts_endpoint']] as const) {
      if (!has(k)) continue;
      const v = String(dto[k] || '').trim();
      if (v) await assertConfiguredUrl(v, k === 'sbrEndpoint' ? 'ATO SBR' : 'ATO security token service', { requireHttps: true, when: 'saving' });
      put(col, v || null);
    }
    if (has('softwareId')) { const v = String(dto.softwareId || '').trim(); if (v && !/^[A-Za-z0-9-]{4,40}$/.test(v)) throw new BadRequestException('The software ID is the identifier the ATO gave BTC, letters and digits.'); put('software_id', v || null); }
    if (has('softwareVersion')) put('software_version', String(dto.softwareVersion || '').trim() || null);
    if (has('clientNotifiedOn')) { if (dto.clientNotifiedOn && !D.test(dto.clientNotifiedOn)) throw new BadRequestException('Give the date the council notified the ATO, as YYYY-MM-DD.'); put('client_notified_on', dto.clientNotifiedOn || null); put('client_notified_by', dto.clientNotifiedOn ? user : null); }
    if (has('conformancePassedOn')) { if (dto.conformancePassedOn && !D.test(dto.conformancePassedOn)) throw new BadRequestException('Give the date conformance was passed, as YYYY-MM-DD.'); put('conformance_passed_on', dto.conformancePassedOn || null); }
    if (has('conformanceReference')) put('conformance_reference', String(dto.conformanceReference || '').trim() || null);
    if (has('enabled')) put('enabled', !!dto.enabled);
    if (dto?.credential) {
      const fmt = String(dto.credential.format || '');
      const blob = dto.credential.base64 ? Buffer.from(String(dto.credential.base64), 'base64').toString('utf8') : String(dto.credential.text || '');
      const pw = dto.credential.password == null ? null : String(dto.credential.password);
      const cred = readCredential(fmt, blob, pw, dto.credential.alias || null);
      put('credential_format', fmt);
      put('credential_blob', await secrets.seal(this.tenant, council, CRED(council), blob));
      put('credential_password', pw ? await secrets.seal(this.tenant, council, CRED_PW(council), pw) : null);
      put('credential_alias', dto.credential.alias || null);
      put('credential_subject', cred.subject.slice(0, 400)); put('credential_abn', cred.abn); put('credential_not_after', cred.notAfter); put('credential_fingerprint', cred.fingerprint);
    }
    if (dto?.removeCredential) { for (const c of ['credential_format', 'credential_blob', 'credential_password', 'credential_alias', 'credential_subject', 'credential_abn', 'credential_not_after', 'credential_fingerprint']) put(c, null); }
    if (!sets.length) return this.settings(council);
    put('updated_by', user);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE ${TABLE} SET ${sets.join(', ')}, updated_at=now() WHERE id=1`, vals));
    return this.settings(council);
  }

  private async credential(council: string, s: any): Promise<Credential> {
    const blob = await secrets.readOrNull(this.tenant, council, CRED(council), s.credential_blob);
    if (!blob) throw new BadRequestException('The machine credential could not be read on this server. Load it again under STP Lodgement settings.');
    const pw = s.credential_password ? await secrets.readOrNull(this.tenant, council, CRED_PW(council), s.credential_password) : null;
    return readCredential(s.credential_format, blob, pw, s.credential_alias);
  }

  /* ---- Building the message ------------------------------------------------- */
  private async assemble(council: string, eventId: string, opts: { submissionId: string; action: 'submit' | 'update'; fullFileReplacement: boolean; finalEvent: boolean; declarantName: string; declaredOn: string; runTimestamp?: string; payUpdateDate?: string }) {
    const [ev] = await this.tenant.query<any>(council,
      `SELECT ev.*, pr.period_start::text AS run_start, pr.period_end::text AS run_end, pr.approved_at, py.payer_name, py.contact_name, py.contact_email, py.contact_phone
         FROM property.stp_pay_event ev LEFT JOIN property.pay_run pr ON pr.id=ev.pay_run_id
         LEFT JOIN LATERAL (SELECT * FROM property.stp_payer ORDER BY created_at LIMIT 1) py ON true WHERE ev.id=$1`, [eventId]);
    if (!ev) throw new NotFoundException('That STP pay event is not there.');
    const lines = await this.tenant.query<any>(council,
      `SELECT sl.*, e.tfn, e.first_name, e.last_name, e.date_of_birth::text AS dob, e.email, e.phone, e.start_date::text AS start_date, e.end_date::text AS end_date, e.termination_date::text AS termination_date, e.termination_reason,
              e.home_address_line1, e.home_address_line2, e.home_suburb, e.home_state, e.home_postcode, e.home_country, e.employee_number
         FROM property.stp_payee_line sl LEFT JOIN property.employee e ON e.id=sl.employee_id WHERE sl.pay_event_id=$1 ORDER BY e.last_name, e.first_name`, [eventId]);
    if (!lines.length) throw new BadRequestException('This pay event has no payees.');
    const payDate = iso(ev.pay_date)!;
    const problems: string[] = [];
    const payees: PayeeInput[] = lines.map((l) => {
      const who = `${l.first_name || ''} ${l.last_name || ''}`.trim() || l.payroll_id;
      if (!validTfn(l.tfn)) problems.push(`${who}: the tax file number is not held in full, or fails the ATO check`);
      if (!l.dob) problems.push(`${who}: no date of birth`);
      if (!l.home_address_line1 || !l.home_suburb || !l.home_state || !l.home_postcode) problems.push(`${who}: no home address`);
      const ytdGross = Number(l.ytd_gross), ot = Number(l.ytd_overtime), al = Number(l.ytd_allowances), lv = Number(l.ytd_paid_leave);
      const cess = l.termination_date ? ({ resignation: 'V', voluntary: 'V', redundancy: 'R', dismissal: 'D', retirement: 'V', death: 'F', contract_end: 'C' } as any)[String(l.termination_reason || '').toLowerCase()] || 'V' : null;
      return {
        payrollId: l.payroll_id || l.employee_number, tfn: String(l.tfn || '').replace(/\D/g, ''),
        familyName: l.last_name || '', givenName: l.first_name || '', dateOfBirth: l.dob || '1900-01-01',
        address: { line1: l.home_address_line1 || '', line2: l.home_address_line2, suburb: l.home_suburb || '', state: l.home_state || '', postcode: l.home_postcode || '', country: l.home_country || 'au' },
        email: l.email, phone: l.phone, startDate: l.start_date, endDate: l.termination_date || null, cessationType: cess,
        employmentBasis: l.employment_basis || 'F', taxTreatmentCode: l.tax_treatment_code || 'RTXXXX',
        periodStart: ev.run_start || payDate, periodEnd: ev.run_end || payDate, final: opts.finalEvent,
        incomeType: l.income_type || 'SAW',
        ytd: { payg: Number(l.ytd_payg), grossResidual: Math.round((ytdGross - ot - al - lv) * 100) / 100, overtime: ot, allowances: al, paidLeave: lv, super: Number(l.ytd_super) },
      };
    });
    if (problems.length) throw new BadRequestException(`The pay event cannot be lodged until these are fixed on the employee records: ${problems.join('; ')}.`);
    const payUpdateDate = opts.payUpdateDate || (opts.action === 'submit' ? payDate : new Date().toISOString().slice(0, 10));
    let runTs = opts.runTimestamp;
    if (!runTs) {
      const basis = ev.approved_at ? new Date(ev.approved_at) : new Date(ev.created_at);
      const cap = new Date(payUpdateDate + 'T23:59:59Z');
      runTs = utc(opts.action === 'submit' && basis > cap ? cap : basis);
    }
    const periodGross = lines.reduce((t, l) => t + Number(l.period_gross), 0), periodPayg = lines.reduce((t, l) => t + Number(l.period_payg), 0);
    const payer = buildPayer({
      bmsId: ev.bms_id, abn: ev.payer_abn, branch: ev.payer_branch, name: ev.payer_name || 'Council', contactName: ev.contact_name, contactEmail: ev.contact_email, contactPhone: ev.contact_phone,
      payUpdateDate, runTimestamp: runTs, submissionId: opts.submissionId, payeeCount: payees.length, action: opts.action, fullFileReplacement: opts.fullFileReplacement,
      periodGross, periodPayg, declarantName: opts.declarantName, declarationDate: opts.declaredOn,
    });
    const full = [payer, ...payees.map((p) => buildPayee(p))];
    const masked = [payer, ...payees.map((p) => buildPayee(p, maskTfn(p.tfn)))];
    return { ev, parts: full, masked, payUpdateDate, runTimestamp: runTs, payeeCount: payees.length };
  }

  /* ---- Declare and lodge ------------------------------------------------------ */
  async lodge(council: string, user: string | null, eventId: string, dto: any) {
    if (!user) throw new ForbiddenException('Sign in first.');
    if (dto?.declare !== true || dto?.declaration !== DECLARATION) throw new BadRequestException('The pay event is sent only after the declaration is made, in its exact words.');
    const action: 'submit' | 'update' = dto?.action === 'update' ? 'update' : 'submit';
    const s = await this.row(council);
    const ready = this.readiness(s);
    if (!ready.ready) throw new BadRequestException(`LGERP cannot lodge with the ATO yet: ${ready.items.filter((i) => !i.ok).map((i) => i.text.replace(/\.$/, '')).join('; ')}.`);
    const [ev] = await this.tenant.query<any>(council, `SELECT id, status, is_finalisation FROM property.stp_pay_event WHERE id=$1`, [eventId]);
    if (!ev) throw new NotFoundException('That STP pay event is not there.');
    if (action === 'submit' && ['recorded_lodged', 'ato_received'].includes(ev.status) && !dto.fullFileReplacement) throw new BadRequestException('This pay event has already been lodged. Send an update, or a full file replacement, instead.');
    let submissionId = crypto.randomUUID(); let replaces: string | null = null;
    if (dto.fullFileReplacement) {
      const [orig] = await this.tenant.query<any>(council, `SELECT submission_id FROM property.stp_lodgement WHERE pay_event_id=$1 AND action='submit' AND status IN ('received','partial') AND environment=$2 ORDER BY created_at DESC LIMIT 1`, [eventId, s.environment]);
      if (!orig) throw new BadRequestException('A full file replacement replaces a submit the ATO received, and there is none for this pay event.');
      submissionId = orig.submission_id; replaces = orig.submission_id;
    }
    const [me] = await this.tenant.query<any>(council, `SELECT display_name FROM platform.app_user WHERE id=$1`, [user]);
    const declaredOn = new Date().toISOString().slice(0, 10);
    const a = await this.assemble(council, eventId, { submissionId, action, fullFileReplacement: !!dto.fullFileReplacement, finalEvent: !!dto.finalEvent || !!ev.is_finalisation, declarantName: me?.display_name || 'Payer representative', declaredOn });
    const full = a.parts.join('\n'), masked = a.masked.join('\n');
    const id = await this.tenant.withUser(council, user, async (c) => {
      try {
        const r = await c.query(
          `INSERT INTO property.stp_lodgement (pay_event_id, action, full_file_replacement, replaces_submission_id, submission_id, environment, pay_update_date, run_timestamp, final_event, payee_count,
                                               declared_by, declared_name, declaration_text, message_sha256, message_masked, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'queued') RETURNING id`,
          [eventId, action, !!dto.fullFileReplacement, replaces, submissionId, s.environment, a.payUpdateDate, a.runTimestamp, !!dto.finalEvent || !!ev.is_finalisation, a.payeeCount,
           user, me?.display_name || 'Payer representative', DECLARATION, sha(full), masked]);
        return r.rows[0].id as string;
      } catch (e: any) {
        if (e?.code === '23505') throw new BadRequestException('This pay event is already being sent. Wait for the ATO\'s answer.');
        throw e;
      }
    });
    return this.send(council, user, id);
  }

  async retry(council: string, user: string | null, lodgementId: string) {
    const [l] = await this.tenant.query<any>(council, `SELECT status FROM property.stp_lodgement WHERE id=$1`, [lodgementId]);
    if (!l) throw new NotFoundException('That lodgement is not there.');
    if (l.status !== 'failed') throw new BadRequestException(`Only a lodgement that did not reach the ATO is sent again; this one is ${l.status}.`);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.stp_lodgement SET status='queued' WHERE id=$1 AND status='failed'`, [lodgementId]));
    return this.send(council, user, lodgementId);
  }

  /** Send a queued lodgement: the same Submission Id every time, so the ATO
   *  sees a resend as the same submission rather than a second one. */
  private async send(council: string, user: string | null, lodgementId: string) {
    const [l] = await this.tenant.query<any>(council, `SELECT * FROM property.stp_lodgement WHERE id=$1`, [lodgementId]);
    const s = await this.row(council);
    const a = await this.assemble(council, l.pay_event_id, { submissionId: l.submission_id, action: l.action, fullFileReplacement: l.full_file_replacement, finalEvent: l.final_event, declarantName: l.declared_name, declaredOn: iso(l.declared_at)!, runTimestamp: utc(new Date(l.run_timestamp)), payUpdateDate: iso(l.pay_update_date)! });
    if (sha(a.parts.join('\n')) !== l.message_sha256) {
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.stp_lodgement SET status='failed', last_error=$2 WHERE id=$1`, [lodgementId, 'The pay event or an employee record changed after the declaration. Make the declaration again so it covers what is sent.']));
      throw new BadRequestException('The pay event or an employee record changed after the declaration was made. Make the declaration again.');
    }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.stp_lodgement SET status='sending', attempts=attempts+1, sent_at=now() WHERE id=$1`, [lodgementId]));
    let text = ''; let httpStatus = 0;
    try {
      const url = await assertConfiguredUrl(s.sbr_endpoint, 'ATO SBR', { requireHttps: true, when: 'sending' });
      const cred = await this.credential(council, s);
      let saml: string | null = null;
      if (s.sts_endpoint) {
        const sts = await assertConfiguredUrl(s.sts_endpoint, 'ATO security token service', { requireHttps: true, when: 'sending' });
        const rst = buildStsRequest(cred, url.toString(), utc(new Date()));
        const tr = await fetchWithTimeout(sts.toString(), { method: 'POST', headers: { 'content-type': 'application/soap+xml; charset=utf-8' }, body: rst, timeoutMs: 30_000 });
        const tt = await tr.text();
        saml = samlFromStsResponse(tt);
        if (!tr.ok || !saml) throw new Error(`The ATO's security token service did not issue a token (HTTP ${tr.status}).`);
      }
      const parts = a.parts.map((xml, i) => ({ cid: i === 0 ? `payevnt-${l.submission_id}@lgerp` : `payevntemp-${i}-${l.submission_id}@lgerp`, xml }));
      const m = buildSignedMessage({
        messageId: `${crypto.randomUUID()}@lgerp`, conversationId: l.submission_id, timestamp: utc(new Date()),
        fromPartyId: s.software_id, fromPartyType: 'urn:au:gov:ato:sbr:softwareid', fromRole: 'http://sbr.gov.au/ato/Role/Business',
        toPartyId: 'http://sbr.gov.au/agency/ato', toPartyType: 'urn:au:gov:sbr:agency', toRole: 'http://sbr.gov.au/agency',
        service: `http://sbr.gov.au/ato/${SERVICE}`, action: `${SERVICE}.${l.action}`, agreementRef: null, parts,
      }, cred, saml);
      const r = await fetchWithTimeout(url.toString(), { method: 'POST', headers: { 'content-type': m.contentType, 'x-lgerp-software': `${s.software_name || 'LGERP'} ${s.software_version || ''}`.trim() }, body: m.body, timeoutMs: 60_000 });
      httpStatus = r.status; text = await r.text();
      if (r.status >= 500) throw new Error(`The ATO's channel answered HTTP ${r.status}.`);
    } catch (e: any) {
      const msg = String(e?.message || e).slice(0, 500);
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.stp_lodgement SET status='failed', last_error=$2, next_attempt_at=now() + (least(attempts, 5) * interval '15 minutes') WHERE id=$1`, [lodgementId, msg]));
      return { id: lodgementId, status: 'failed', error: msg, submissionId: l.submission_id, environment: l.environment };
    }
    const ans = parseAtoAnswer(text);
    const status = ans.outcome === 'unknown' ? 'failed' : ans.outcome;
    const prod = l.environment === 'production';
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.stp_lodgement SET status=$2, ato_receipt_id=$3, ato_response=$4, answered_at=now(), last_error=$5 WHERE id=$1`,
        [lodgementId, status, status === 'received' || status === 'partial' ? ans.receiptId : null, text.slice(0, 20000), status === 'failed' ? `The ATO's answer could not be read (HTTP ${httpStatus}).` : null]);
      await c.query(`DELETE FROM property.stp_lodgement_message WHERE lodgement_id=$1`, [lodgementId]);
      for (const m of ans.messages) await c.query(`INSERT INTO property.stp_lodgement_message (lodgement_id, payroll_id, code, severity, text) VALUES ($1,$2,$3,$4,$5)`, [lodgementId, m.payrollId, m.code, m.severity, m.text.slice(0, 1000)]);
      // Only production changes the pay event, and only from the ATO's answer.
      if (prod && (status === 'received' || status === 'partial')) {
        await c.query(`UPDATE property.stp_pay_event SET status=$2, ato_receipt_reference=$3, lodgement_channel='lgerp_sbr', lodged_at=now(), lodged_by=$4, status_detail=$5 WHERE id=$1`,
          [l.pay_event_id, status === 'received' ? 'ato_received' : 'ato_partial', ans.receiptId, user,
           `Lodged by LGERP over the ATO's SBR channel on ${new Date().toISOString().slice(0, 10)}, Submission Id ${l.submission_id}. ${status === 'partial' ? `The ATO received it and rejected ${ans.messages.filter((x) => x.payrollId).length} payee record(s); fix them and send an update.` : 'The ATO received it.'}`.slice(0, 1000)]);
      } else if (prod && status === 'rejected') {
        await c.query(`UPDATE property.stp_pay_event SET status='ato_rejected', ato_receipt_reference=NULL, status_detail=$2 WHERE id=$1 AND status NOT IN ('recorded_lodged','ato_received','ato_partial')`,
          [l.pay_event_id, `The ATO rejected the lodgement sent on ${new Date().toISOString().slice(0, 10)}. Fix what it says and lodge again.`]);
      }
    });
    return { id: lodgementId, status, environment: l.environment, receiptId: status === 'received' || status === 'partial' ? ans.receiptId : null, messages: ans.messages, submissionId: l.submission_id, payEventMarkedLodged: prod && (status === 'received' || status === 'partial') };
  }

  async lodgements(council: string, eventId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT l.id, l.action, l.full_file_replacement AS "fullFileReplacement", l.submission_id AS "submissionId", l.environment, l.pay_update_date AS "payUpdateDate", l.final_event AS "finalEvent",
              l.payee_count AS "payeeCount", l.declared_name AS "declaredName", l.declared_at AS "declaredAt", l.status, l.attempts, l.last_error AS "lastError",
              l.sent_at AS "sentAt", l.answered_at AS "answeredAt", l.ato_receipt_id AS "atoReceiptId"
         FROM property.stp_lodgement l WHERE l.pay_event_id=$1 ORDER BY l.created_at DESC`, [eventId]);
    const msgs = rows.length ? await this.tenant.query<any>(council, `SELECT lodgement_id AS "lodgementId", payroll_id AS "payrollId", code, severity, text FROM property.stp_lodgement_message WHERE lodgement_id = ANY($1::uuid[])`, [rows.map((r) => r.id)]) : [];
    return rows.map((r) => ({ ...r, payUpdateDate: iso(r.payUpdateDate), messages: msgs.filter((m) => m.lodgementId === r.id) }));
  }

  /** The message as declared, with tax file numbers masked. */
  async message(council: string, lodgementId: string) {
    const [l] = await this.tenant.query<any>(council, `SELECT message_masked, message_sha256, submission_id FROM property.stp_lodgement WHERE id=$1`, [lodgementId]);
    if (!l) throw new NotFoundException('That lodgement is not there.');
    return { submissionId: l.submission_id, sha256: l.message_sha256, xml: l.message_masked };
  }
}

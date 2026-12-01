import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { secrets, SECRET } from '../identity/secret-store';
import { fetchWithTimeout } from '../common/http-client';

/**
 * BING MAIL, EFTSURE AND CREDIT SENSE (build 39, Changes for Claude version 9, items 3 to 5).
 *
 * Three outside services, one settings row each (property.vendor_integration),
 * set up on Administration, Integrations.
 *
 * BING MAIL (help.bingmail.com.au/api). Five APIs, all signed with the API key
 * Bing Customer Service issues (Authorization: Bearer):
 *  - EasyPost Direct Upload: open a session (get_session_id), PUT the metadata
 *    and documents, close it (end_session), and Bing prints and lodges them.
 *  - EasyPost Address Check: JSON-RPC addr_check, matched / unmatched / invalid.
 *  - Returned Mail Listing and Failover Listing: what came back, and which
 *    emails fell over to post. Brought in here, matched to rates notices by
 *    the customer reference (the notice number), and recorded so nothing is
 *    applied twice. Bing asks for these to be read no more than once or twice
 *    a day, so they are read when an officer asks, not on a timer.
 *  - JSON Mailing Queries: get_letter_status and recent_uploads.
 *
 * EFTSURE and CREDIT SENSE verify bank accounts: EftSure a supplier's account
 * against its ABN and business name, Credit Sense a resident's account (for a
 * direct debit) or a supplier's, through a link the account holder opens to
 * sign in to their bank. Both publish their API to customers only, so the
 * address and path each gives the council are entered on the settings panel,
 * and the address must be on the provider's own domain: a staff-editable URL
 * is otherwise a way to make this server fetch an address on the council's
 * own network.
 *
 * Every check, by either provider or by an officer who rang the supplier, is a
 * row in property.bank_verification. The account number is not kept there:
 * a hash says which BSB, account and name were checked, so a later change to
 * the details reads as not verified, which is the point of verifying at all.
 */
type Code = 'bingmail' | 'eftsure' | 'creditsense';
const CODES: Code[] = ['bingmail', 'eftsure', 'creditsense'];
const NAMES: Record<Code, string> = { bingmail: 'Bing Mail', eftsure: 'EftSure', creditsense: 'Credit Sense' };
/** The hosts each provider's address must be on. */
const HOSTS: Record<Code, RegExp> = {
  bingmail: /(^|\.)bingmail\.com\.au$/i,
  eftsure: /(^|\.)eftsure\.(com|com\.au)$/i,
  creditsense: /(^|\.)creditsense\.(com\.au|co\.nz|ca)$/i,
};
const DEFAULT_BASE: Record<Code, string> = {
  bingmail: 'https://bingmail.com.au',
  eftsure: '',
  creditsense: '',
};

export const keyRef = (council: string, code: string) => SECRET.vendorApiKey(council, code);

@Injectable()
export class VendorIntegrationsService {
  constructor(private readonly tenant: TenantService) {}

  private code(raw: string): Code {
    const c = String(raw || '').toLowerCase() as Code;
    if (!CODES.includes(c)) throw new NotFoundException('There is no such integration.');
    return c;
  }

  private async row(council: string, code: Code) {
    return (await this.tenant.query<any>(council,
      `SELECT code, enabled, settings, api_key, last_test_ok, last_test_at, last_test_message, updated_at FROM property.vendor_integration WHERE code=$1`, [code]))[0] || null;
  }

  /** What the panel may see: never the key, only whether one is saved. */
  async settings(council: string, raw: string) {
    const code = this.code(raw);
    const r = await this.row(council, code);
    const key = r?.api_key ? await secrets.readOrNull(this.tenant, council, keyRef(council, code), r.api_key) : null;
    const s = r?.settings || {};
    return {
      code, name: NAMES[code], enabled: !!r?.enabled, hasKey: !!key, keyUnreadable: !!r?.api_key && !key,
      account: s.account || '', apiBase: s.apiBase || DEFAULT_BASE[code], verifyPath: s.verifyPath || '', resultPath: s.resultPath || '',
      useForNotices: s.useForNotices === true, blockUnverified: s.blockUnverified === true,
      lastTestOk: r?.last_test_ok ?? null, lastTestAt: r?.last_test_at || null, lastTestMessage: r?.last_test_message || null,
      updatedAt: r?.updated_at || null,
    };
  }

  private checkBase(code: Code, raw: string): string {
    const v = String(raw || '').trim().replace(/\/+$/, '');
    if (!v) return '';
    let u: URL;
    try { u = new URL(v); } catch { throw new BadRequestException(`The ${NAMES[code]} address should be a web address such as https://api.example.com.`); }
    if (u.protocol !== 'https:') throw new BadRequestException(`The ${NAMES[code]} address must start with https://.`);
    if (!HOSTS[code].test(u.hostname)) throw new BadRequestException(`The ${NAMES[code]} address must be on ${NAMES[code]}'s own domain. Use the address ${NAMES[code]} gave the council.`);
    return v;
  }

  async save(council: string, user: string | null, raw: string, dto: any) {
    const code = this.code(raw);
    const cur = await this.row(council, code);
    const s: any = { ...(cur?.settings || {}) };
    if (dto?.account !== undefined) {
      const a = String(dto.account || '').trim();
      if (a && !/^[A-Za-z0-9]{3,20}$/.test(a)) throw new BadRequestException('The Bing account code is letters and numbers, such as ABC12345.');
      s.account = a;
    }
    if (dto?.apiBase !== undefined) s.apiBase = this.checkBase(code, dto.apiBase);
    for (const k of ['verifyPath', 'resultPath']) {
      if (dto?.[k] !== undefined) {
        const p = String(dto[k] || '').trim();
        if (p && !/^\/[A-Za-z0-9/_\-.{}]*$/.test(p)) throw new BadRequestException('A path starts with / and holds letters, numbers, / - _ . and {reference}.');
        s[k] = p;
      }
    }
    if (dto?.useForNotices !== undefined) s.useForNotices = dto.useForNotices === true;
    if (dto?.blockUnverified !== undefined) s.blockUnverified = dto.blockUnverified === true;
    const sets = ['settings=$2::jsonb', 'updated_at=now()', 'updated_by=$3'];
    const args: any[] = [code, JSON.stringify(s), user];
    if (dto?.apiKey !== undefined && String(dto.apiKey).trim() !== '') {
      args.push(await secrets.seal(this.tenant, council, keyRef(council, code), String(dto.apiKey).trim()));
      sets.push(`api_key=$${args.length}`);
    }
    if (dto?.clearKey === true) sets.push('api_key=NULL', 'enabled=false');
    if (dto?.enabled !== undefined && dto?.clearKey !== true) { args.push(!!dto.enabled); sets.push(`enabled=$${args.length}`); }
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.vendor_integration (code) VALUES ($1) ON CONFLICT (code) DO NOTHING`, [code]).then(() =>
      c.query(`UPDATE property.vendor_integration SET ${sets.join(', ')} WHERE code=$1`, args)));
    const out = await this.settings(council, code);
    const missing = !out.hasKey ? 'the API key'
      : code === 'bingmail' && !out.account ? 'the Bing account code'
      : code !== 'bingmail' && (!out.apiBase || !out.verifyPath) ? `the API address and verification path ${NAMES[code]} gave the council` : null;
    if (out.enabled && missing) {
      await this.tenant.query(council, `UPDATE property.vendor_integration SET enabled=false WHERE code=$1`, [code]);
      throw new BadRequestException(`Enter ${missing} before switching ${NAMES[code]} on.`);
    }
    return out;
  }

  /** The key, base and settings, or a plain refusal when the service is not switched on. */
  private async live(council: string, code: Code) {
    const r = await this.row(council, code);
    if (!r?.enabled) throw new BadRequestException(`${NAMES[code]} is switched off. Set it up on Administration, Integrations.`);
    const key = r.api_key ? await secrets.readOrNull(this.tenant, council, keyRef(council, code), r.api_key) : null;
    if (!key) throw new BadRequestException(`The ${NAMES[code]} API key cannot be read. Enter it again on Administration, Integrations.`);
    const s = r.settings || {};
    const envBase = code === 'bingmail' ? process.env.LGERP_BING_BASE : code === 'eftsure' ? process.env.LGERP_EFTSURE_BASE : process.env.LGERP_CREDITSENSE_BASE;
    const base = String(envBase || s.apiBase || DEFAULT_BASE[code]).replace(/\/+$/, '');
    if (!base) throw new BadRequestException(`Enter the ${NAMES[code]} API address on Administration, Integrations.`);
    return { key, base, s };
  }

  private async call(code: Code, url: string, init: RequestInit & { timeoutMs?: number }, key: string): Promise<{ status: number; text: string; json: any }> {
    let res: Response;
    try {
      res = await fetchWithTimeout(url, { timeoutMs: 15_000, ...init, headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(init.headers || {}) } });
    } catch (e: any) {
      throw new BadRequestException(e?.name === 'AbortError'
        ? `${NAMES[code]} did not answer in time. Try again shortly.`
        : `${NAMES[code]} could not be reached from this server (network or firewall).`);
    }
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* text answers are fine for some calls */ }
    if (res.status === 401 || res.status === 403) throw new BadRequestException(`${NAMES[code]} refused the API key (HTTP ${res.status}). Check the key on Administration, Integrations.`);
    if (!res.ok) throw new BadRequestException(`${NAMES[code]} answered HTTP ${res.status}${json?.error?.message ? `: ${String(json.error.message).slice(0, 200)}` : ''}.`);
    if (json?.error) throw new BadRequestException(`${NAMES[code]} refused the request: ${String(json.error.message || json.error).slice(0, 200)}.`);
    return { status: res.status, text, json };
  }

  private async noteTest(council: string, code: Code, ok: boolean, message: string) {
    await this.tenant.query(council, `UPDATE property.vendor_integration SET last_test_ok=$2, last_test_at=now(), last_test_message=$3 WHERE code=$1`, [code, ok, message.slice(0, 300)]).catch(() => undefined);
  }

  /** A harmless call that proves the key and address work. */
  async test(council: string, raw: string) {
    const code = this.code(raw);
    try {
      let message: string;
      if (code === 'bingmail') {
        const r = await this.bingRpc(council, 'recent_uploads', { limit: 1 });
        message = `Connected to Bing Mail. ${Array.isArray(r) && r.length ? `Last upload ${r[0].uploaded_s || ''}.` : 'No uploads yet.'}`;
      } else {
        const { key, base } = await this.live(council, code);
        await this.call(code, base, { method: 'GET' }, key);
        message = `${NAMES[code]} answered at ${base}.`;
      }
      await this.noteTest(council, code, true, message);
      return { ok: true, message };
    } catch (e: any) {
      const message = String(e?.message || e);
      await this.noteTest(council, code, false, message);
      return { ok: false, message };
    }
  }

  // ===========================================================================
  //  BING MAIL
  // ===========================================================================
  private async bingRpc(council: string, method: string, params: any) {
    const { key, base, s } = await this.live(council, 'bingmail');
    if (!s.account && method !== 'addr_check') throw new BadRequestException('Enter the Bing account code on Administration, Integrations.');
    const body = { jsonrpc: '2.0', id: 1, method, params: method === 'addr_check' ? params : { account: s.account, ...params } };
    const r = await this.call('bingmail', `${base}/apiv2/jsonrpc`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, key);
    return r.json?.result;
  }

  /** EasyPost Address Check: one address, three to six lines. */
  async bingAddressCheck(council: string, dto: any) {
    const lines = (Array.isArray(dto?.address) ? dto.address : String(dto?.address || '').split(/\r?\n/))
      .map((x: any) => String(x || '').trim()).filter(Boolean).slice(0, 6);
    if (lines.length < 3) throw new BadRequestException('Give the address as three to six lines: the name, the street and the suburb, state and postcode.');
    const r = await this.bingRpc(council, 'addr_check', { address: lines });
    const status = String(r?.status || 'unknown');
    const say: Record<string, string> = {
      matched: 'Bing matched this address to a deliverable address.',
      unmatched: 'Bing could not match this address. Check the street, suburb and postcode.',
      invalid: `Bing says this address is not valid${r?.message ? `: ${r.message}` : ''}.`,
      international: 'This is an overseas address.',
    };
    return { status, nation: r?.nation || null, message: say[status] || 'Bing gave no clear answer for this address.' };
  }

  /** JSON Mailing Queries: the status of letters by their reference. */
  async bingLetterStatus(council: string, dto: any) {
    const refs = (Array.isArray(dto?.refs) ? dto.refs : String(dto?.refs || '').split(/[\s,]+/)).map((x: any) => String(x || '').trim()).filter(Boolean).slice(0, 5000);
    if (!refs.length) throw new BadRequestException('Give at least one letter reference.');
    const r = await this.bingRpc(council, 'get_letter_status', { refs });
    return (r?.letters || []).map((l: any) => ({
      ref: l.ref, status: l.status, transport: Array.isArray(l.transport) ? l.transport.join(', ') : l.transport || '',
      failover: !!l.failover, received: l.received_ts ? new Date(Number(l.received_ts) * 1000).toISOString() : null,
      registeredPost: l.regpost_id || null, emailOpened: l.email_first_opened ? new Date(Number(l.email_first_opened) * 1000).toISOString() : null,
    }));
  }

  /** JSON Mailing Queries: the most recent uploads. */
  async bingRecentUploads(council: string, limit = 20) {
    const r = await this.bingRpc(council, 'recent_uploads', { limit: Math.max(1, Math.min(100, Number(limit) || 20)) });
    return (Array.isArray(r) ? r : []).map((u: any) => ({ epid: u.epid, uploaded: u.uploaded ? new Date(Number(u.uploaded) * 1000).toISOString() : null, letters: Array.isArray(u.letters) ? u.letters.length : 0 }));
  }

  /**
   * Returned Mail Listing or Failover Listing, brought in and cleared at Bing
   * (reset=true), so the next read holds only what is new. Every record is kept
   * in bing_mail_event first, so a record is never lost to the reset even if
   * matching it to a notice fails.
   */
  async bingFetchEvents(council: string, user: string | null, kind: 'returned' | 'failover') {
    const { key, base, s } = await this.live(council, 'bingmail');
    if (!s.account) throw new BadRequestException('Enter the Bing account code on Administration, Integrations.');
    const path = kind === 'returned' ? 'returnedmail.json' : 'failovers.json';
    const r = await this.call('bingmail', `${base}/apiv2/${path}?_method=PUT&account=${encodeURIComponent(s.account)}&reset=true`, { method: 'GET' }, key);
    const rows: any[] = Array.isArray(r.json) ? r.json : [];
    let added = 0, matched = 0;
    await this.tenant.withUser(council, user, async (c) => {
      for (const x of rows) {
        const ref = String(x.customer_reference || '').trim() || null;
        const ts = kind === 'returned' ? x.returned_posix : x.failover_posix_ts;
        const at = ts ? new Date(Number(ts) * 1000).toISOString() : null;
        const reason = String((kind === 'returned' ? x.reason : x.failover_reason) || '').slice(0, 300) || null;
        const ins = await c.query(
          `INSERT INTO property.bing_mail_event (kind, bing_dbid, epid, idx, customer_reference, reason, transport, event_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (kind, bing_dbid, idx) DO NOTHING RETURNING id`,
          [kind, x.dbid != null ? Number(x.dbid) : null, x.epid || null, x.idx != null ? Number(x.idx) : null, ref, reason,
            Array.isArray(x.transport) ? x.transport.join(',') : (x.transport || null), at]);
        if (!ins.rowCount) continue;
        added++;
        if (!ref || !s.useForNotices) continue;
        /* A rates notice whose number is the reference: a returned letter marks it
           returned; an email that fell over to post marks it printed by post. */
        const up = kind === 'returned'
          ? await c.query(`UPDATE property.rate_notice SET production_status='returned', produced_at=COALESCE($2::timestamptz, now()), production_note=$3 WHERE notice_number=$1 RETURNING id`, [ref, at, `Returned mail (Bing): ${reason || 'no reason given'}`.slice(0, 300)])
          : await c.query(`UPDATE property.rate_notice SET production_status='printed', delivery_channel='mail', production_note=$2 WHERE notice_number=$1 RETURNING id`, [ref, `Email failed, posted instead (Bing): ${reason || ''}`.slice(0, 300)]);
        if (up.rowCount) { matched++; await c.query(`UPDATE property.bing_mail_event SET matched_notice=true WHERE id=$1`, [ins.rows[0].id]); }
      }
    });
    return { received: rows.length, new: added, matchedNotices: matched };
  }

  /** What has been brought in, newest first. */
  bingEvents(council: string, kind?: string) {
    return this.tenant.query<any>(council,
      `SELECT id, kind, epid, idx, customer_reference AS "customerReference", reason, transport, event_at AS "eventAt", matched_notice AS "matchedNotice", received_at AS "receivedAt"
         FROM property.bing_mail_event ${kind === 'returned' || kind === 'failover' ? 'WHERE kind=$1' : ''}
        ORDER BY received_at DESC, event_at DESC LIMIT 500`, kind === 'returned' || kind === 'failover' ? [kind] : []);
  }

  /**
   * EasyPost Direct Upload: one mailing, its metadata and one or more PDF
   * documents, in one session. `letters` names the recipients; without them
   * Bing reads the addresses off the documents.
   */
  async bingUpload(council: string, dto: any) {
    const { key, base, s } = await this.live(council, 'bingmail');
    if (!s.account) throw new BadRequestException('Enter the Bing account code on Administration, Integrations.');
    const files: Array<{ name: string; contentBase64: string }> = Array.isArray(dto?.files) ? dto.files : [];
    if (!files.length) throw new BadRequestException('Attach at least one PDF document to send.');
    let total = 0;
    for (const f of files) {
      if (!/^[A-Za-z0-9 _\-.]{1,120}\.(pdf|ps|xps)$/i.test(String(f?.name || ''))) throw new BadRequestException(`"${f?.name}" is not a PDF, PostScript or XPS file name Bing accepts (no folders).`);
      total += String(f.contentBase64 || '').length * 0.75;
    }
    if (total > 40 * 1024 * 1024) throw new BadRequestException('The documents come to more than 40 MB. Send them in smaller mailings.');
    const meta: any = {
      title: String(dto?.title || 'LGERP mailing').slice(0, 120),
      duplex: dto?.duplex === true, colour_model: Number.isInteger(dto?.colourModel) ? dto.colourModel : 0,
      cust_hold: dto?.hold !== false,   // held in the Bing portal for release, unless asked otherwise
      ...(dto?.customerEmail ? { customer_email: String(dto.customerEmail).slice(0, 200), confirmation_email: true } : {}),
      ...(Array.isArray(dto?.letters) && dto.letters.length ? {
        letters: dto.letters.slice(0, 5000).map((l: any) => ({
          ...(l.postal ? { postal: Array.isArray(l.postal) ? l.postal.map(String).slice(0, 7) : String(l.postal) } : {}),
          ...(l.email ? { email: String(l.email) } : {}),
          ...(l.reference ? { reference: String(l.reference).slice(0, 60) } : {}),
          ...(l.fileName ? { file_name: String(l.fileName) } : {}),
        })),
      } : {}),
    };
    const sess = await this.call('bingmail', `${base}/publicinterface/get_session_id.json?account=${encodeURIComponent(s.account)}`, { method: 'GET' }, key);
    const epid = String(sess.json?.session_id || sess.json?.EPID || sess.json?.epid || sess.text || '').replace(/[^A-Za-z0-9]/g, '');
    if (!epid) throw new BadRequestException('Bing did not return a session for the upload.');
    const put = (name: string, body: Buffer, type: string) => this.call('bingmail', `${base}/direct_upload/${epid}/${encodeURIComponent(name)}`,
      { method: 'PUT', headers: { 'Content-Type': type }, body: body as any, timeoutMs: 120_000 }, key);
    await put('mailing.json', Buffer.from(JSON.stringify(meta), 'utf8'), 'application/json');
    for (const f of files) await put(f.name, Buffer.from(String(f.contentBase64 || ''), 'base64'), 'application/pdf');
    const end = await this.call('bingmail', `${base}/publicinterface/end_session.json?session_id=${epid}`, { method: 'GET' }, key);
    return { epid, files: files.length, held: meta.cust_hold, answer: end.json ?? end.text.slice(0, 300) };
  }

  // ===========================================================================
  //  BANK ACCOUNT VERIFICATION (EftSure and Credit Sense)
  // ===========================================================================
  static detailsHash(bsb: any, account: any, name: any) {
    const n = (v: any) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
    return createHash('sha256').update(`${String(bsb || '').replace(/\D/g, '')}|${String(account || '').replace(/\D/g, '')}|${n(name)}`).digest('hex').slice(0, 32);
  }

  private async subject(council: string, kind: string, id: string) {
    if (kind === 'supplier') {
      const r = (await this.tenant.query<any>(council, `SELECT id, name, abn, bank_bsb AS bsb, bank_account AS account, bank_account_name AS "accountName", email FROM property.ap_creditor WHERE id=$1`, [id]))[0];
      if (!r) throw new NotFoundException('Supplier not found');
      return { ...r, kind };
    }
    if (kind === 'direct_debit') {
      const r = (await this.tenant.query<any>(council,
        `SELECT d.id, COALESCE(c.full_name, d.account_holder) AS name, NULL::text AS abn, d.bsb, d.account_masked AS account, d.account_holder AS "accountName", c.email
           FROM property.customer_direct_debit d LEFT JOIN property.customer c ON c.id=d.customer_id WHERE d.id=$1`, [id]))[0];
      if (!r) throw new NotFoundException('Direct debit not found');
      return { ...r, kind };
    }
    throw new BadRequestException('Bank details are verified for a supplier or a direct debit.');
  }

  /** Every check on one supplier or direct debit, and whether its CURRENT details are verified. */
  async verifications(council: string, kind: string, id: string) {
    const sub = await this.subject(council, kind, id);
    const hash = VendorIntegrationsService.detailsHash(sub.bsb, sub.account, sub.accountName);
    const rows = await this.tenant.query<any>(council,
      `SELECT id, provider, status, bsb, account_last4 AS "accountLast4", account_name AS "accountName", reference, message, link_url AS "linkUrl",
              requested_at AS "requestedAt", completed_at AS "completedAt", details_hash = $3 AS "currentDetails"
         FROM property.bank_verification WHERE subject_kind=$1 AND subject_id=$2 ORDER BY requested_at DESC LIMIT 50`, [kind, id, hash]);
    const current = rows.find((r: any) => r.currentDetails && r.status === 'verified') || null;
    return { verified: !!current, verifiedBy: current?.provider || null, verifiedAt: current?.completedAt || null, hasDetails: !!(sub.bsb && sub.account), checks: rows };
  }

  /** An officer's own check (for example, a call back to the supplier on a number already on file). */
  async verifyManually(council: string, user: string | null, kind: string, id: string, dto: any) {
    const sub = await this.subject(council, kind, id);
    if (!sub.bsb || !sub.account) throw new BadRequestException('There are no bank details to verify.');
    const how = String(dto?.note || '').trim();
    if (how.length < 5) throw new BadRequestException('Say how the details were confirmed, for example "Rang the supplier on the number on file and confirmed BSB and account".');
    await this.record(council, user, sub, 'manual', 'verified', null, how.slice(0, 300), null, true);
    return this.verifications(council, kind, id);
  }

  private async record(council: string, user: string | null, sub: any, provider: string, status: string, reference: string | null, message: string | null, link: string | null, done: boolean) {
    const acct = String(sub.account || '').replace(/\D/g, '');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.bank_verification (subject_kind, subject_id, provider, details_hash, bsb, account_last4, account_name, status, reference, message, link_url, completed_at, requested_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,${done ? 'now()' : 'NULL'},$12)`,
      [sub.kind, sub.id, provider, VendorIntegrationsService.detailsHash(sub.bsb, sub.account, sub.accountName), sub.bsb || null,
        acct ? acct.slice(-4) : null, sub.accountName || null, status, reference, message, link, user]));
  }

  /** Read a provider's answer as verified, mismatch, failed or pending, whatever its field names. */
  private static judge(j: any): { status: 'verified' | 'mismatch' | 'failed' | 'pending'; reference: string | null; message: string; link: string | null } {
    const flat = JSON.stringify(j || {}).toLowerCase();
    const pick = (...ks: string[]) => { for (const k of ks) { const v = k.split('.').reduce((o: any, p) => (o == null ? o : o[p]), j); if (v != null && v !== '') return v; } return null; };
    const st = String(pick('status', 'result', 'outcome', 'verificationStatus', 'data.status', 'data.result') ?? '').toLowerCase();
    const reference = pick('reference', 'id', 'verificationId', 'applicationId', 'appRef', 'data.id', 'data.reference');
    const link = pick('link', 'url', 'quickLink', 'quickLinkUrl', 'data.link', 'data.url');
    const verifiedFlag = pick('verified', 'match', 'matched', 'data.verified');
    let status: 'verified' | 'mismatch' | 'failed' | 'pending' = 'pending';
    if (verifiedFlag === true || /^(verified|match|matched|pass|passed|green|confirmed|complete_verified)$/.test(st)) status = 'verified';
    else if (verifiedFlag === false || /^(mismatch|no_match|nomatch|unmatched|red|amber|partial)/.test(st)) status = 'mismatch';
    else if (/^(failed|error|rejected|declined|invalid)/.test(st)) status = 'failed';
    const message = String(pick('message', 'description', 'detail', 'data.message') ?? (st ? `Status: ${st}` : flat.slice(0, 120)));
    return { status, reference: reference != null ? String(reference).slice(0, 100) : null, message: message.slice(0, 300), link: link != null ? String(link).slice(0, 500) : null };
  }

  /**
   * Ask EftSure (a supplier) or Credit Sense (a direct debit, or a supplier) to
   * verify the details on file. The request carries what the provider needs to
   * match: the BSB, account number and name, the ABN for a supplier, and the
   * account holder's email so Credit Sense can send its link.
   */
  async requestVerification(council: string, user: string | null, rawProvider: string, kind: string, id: string) {
    const provider = this.code(rawProvider);
    if (provider === 'bingmail') throw new BadRequestException('Bing Mail does not verify bank accounts.');
    const sub = await this.subject(council, kind, id);
    if (!sub.bsb || !sub.account) throw new BadRequestException('There are no bank details to verify.');
    if (kind === 'direct_debit' && provider === 'eftsure') throw new BadRequestException('EftSure verifies suppliers. Use Credit Sense for a resident\'s direct debit.');
    const { key, base, s } = await this.live(council, provider);
    if (!s.verifyPath) throw new BadRequestException(`Enter the verification path ${NAMES[provider]} gave the council on Administration, Integrations.`);
    const body = {
      reference: `${kind === 'supplier' ? 'SUP' : 'DD'}-${String(sub.id).slice(0, 8)}`,
      name: sub.name, abn: sub.abn || undefined, accountName: sub.accountName || undefined,
      bsb: String(sub.bsb).replace(/\D/g, ''), accountNumber: String(sub.account).replace(/\D/g, ''),
      email: sub.email || undefined,
    };
    const r = await this.call(provider, `${base}${s.verifyPath}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, key);
    const j = VendorIntegrationsService.judge(r.json);
    await this.record(council, user, sub, provider, j.status, j.reference || body.reference, j.message, j.link, j.status !== 'pending');
    return this.verifications(council, kind, id);
  }

  /** Ask the provider again about a check still pending. */
  async refreshVerification(council: string, user: string | null, checkId: string) {
    const v = (await this.tenant.query<any>(council, `SELECT * FROM property.bank_verification WHERE id=$1`, [checkId]))[0];
    if (!v) throw new NotFoundException('That check was not found.');
    if (v.status !== 'pending' || v.provider === 'manual') return this.verifications(council, v.subject_kind, v.subject_id);
    const provider = v.provider as Code;
    const { key, base, s } = await this.live(council, provider);
    const path = String(s.resultPath || '').replace('{reference}', encodeURIComponent(v.reference || ''));
    if (!path) throw new BadRequestException(`Enter the result path ${NAMES[provider]} gave the council on Administration, Integrations.`);
    const r = await this.call(provider, `${base}${path}`, { method: 'GET' }, key);
    const j = VendorIntegrationsService.judge(r.json);
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.bank_verification SET status=$2, message=$3, completed_at=CASE WHEN $2<>'pending' THEN now() END WHERE id=$1`, [checkId, j.status, j.message]));
    return this.verifications(council, v.subject_kind, v.subject_id);
  }

  /** Which suppliers in a list have verified CURRENT details (the payment run reads this). */
  async verifiedSuppliers(council: string, ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await this.tenant.query<any>(council,
      `SELECT c.id::text AS id, c.bank_bsb, c.bank_account, c.bank_account_name,
              (SELECT array_agg(v.details_hash) FROM property.bank_verification v WHERE v.subject_kind='supplier' AND v.subject_id=c.id AND v.status='verified') AS hashes
         FROM property.ap_creditor c WHERE c.id = ANY($1::uuid[])`, [ids]).catch(() => [] as any[]);
    const out = new Set<string>();
    for (const r of rows) if ((r.hashes || []).includes(VendorIntegrationsService.detailsHash(r.bank_bsb, r.bank_account, r.bank_account_name))) out.add(r.id);
    return out;
  }
}
